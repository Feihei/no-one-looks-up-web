/**
 * The sky and cloud pipeline (extracted from the lab app).
 *
 * The pipeline is a chain of offscreen passes:
 *
 * 1. **Atmosphere**: single scattering on a spherical planet → a 512x256
 *    equirectangular LUT plus a 64x1 sun transmittance LUT; a second
 *    scattering order is lit by the sky's own average radiance and fills in
 *    the blue dusk.
 * 2. **Clouds**: a self-made volumetric cloud — Perlin-Worley shape, Worley
 *    fBm, cumulus envelope, value erosion, six-sample light cone,
 *    Hillaire three-band multiple scattering, dual-lobe HG and Beer-Powder.
 * 3. **Resolve**: a half-resolution march composited over the scene at full
 *    resolution (sky + aerial perspective + the cloud's premultiplied
 *    radiance and transmittance), then exposure and ACES.
 *
 * The lab keeps the pipeline as an art tool; the game uses the same class, so
 * a cloud change is validated in the lab and lands in the game unchanged.
 */

import * as THREE from 'three';

import { HILL_LAYERS, HILL_TEXELS, bakeHillRidge } from '../core/hills';
import { environmentRadiance } from './environment';
import atmosphereGlsl from './shaders/atmosphere.glsl?raw';
import noiseGlsl from './shaders/noise.glsl?raw';
import skyLutFrag from './shaders/skyLut.frag.glsl?raw';
import skyMsFrag from './shaders/skyMs.frag.glsl?raw';
import sunLutFrag from './shaders/sunLut.frag.glsl?raw';
import noise3dFrag from './shaders/noise3d.frag.glsl?raw';
import weatherFrag from './shaders/weather.frag.glsl?raw';
import cloudFrag from './shaders/cloud.frag.glsl?raw';
import resolveFrag from './shaders/resolve.frag.glsl?raw';
import temporalFrag from './shaders/temporal.frag.glsl?raw';
import blitFrag from './shaders/blit.frag.glsl?raw';

/** The sun sits 2.6 degrees above the horizon: the game's golden hour. */
export const SUN_ELEVATION = (2.6 * Math.PI) / 180;
export const SUN_AZIMUTH = (25 * Math.PI) / 180;

const SKY_LUT_WIDTH = 512;
const SKY_LUT_HEIGHT = 256;
const SUN_LUT_WIDTH = 64;

/** The weather window: 16 km, periodic, snapped to its texel lattice. */
const WEATHER_EXTENT_M = 16000;
const WEATHER_TEXELS = 256;

/**
 * The dusk grade: the hues the sky is given, in linear radiance.
 *
 * This is an **art layer**, and it is off by default (`grade: 0`). The sky's
 * colour comes from the scattering model: the ozone layer in
 * `atmosphere.glsl` eats the green out of the sunlight on its long way in,
 * and what is left is orange low down, violet through the middle and
 * blue-violet at the zenith. That is the physical answer, and it is the one
 * the game ships.
 *
 * The grade exists for the case where the model has to be pushed somewhere
 * the physics will not go on its own. It replaces the hue the model produced
 * with a hand-picked one and keeps the model's luminance, so it moves colour
 * without moving exposure.
 *
 * The four colours are the targets the sky turns through:
 *
 *   rose    over the horizon, away from the sun — the belt of Venus
 *   purple  through the middle of the sky
 *   violet  at the zenith, where a real dusk is deep violet and not the
 *           flat cyan blue the model gives on its own
 *   orange  around the sun, where the direct glare belongs
 */
const TWILIGHT_COLOR: [number, number, number] = [0.58, 0.19, 0.42];
const TWILIGHT_MID_COLOR: [number, number, number] = [0.52, 0.15, 0.46];
const TWILIGHT_ZENITH_COLOR: [number, number, number] = [0.44, 0.16, 0.5];
const AMBER_COLOR: [number, number, number] = [0.95, 0.27, 0.05];

/**
 * Where the hue turns, in radians of elevation: rose → purple → violet.
 */
const TWILIGHT_LOW = 0.1;
const TWILIGHT_MID = 0.45;
const TWILIGHT_HIGH = 1.1;

/** The cloud volumes: the base one over a 2.048 km tile, the detail one over 512 m. */
const BASE_TEXELS = 256;
const DETAIL_TEXELS = 64;

const FULLSCREEN_VERT = `
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// The shared chunks open with float declarations, so the default precision
// has to be set before they are pasted in.
const FRAG_HEADER = 'precision highp float;\nprecision highp int;\nprecision highp sampler3D;\n';

export interface SkyOptions {
  /** March steps of the cloud ray march. */
  steps?: number;
  /** Light samples per march step. */
  lightSteps?: number;
  /** Cloud cover, 0..1. */
  cover?: number;
  /** Exposure of the resolve pass. */
  exposure?: number;
  /** Ambient (multiple scattering) scale. */
  ambient?: number;
  /** Detail erosion strength. */
  erosion?: number;
  /** Resolution scale of the cloud march target. */
  marchScale?: number;
  /** Distance at which the aerial perspective saturates. */
  fogDistance?: number;
  /** Debug visualisation mode of the cloud shader. */
  debugMode?: number;
  /** Use the Bevy-side erosion model instead of the Nubis one. */
  classic?: boolean;
  /**
   * How much of the hand-picked dusk grade the sky takes, 0..1.
   *
   * The grade is an art layer on top of the scattering model: it replaces the
   * hue the model produced with a dusk's hue and keeps the model's luminance.
   * At 0 the sky is exactly what the atmosphere computes, which is the
   * physically honest answer; at 1 it is entirely the art layer. The default
   * is 0 — the physics is the base and the grade is only a correction.
   */
  grade?: number;
  /** Weight of the history in the temporal resolve, 0 disables it. */
  temporalBlend?: number;
  /**
   * Whether to run the volumetric cloud march.
   *
   * Off on the low tier: the sky is the analytic gradient from the LUTs plus
   * a cheap procedural cirrus layer in the resolve, the march and the noise
   * volume bake are skipped, and the LUTs drop to 8-bit — the only path
   * observed to render cleanly on Apple-GPU WebKit (rounds 19-21).
   */
  volumetric?: boolean;
  /**
   * Forces the LUT data type, skipping the capability probe.
   *
   * A diagnosis knob (`?luttype=half`): runs a specific path on any device,
   * including one whose probe would have chosen something else.
   */
  lutType?: 'float' | 'half' | 'byte' | undefined;
  /**
   * Called whenever the environment map is rebuilt.
   *
   * `PMREMGenerator` hands back a *new* render target each time, so anything
   * holding the old texture (the scene's `environment`, in practice) goes stale
   * the moment the map is rebaked. A caller that swaps the cover must take the
   * new texture from here, or the light will silently stay at the old bake.
   */
  onEnvironment?: (texture: THREE.Texture) => void;
}

export class SkyRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;

  private readonly sceneRT: THREE.WebGLRenderTarget;
  private readonly cloudRT: THREE.WebGLRenderTarget;
  private readonly resolveRT: THREE.WebGLRenderTarget;
  private readonly historyRT: THREE.WebGLRenderTarget[];
  private readonly skyLutRT: THREE.WebGLRenderTarget;
  private readonly skyMsRT: THREE.WebGLRenderTarget;
  private readonly sunLutRT: THREE.WebGLRenderTarget;
  private readonly baseNoiseRT: THREE.WebGL3DRenderTarget;
  private readonly detailNoiseRT: THREE.WebGL3DRenderTarget;
  private readonly weatherFieldRT: THREE.WebGLRenderTarget;
  private readonly weatherRT: THREE.WebGLRenderTarget;

  private readonly skyLutMat: THREE.RawShaderMaterial;
  private readonly skyMsMat: THREE.RawShaderMaterial;
  private readonly sunLutMat: THREE.RawShaderMaterial;
  private readonly noiseMat: THREE.RawShaderMaterial;
  private readonly weatherMat: THREE.RawShaderMaterial;
  private readonly cloudMat: THREE.RawShaderMaterial;
  private readonly resolveMat: THREE.RawShaderMaterial;
  private readonly temporalMat: THREE.RawShaderMaterial;
  private readonly blitMat: THREE.RawShaderMaterial;

  private readonly sunDir = new THREE.Vector3(
    Math.cos(SUN_ELEVATION) * Math.sin(SUN_AZIMUTH),
    Math.sin(SUN_ELEVATION),
    -Math.cos(SUN_ELEVATION) * Math.cos(SUN_AZIMUTH),
  ).normalize();

  private readonly options: Required<Omit<SkyOptions, 'onEnvironment' | 'lutType' | 'volumetric'>>;
  /** Whether the cloud march runs (off on the low tier). */
  private readonly volumetric: boolean;

  /** Not part of `options`: `Required<>` would turn it into a function. */
  private readonly onEnvironment: ((texture: THREE.Texture) => void) | undefined;

  private environmentRT: THREE.WebGLRenderTarget | null = null;

  /** The previous frame's view-projection, for the temporal reprojection. */
  private readonly prevViewProj = new THREE.Matrix4();
  /** Whether the history buffer holds a frame that can be blended in. */
  private hasHistory = false;
  /** Which of the two history buffers is the current one. */
  private historyIndex = 0;

  private weatherThreshold = 128;
  private weatherStats: Record<string, number> = {};
  private readonly skyIrradiance = new THREE.Vector3(0.05, 0.07, 0.1);
  private readonly drift = new THREE.Vector2();
  /** The clear colour of the renderer, kept while the scene pass runs. */
  private readonly clearColor = new THREE.Color();
  /** The data type the LUT targets run at (float → half → byte probe). */
  private readonly lutType: THREE.TextureDataType;
  /** URL-forced override, for testing a specific path on any device. */
  private readonly lutTypeOverride: 'float' | 'half' | 'byte' | undefined;

  constructor(renderer: THREE.WebGLRenderer, options: SkyOptions = {}) {
    this.options = {
      steps: options.steps ?? 48,
      lightSteps: options.lightSteps ?? 6,
      cover: options.cover ?? 0.5,
      exposure: options.exposure ?? 1.0,
      ambient: options.ambient ?? 1.0,
      erosion: options.erosion ?? 0.2,
      marchScale: options.marchScale ?? 0.5,
      fogDistance: options.fogDistance ?? 2600,
      debugMode: options.debugMode ?? 0,
      classic: options.classic ?? true,
      temporalBlend: options.temporalBlend ?? 0.5,
      grade: options.grade ?? 0,
    };
    this.onEnvironment = options.onEnvironment;

    this.renderer = renderer;
    this.volumetric = options.volumetric ?? true;

    // The LUT targets hold the sky's radiance, and they are sampled with a
    // linear filter every frame afterwards — so a type has to be both
    // renderable AND filterable. Rendering to float needs
    // EXT_color_buffer_float; filtering a float texture needs
    // OES_texture_float_linear, and Apple GPUs expose the first without the
    // second. There the float LUTs render fine but every linear sample of
    // them returns black (an incomplete texture): the sky and the clouds
    // read black while the scene (half float targets, whose linear
    // filtering is core WebGL2) keeps working — the reported "sky is black
    // on phones". So float is taken only when both extensions exist and the
    // probe renders; half float next (renderable via
    // EXT_color_buffer_half_float, filterable in core WebGL2); then
    // 8-bit, which is always both. 8-bit quantizes the radiance into
    // visible banding, but a striped sky beats a black one.
    this.lutTypeOverride = options.lutType;
    this.lutType = this.pickLutType();
    const lutType = this.lutType;

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const depth = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
    this.sceneRT = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      depthTexture: depth,
      // The scene's silhouettes are hard-edged at the dusk exposure; 4x MSAA
      // on the scene pass is the one place the geometry can be antialiased,
      // because the later passes are full-screen quads.
      samples: 4,
    });
    this.sceneRT.texture.minFilter = THREE.LinearFilter;
    this.sceneRT.texture.magFilter = THREE.LinearFilter;

    this.cloudRT = new THREE.WebGLRenderTarget(
      this.volumetric ? Math.ceil(size.x * this.options.marchScale) : 4,
      this.volumetric ? Math.ceil(size.y * this.options.marchScale) : 4,
      {
        type: this.volumetric ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: false,
      },
    );
    this.cloudRT.texture.minFilter = THREE.LinearFilter;
    this.cloudRT.texture.magFilter = THREE.LinearFilter;

    // The resolve and the history hold linear radiance; the sRGB encode
    // happens in the blit, at the very end of the chain.
    this.resolveRT = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    this.resolveRT.texture.minFilter = THREE.LinearFilter;
    this.resolveRT.texture.magFilter = THREE.LinearFilter;

    this.historyRT = [0, 1].map(() => {
      const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
      });
      rt.texture.minFilter = THREE.LinearFilter;
      rt.texture.magFilter = THREE.LinearFilter;
      return rt;
    });

    this.skyLutRT = new THREE.WebGLRenderTarget(SKY_LUT_WIDTH, SKY_LUT_HEIGHT, {
      type: lutType,
      depthBuffer: false,
    });
    this.skyMsRT = new THREE.WebGLRenderTarget(SKY_LUT_WIDTH, SKY_LUT_HEIGHT, {
      type: lutType,
      depthBuffer: false,
    });
    this.sunLutRT = new THREE.WebGLRenderTarget(SUN_LUT_WIDTH, 1, {
      type: lutType,
      depthBuffer: false,
    });
    for (const rt of [this.skyLutRT, this.skyMsRT, this.sunLutRT]) {
      rt.texture.wrapS = THREE.RepeatWrapping;
      rt.texture.wrapT = THREE.ClampToEdgeWrapping;
      rt.texture.minFilter = THREE.LinearFilter;
      rt.texture.magFilter = THREE.LinearFilter;
    }

    this.baseNoiseRT = this.makeVolume(BASE_TEXELS);
    this.detailNoiseRT = this.makeVolume(DETAIL_TEXELS);

    this.weatherFieldRT = new THREE.WebGLRenderTarget(WEATHER_TEXELS, WEATHER_TEXELS, {
      type: lutType,
      depthBuffer: false,
    });
    this.weatherRT = new THREE.WebGLRenderTarget(WEATHER_TEXELS, WEATHER_TEXELS, {
      type: THREE.UnsignedByteType,
      depthBuffer: false,
    });
    this.weatherRT.texture.wrapS = THREE.RepeatWrapping;
    this.weatherRT.texture.wrapT = THREE.RepeatWrapping;
    this.weatherRT.texture.minFilter = THREE.LinearFilter;
    this.weatherRT.texture.magFilter = THREE.LinearFilter;

    this.skyLutMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + atmosphereGlsl + '\n' + skyLutFrag,
      uniforms: {
        uSunDir: { value: this.sunDir },
        uAltitude: { value: 2.0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.skyMsMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + atmosphereGlsl + '\n' + skyMsFrag,
      uniforms: {
        uSkyLut: { value: this.skyLutRT.texture },
        uMsSource: { value: new THREE.Vector3(0.05, 0.07, 0.1) },
        // The second scattering order's gain.
        //
        // The approximation is isotropic: the sky's own average radiance
        // lights the air a second time, weighted by the Rayleigh
        // coefficient. What it leaves out is the phase function's integral
        // (4*pi for an isotropic phase) and the fact that `uMsSource` is an
        // irradiance rather than a radiance (a factor of pi). The gain puts
        // those back — it is what the blue upper sky is made of, since above
        // the earth's shadow ceiling there is no direct sunlight left to
        // scatter.
        uGain: { value: 10.0 },
        uSunDir: { value: this.sunDir },
        uTwilightColor: { value: new THREE.Vector3(...TWILIGHT_COLOR) },
        uTwilightMidColor: { value: new THREE.Vector3(...TWILIGHT_MID_COLOR) },
        uTwilightZenithColor: { value: new THREE.Vector3(...TWILIGHT_ZENITH_COLOR) },
        uAmberColor: { value: new THREE.Vector3(...AMBER_COLOR) },
        uTwilightLow: { value: TWILIGHT_LOW },
        uTwilightMid: { value: TWILIGHT_MID },
        uTwilightHigh: { value: TWILIGHT_HIGH },
        uGrade: { value: this.options.grade },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.sunLutMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + atmosphereGlsl + '\n' + sunLutFrag,
      uniforms: {
        uSunDir: { value: this.sunDir },
        uMaxAltitude: { value: 8000.0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.noiseMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + noiseGlsl + '\n' + noise3dFrag,
      uniforms: {
        uSize: { value: BASE_TEXELS },
        uLayer: { value: 0 },
        uKind: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.weatherMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + noiseGlsl + '\n' + weatherFrag,
      uniforms: {
        uOrigin: { value: new THREE.Vector2() },
        uExtent: { value: WEATHER_EXTENT_M },
        uTexels: { value: WEATHER_TEXELS },
        uDrift: { value: new THREE.Vector2() },
        uThreshold: { value: 128 },
        uCover: { value: this.options.cover },
        uMode: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.cloudMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + atmosphereGlsl + '\n' + cloudFrag,
      uniforms: {
        uSceneDepth: { value: this.sceneRT.depthTexture },
        uBaseNoise: { value: this.baseNoiseRT.texture },
        uDetailNoise: { value: this.detailNoiseRT.texture },
        uWeather: { value: this.weatherRT.texture },
        uSunLut: { value: this.sunLutRT.texture },
        // The cloud pass's own texel size: it needs the size of the block a
        // march pixel covers to clip the cloud conservatively.
        uMarchTexel: {
          value: new THREE.Vector2(1 / this.cloudRT.width, 1 / this.cloudRT.height),
        },
        uInvViewProj: { value: new THREE.Matrix4() },
        uCameraPos: { value: new THREE.Vector3() },
        uCameraForward: { value: new THREE.Vector3() },
        uSunDir: { value: this.sunDir },
        uNear: { value: 0.5 },
        uFar: { value: 80000 },
        uSteps: { value: this.options.steps },
        uLightSteps: { value: this.options.lightSteps },
        uCover: { value: this.options.cover },
        uAmbientScale: { value: this.options.ambient },
        uGradient: { value: new THREE.Vector4(0.0, 0.1625, 0.88, 0.98) },
        uSigma: { value: 0.085 },
        uDome: { value: 1.0 },
        uErosion: { value: this.options.erosion },
        uWindSkew: { value: 500.0 },
        uWindDir: { value: new THREE.Vector2(1, 0) },
        uDriftBase: { value: new THREE.Vector2() },
        uDriftDetail: { value: new THREE.Vector2() },
        uWeatherOrigin: { value: new THREE.Vector2() },
        uWeatherExtent: { value: WEATHER_EXTENT_M },
        uSunIntensity: { value: 1.0 },
        uSkyIrradiance: { value: this.skyIrradiance },
        uTime: { value: 0 },
        uDebug: { value: this.options.debugMode },
        uClassic: { value: this.options.classic ? 1 : 0 },
      },
      depthTest: false,
      depthWrite: false,
    });

    // The distant hills are painted into the sky by the resolve pass: a band
    // follows the camera, so its bearing relative to the eye never changes and
    // the ridge can be read straight off the view direction. One row holds all
    // three layers' profiles (R/G/B), sampled around the compass.
    const hillRidge = new THREE.DataTexture(
      bakeHillRidge(),
      HILL_TEXELS,
      1,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    hillRidge.wrapS = THREE.RepeatWrapping;
    hillRidge.wrapT = THREE.ClampToEdgeWrapping;
    hillRidge.minFilter = THREE.LinearFilter;
    hillRidge.magFilter = THREE.LinearFilter;
    hillRidge.generateMipmaps = false;
    hillRidge.needsUpdate = true;

    this.resolveMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + atmosphereGlsl + '\n' + resolveFrag,
      uniforms: {
        uSceneColor: { value: this.sceneRT.texture },
        uSceneDepth: { value: this.sceneRT.depthTexture },
        uCloud: { value: this.cloudRT.texture },
        uSkyLut: { value: this.skyMsRT.texture },
        uSunLut: { value: this.sunLutRT.texture },
        uHillRidge: { value: hillRidge },
        uNoiseClouds: { value: this.volumetric ? 0 : 1 },
        uTime: { value: 0 },
        // Each band's peak as the sine of its elevation: peak / radius.
        uHillPeak: {
          value: new THREE.Vector3(
            HILL_LAYERS[0].peak / HILL_LAYERS[0].radius,
            HILL_LAYERS[1].peak / HILL_LAYERS[1].radius,
            HILL_LAYERS[2].peak / HILL_LAYERS[2].radius,
          ),
        },
        uHillNear: {
          value: new THREE.Vector3(
            HILL_LAYERS[0].tint[0],
            HILL_LAYERS[0].tint[1],
            HILL_LAYERS[0].tint[2],
          ),
        },
        uHillMid: {
          value: new THREE.Vector3(
            HILL_LAYERS[1].tint[0],
            HILL_LAYERS[1].tint[1],
            HILL_LAYERS[1].tint[2],
          ),
        },
        uHillFar: {
          value: new THREE.Vector3(
            HILL_LAYERS[2].tint[0],
            HILL_LAYERS[2].tint[1],
            HILL_LAYERS[2].tint[2],
          ),
        },
        // How much of the sky at the hill's bearing is added back as aerial
        // perspective. Farther layers sit behind more air.
        uHillAirlight: { value: new THREE.Vector3(0.016, 0.024, 0.034) },
        uInvViewProj: { value: new THREE.Matrix4() },
        uCameraPos: { value: new THREE.Vector3() },
        uCameraForward: { value: new THREE.Vector3() },
        uSunDir: { value: this.sunDir },
        uNear: { value: 0.5 },
        uFar: { value: 80000 },
        uAltitude: { value: 2.0 },
        uExposure: { value: this.options.exposure },
        uSunIntensity: { value: 1.0 },
        uFogDistance: { value: this.options.fogDistance },
        uDebug: { value: this.options.debugMode },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.temporalMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + temporalFrag,
      uniforms: {
        uCurrent: { value: this.resolveRT.texture },
        uHistory: { value: this.historyRT[0].texture },
        uDepth: { value: this.sceneRT.depthTexture },
        uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2() },
        uBlend: { value: this.options.temporalBlend },
        uHasHistory: { value: 0 },
        uNear: { value: 0.5 },
        uFar: { value: 80000 },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.blitMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEADER + blitFrag,
      uniforms: {
        uSource: { value: this.historyRT[0].texture },
      },
      depthTest: false,
      depthWrite: false,
    });

    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    quadGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.quad = new THREE.Mesh(quadGeo, this.skyLutMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /** The direction the sun shines from. */
  get sunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  /** The cloud cover the sky is running at, 0..1. */
  get cover(): number {
    return this.options.cover;
  }

  /**
   * Changes the cloud cover and rebakes what depends on it.
   *
   * Two things are cover-dependent and baked rather than per-frame: the
   * coverage quantile that turns the weather field into a deck, and the
   * environment map the street is lit by. Rebaking both is a one-off cost of a
   * few milliseconds — cheap enough to call on a weather change, far too
   * expensive to call per frame — so it is not wired into the render loop.
   */
  setCover(cover: number): void {
    const next = Math.min(1, Math.max(0, cover));
    if (next === this.options.cover) return;
    this.options.cover = next;
    this.cloudMat.uniforms.uCover.value = next;
    this.weatherMat.uniforms.uCover.value = next;
    // The threshold is a quantile of the weather field, so the whole map's
    // coverage has to be re-solved before the environment can be rebuilt.
    this.computeWeatherThreshold();
    this.buildEnvironment();
  }

  /** The sky as an environment map, so the street is lit by the sky itself. */
  get environment(): THREE.Texture | null {
    return this.environmentRT?.texture ?? null;
  }

  /**
   * Prefilters the sky LUT into an environment map.
   *
   * The LUT is the sky's own radiance, so the buildings pick up the dusk
   * gradient the way the Bevy build's atmosphere environment light makes them
   * pick it up. Three's equirect convention puts the longitude at
   * `atan2(z, x)`, the LUT's at `atan2(x, -z)`, so the columns are shifted by
   * a quarter turn before the map is built.
   *
   * The LUT itself is a *clear* sky, so the cloud deck is folded in here (see
   * `environment.ts`): without it a fully overcast dusk would light the walls
   * like a clear one, and the street would not darken under the clouds. The
   * cover is uniform over the dome on purpose — the IBL is one blurred
   * average, and a low-frequency deck is all it can resolve.
   */
  private buildEnvironment(): void {
    const data = this.readPixelsRGBA(this.skyMsRT, SKY_LUT_WIDTH, SKY_LUT_HEIGHT);

    // The cosine-weighted irradiance divided by pi is the dome's mean
    // radiance, which is the unit `cloudGlow` is expressed in.
    const average: [number, number, number] = [
      this.skyIrradiance.x / Math.PI,
      this.skyIrradiance.y / Math.PI,
      this.skyIrradiance.z / Math.PI,
    ];
    const cover = this.options.cover;

    const shift = SKY_LUT_WIDTH / 4;
    const shifted = new Float32Array(data.length);
    for (let y = 0; y < SKY_LUT_HEIGHT; y++) {
      for (let x = 0; x < SKY_LUT_WIDTH; x++) {
        const src = (y * SKY_LUT_WIDTH + ((x + shift) % SKY_LUT_WIDTH)) * 4;
        const dst = (y * SKY_LUT_WIDTH + x) * 4;
        const radiance = environmentRadiance(
          [data[src], data[src + 1], data[src + 2]],
          average,
          cover,
        );
        shifted[dst] = radiance[0];
        shifted[dst + 1] = radiance[1];
        shifted[dst + 2] = radiance[2];
        shifted[dst + 3] = 1;
      }
    }

    // Half float, even where float rendering works: sampling a float texture
    // with a linear filter needs OES_texture_float_linear, which WebKit does
    // not expose — the map would come out incomplete (sampled black) on iOS.
    // Half float filters linearly in core WebGL2, and a blurred IBL cannot
    // read the difference.
    const packed = new Uint16Array(shifted.length);
    for (let i = 0; i < shifted.length; i++) packed[i] = THREE.DataUtils.toHalfFloat(shifted[i]);
    const source = new THREE.DataTexture(
      packed,
      SKY_LUT_WIDTH,
      SKY_LUT_HEIGHT,
      THREE.RGBAFormat,
      THREE.HalfFloatType,
    );
    source.mapping = THREE.EquirectangularReflectionMapping;
    source.needsUpdate = true;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const previous = this.environmentRT;
    this.environmentRT = pmrem.fromEquirectangular(source);
    pmrem.dispose();
    source.dispose();
    // A rebake replaces the texture: the holder of the old one has to be told,
    // and the old target has to go, or every cover change leaks a PMREM chain.
    this.onEnvironment?.(this.environmentRT.texture);
    previous?.dispose();
  }

  private makeVolume(size: number): THREE.WebGL3DRenderTarget {
    const rt = new THREE.WebGL3DRenderTarget(size, size, size, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      generateMipmaps: false,
    });
    rt.texture.wrapS = THREE.RepeatWrapping;
    rt.texture.wrapT = THREE.RepeatWrapping;
    rt.texture.wrapR = THREE.RepeatWrapping;
    rt.texture.minFilter = THREE.LinearFilter;
    rt.texture.magFilter = THREE.LinearFilter;
    return rt;
  }

  /** Writes one slice of a noise volume per draw, into a 3D render target. */
  private generateVolume(rt: THREE.WebGL3DRenderTarget, size: number, kind: number): void {
    for (let z = 0; z < size; z++) {
      this.noiseMat.uniforms.uSize.value = size;
      this.noiseMat.uniforms.uLayer.value = z;
      this.noiseMat.uniforms.uKind.value = kind;
      this.quad.material = this.noiseMat;
      this.renderer.setRenderTarget(rt, z);
      this.renderer.render(this.quadScene, this.quadCamera);
    }
    this.renderer.setRenderTarget(null);
  }

  /** The coverage quantile that makes the map's area fraction the cover. */
  private computeWeatherThreshold(): void {
    this.weatherMat.uniforms.uMode.value = 0;
    this.quad.material = this.weatherMat;
    this.renderer.setRenderTarget(this.weatherFieldRT);
    this.renderer.render(this.quadScene, this.quadCamera);
    this.renderer.setRenderTarget(null);

    const field = new Float32Array(WEATHER_TEXELS * WEATHER_TEXELS * 4);
    this.renderer.readRenderTargetPixels(
      this.weatherFieldRT,
      0,
      0,
      WEATHER_TEXELS,
      WEATHER_TEXELS,
      field,
    );

    const bins = new Uint32Array(256);
    for (let i = 0; i < WEATHER_TEXELS * WEATHER_TEXELS; i++) {
      const bin = Math.min(Math.floor(field[i * 4] * 256), 255);
      bins[bin]++;
    }

    const target = this.options.cover * WEATHER_TEXELS * WEATHER_TEXELS;
    let cumulative = 0;
    let theta = 256;
    for (let k = 255; k >= 0; k--) {
      const count = bins[k];
      if (cumulative + count >= target) {
        theta = k + 1 - (target - cumulative) / Math.max(count, 1);
        break;
      }
      cumulative += count;
    }
    this.weatherThreshold = theta;
    this.weatherMat.uniforms.uThreshold.value = theta;

    // The coverage and the dome the threshold produces: the density model
    // needs the coverage near 1 to make a solid cloud, and the dome near 1 to
    // make it tall, so their distribution decides whether the sky reads as
    // cumulus or as speckle.
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let covered = 0;
    let solid = 0;
    let domed = 0;
    for (let i = 0; i < WEATHER_TEXELS * WEATHER_TEXELS; i++) {
      const value = field[i * 4];
      min = Math.min(min, value);
      max = Math.max(max, value);
      sum += value;
      const coverage = Math.min(Math.max(0.5 + (value * 256 - theta) / (0.18 * 256), 0), 1);
      const dome = Math.min(Math.max((value * 256 - theta) / (0.3 * 256), 0), 1);
      if (coverage > 0.5) covered++;
      if (coverage >= 0.999) solid++;
      if (dome >= 0.999) domed++;
    }
    const count = WEATHER_TEXELS * WEATHER_TEXELS;
    this.weatherStats = {
      fieldMin: min,
      fieldMax: max,
      fieldMean: sum / count,
      coverageOverHalf: covered / count,
      coverageSaturated: solid / count,
      domeSaturated: domed / count,
    };
  }

  /** Redraws the weather map for the camera's position (the drift moves it). */
  private updateWeather(cameraPosition: THREE.Vector3): void {
    const texel = WEATHER_EXTENT_M / WEATHER_TEXELS;
    const originX =
      Math.floor((cameraPosition.x - 0.5 * WEATHER_EXTENT_M) / texel) * texel;
    const originZ =
      Math.floor((cameraPosition.z - 0.5 * WEATHER_EXTENT_M) / texel) * texel;
    this.weatherMat.uniforms.uOrigin.value.set(originX, originZ);
    this.weatherMat.uniforms.uDrift.value.copy(this.drift);
    this.weatherMat.uniforms.uCover.value = this.options.cover;
    this.weatherMat.uniforms.uMode.value = 1;
    this.quad.material = this.weatherMat;
    this.renderer.setRenderTarget(this.weatherRT);
    this.renderer.render(this.quadScene, this.quadCamera);
    this.renderer.setRenderTarget(null);
    this.cloudMat.uniforms.uWeatherOrigin.value.set(originX, originZ);
  }

  /** The cosine-weighted average of the sky over the upper hemisphere. */
  private computeSkyIrradiance(rt: THREE.WebGLRenderTarget): THREE.Vector3 {
    const data = this.readPixelsRGBA(rt, SKY_LUT_WIDTH, SKY_LUT_HEIGHT);

    let r = 0;
    let g = 0;
    let b = 0;
    let weight = 0;
    for (let y = 0; y < SKY_LUT_HEIGHT; y++) {
      const lat = ((y + 0.5) / SKY_LUT_HEIGHT - 0.5) * Math.PI;
      const cosLat = Math.sin(lat);
      if (cosLat <= 0) continue;
      for (let x = 0; x < SKY_LUT_WIDTH; x++) {
        const i = (y * SKY_LUT_WIDTH + x) * 4;
        r += data[i] * cosLat;
        g += data[i + 1] * cosLat;
        b += data[i + 2] * cosLat;
        weight += cosLat;
      }
    }
    if (weight <= 0) return new THREE.Vector3();
    return new THREE.Vector3(r / weight, g / weight, b / weight);
  }

  /** Builds the noise volumes, the weather map and the sky LUTs. */
  init(): void {
    if (this.volumetric) {
      this.generateVolume(this.baseNoiseRT, BASE_TEXELS, 0);
      this.generateVolume(this.detailNoiseRT, DETAIL_TEXELS, 1);
      this.computeWeatherThreshold();
      this.updateWeather(new THREE.Vector3());
    } else {
      // The resolve reads the cloud target as premultiplied radiance +
      // transmittance; cleared to black/1 it is a permanent "no cloud".
      const prevColor = this.renderer.getClearColor(new THREE.Color());
      const prevAlpha = this.renderer.getClearAlpha();
      this.renderer.setClearColor(0x000000, 1);
      this.renderer.setRenderTarget(this.cloudRT);
      this.renderer.clear();
      this.renderer.setClearColor(prevColor, prevAlpha);
    }

    this.quad.material = this.skyLutMat;
    this.renderer.setRenderTarget(this.skyLutRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    // The second scattering order is lit by the sky's own average radiance.
    const first = this.computeSkyIrradiance(this.skyLutRT);
    this.skyMsMat.uniforms.uMsSource.value.copy(first);
    this.quad.material = this.skyMsMat;
    this.renderer.setRenderTarget(this.skyMsRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    const irradiance = this.computeSkyIrradiance(this.skyMsRT);
    this.skyIrradiance.copy(irradiance);
    this.cloudMat.uniforms.uSkyIrradiance.value.copy(irradiance);

    this.quad.material = this.sunLutMat;
    this.renderer.setRenderTarget(this.sunLutRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    this.buildEnvironment();

    this.renderer.setRenderTarget(null);
  }

  /**
   * Renders the scene through the sky pipeline.
   *
   * The scene goes into an offscreen target, the clouds are marched at half
   * resolution, and the resolve pass composites sky, aerial perspective and
   * clouds into the canvas.
   */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dt: number): void {
    // The clouds drift; the base volume slides slower than the detail one.
    this.drift.x += dt * 1.4;
    this.drift.y += dt * 0.4;

    this.cloudMat.uniforms.uNear.value = camera.near;
    this.cloudMat.uniforms.uFar.value = camera.far;
    this.resolveMat.uniforms.uNear.value = camera.near;
    this.resolveMat.uniforms.uFar.value = camera.far;
    this.temporalMat.uniforms.uNear.value = camera.near;
    this.temporalMat.uniforms.uFar.value = camera.far;

    const invViewProj = this.resolveMat.uniforms.uInvViewProj.value;
    invViewProj
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .invert();
    this.cloudMat.uniforms.uInvViewProj.value.copy(invViewProj);
    this.cloudMat.uniforms.uCameraPos.value.copy(camera.position);
    this.cloudMat.uniforms.uCameraForward.value
      .set(0, 0, -1)
      .applyQuaternion(camera.quaternion);
    this.cloudMat.uniforms.uTime.value += dt;
    this.cloudMat.uniforms.uDriftBase.value.set(this.drift.x, this.drift.y);
    this.cloudMat.uniforms.uDriftDetail.value.set(this.drift.x * 1.6, this.drift.y * 1.6);

    this.resolveMat.uniforms.uCameraPos.value.copy(camera.position);
    this.resolveMat.uniforms.uCameraForward.value.copy(
      this.cloudMat.uniforms.uCameraForward.value,
    );
    this.resolveMat.uniforms.uTime.value = this.cloudMat.uniforms.uTime.value;

    if (this.volumetric) {
      this.updateWeather(camera.position);
    }

    // The scene pass clears to transparent black: the alpha channel is then
    // the fraction of the pixel the geometry covers, and the resolve pass
    // uses it to cut the sky and the cloud at the silhouette. The clear is
    // restored afterwards so the rest of the frame is unaffected.
    const clearColor = this.renderer.getClearColor(this.clearColor);
    const clearAlpha = this.renderer.getClearAlpha();
    this.renderer.setClearColor(0x000000, 0);

    this.renderer.setRenderTarget(this.sceneRT);
    this.renderer.render(scene, camera);

    this.renderer.setClearColor(clearColor, clearAlpha);

    // The cloud march only runs where the tier wants volumetric clouds; the
    // resolve reads the cleared target (radiance 0, transmittance 1) — a
    // permanent "no cloud" — otherwise.
    if (this.volumetric) {
      this.quad.material = this.cloudMat;
      this.renderer.setRenderTarget(this.cloudRT);
      this.renderer.render(this.quadScene, this.quadCamera);
    }

    // The resolve lands in linear radiance; the temporal pass accumulates it.
    this.quad.material = this.resolveMat;
    this.renderer.setRenderTarget(this.resolveRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    const current = this.historyRT[this.historyIndex];
    const next = this.historyRT[1 - this.historyIndex];
    this.temporalMat.uniforms.uCurrent.value = this.resolveRT.texture;
    this.temporalMat.uniforms.uHistory.value = current.texture;
    this.temporalMat.uniforms.uInvViewProj.value.copy(invViewProj);
    this.temporalMat.uniforms.uPrevViewProj.value.copy(this.prevViewProj);
    this.temporalMat.uniforms.uTexel.value.set(
      1 / this.resolveRT.width,
      1 / this.resolveRT.height,
    );
    this.temporalMat.uniforms.uHasHistory.value = this.hasHistory ? 1 : 0;
    this.quad.material = this.temporalMat;
    this.renderer.setRenderTarget(next);
    this.renderer.render(this.quadScene, this.quadCamera);

    this.blitMat.uniforms.uSource.value = next.texture;
    this.quad.material = this.blitMat;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCamera);

    // The next frame reprojects through this frame's camera.
    this.prevViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.historyIndex = 1 - this.historyIndex;
    this.hasHistory = true;
  }

  /**
   * Picks the LUT data type by probing the GPU for a renderable framebuffer.
   *
   * An extension string only promises the format *might* work; some drivers
   * report the extension and still hand back an incomplete framebuffer, and
   * an incomplete framebuffer fails every draw silently. A 4×4 probe asks
   * the actual question.
   */
  private pickLutType(): THREE.TextureDataType {
    switch (this.lutTypeOverride) {
      case 'float':
        return THREE.FloatType;
      case 'half':
        return THREE.HalfFloatType;
      case 'byte':
        return THREE.UnsignedByteType;
    }
    // Without the march there is no HDR lighting to preserve — the LUTs
    // paint a gradient — and 8-bit textures filter reliably on every GPU,
    // including the Apple ones that sample float/half incompletely.
    if (!this.volumetric) return THREE.UnsignedByteType;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const renders = (type: THREE.TextureDataType): boolean => {
      const rt = new THREE.WebGLRenderTarget(4, 4, { type, depthBuffer: false });
      this.renderer.setRenderTarget(rt);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      this.renderer.setRenderTarget(null);
      rt.dispose();
      return status === gl.FRAMEBUFFER_COMPLETE;
    };
    if (
      this.renderer.extensions.has('EXT_color_buffer_float') &&
      this.renderer.extensions.has('OES_texture_float_linear') &&
      renders(THREE.FloatType)
    ) {
      return THREE.FloatType;
    }
    if (
      this.renderer.extensions.has('EXT_color_buffer_half_float') &&
      renders(THREE.HalfFloatType)
    ) {
      return THREE.HalfFloatType;
    }
    return THREE.UnsignedByteType;
  }

  /**
   * Reads an RGBA block of a render target back as floats, whatever its type.
   *
   * A half-float target comes back packed: handing `readRenderTargetPixels`
   * a Float32Array for one silently returns all zeros (the known pitfall),
   * and an 8-bit target comes back as unsigned bytes. The caller never has
   * to care which precision a target runs at.
   */
  private readPixelsRGBA(
    rt: THREE.WebGLRenderTarget,
    width: number,
    height: number,
    x = 0,
    y = 0,
  ): Float32Array {
    const pixels = width * height * 4;
    const type = rt.texture.type;
    if (type === THREE.FloatType) {
      const data = new Float32Array(pixels);
      this.renderer.readRenderTargetPixels(rt, x, y, width, height, data);
      return data;
    }
    if (type === THREE.HalfFloatType) {
      const packed = new Uint16Array(pixels);
      this.renderer.readRenderTargetPixels(rt, x, y, width, height, packed);
      const data = new Float32Array(pixels);
      for (let i = 0; i < pixels; i++) data[i] = THREE.DataUtils.fromHalfFloat(packed[i]);
      return data;
    }
    const bytes = new Uint8Array(pixels);
    this.renderer.readRenderTargetPixels(rt, x, y, width, height, bytes);
    const data = new Float32Array(pixels);
    for (let i = 0; i < pixels; i++) data[i] = bytes[i] / 255;
    return data;
  }

  /**
   * A per-pass health report for a device the desktop tools cannot reach.
   *
   * Which LUT type the probe picked, whether each pass's framebuffer is
   * complete, and what the corner pixel of each pass's target reads. A dead
   * pass (shader compile failure, unrenderable format) shows up as an all
   * black pixel or a non-complete framebuffer, and the report says which.
   */
  diagnose(): Record<string, unknown> {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = (name: string): boolean => gl.getExtension(name) !== null;
    const fbo = (rt: THREE.WebGLRenderTarget): string => {
      try {
        this.renderer.setRenderTarget(rt);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        return status === gl.FRAMEBUFFER_COMPLETE ? 'complete' : `0x${status.toString(16)}`;
      } catch (error) {
        return `error: ${String(error)}`;
      }
    };
    const pixel = (rt: THREE.WebGLRenderTarget, x = 0, y = 0): unknown => {
      try {
        return Array.from(this.readPixelsRGBA(rt, 1, 1, x, y).slice(0, 3), (v) => +v.toFixed(4));
      } catch (error) {
        return `error: ${String(error)}`;
      }
    };
    // Reads back the canvas itself: reblits the last history frame into the
    // default framebuffer and samples it in the same task, before the
    // compositor can clear it. This separates "the chain never produced a
    // frame" from "a frame was produced but never shows".
    const canvasPixel = (): unknown => {
      try {
        this.quad.material = this.blitMat;
        this.renderer.setRenderTarget(null);
        this.renderer.render(this.quadScene, this.quadCamera);
        const px = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return Array.from(px.slice(0, 3));
      } catch (error) {
        return `error: ${String(error)}`;
      }
    };
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : '';
    const lutTypeName: Record<number, string> = {
      [THREE.FloatType]: 'float',
      [THREE.HalfFloatType]: 'half',
      [THREE.UnsignedByteType]: 'byte',
    };
    const report = {
      renderer: rendererName,
      ext: {
        'EXT_color_buffer_float': ext('EXT_color_buffer_float'),
        'EXT_color_buffer_half_float': ext('EXT_color_buffer_half_float'),
        'OES_texture_float_linear': ext('OES_texture_float_linear'),
      },
      lutType: lutTypeName[this.lutType],
      fbo: {
        scene: fbo(this.sceneRT),
        skyLut: fbo(this.skyLutRT),
        skyMs: fbo(this.skyMsRT),
        sunLut: fbo(this.sunLutRT),
        cloud: fbo(this.cloudRT),
        resolve: fbo(this.resolveRT),
      },
      pixels: {
        // The LUTs' corner texel points into the ground and is black even on
        // a healthy sky; the probe reads mid-sky instead (45° up, due south).
        skyLut: pixel(this.skyLutRT, SKY_LUT_WIDTH / 2, (SKY_LUT_HEIGHT * 3) / 4),
        skyMs: pixel(this.skyMsRT, SKY_LUT_WIDTH / 2, (SKY_LUT_HEIGHT * 3) / 4),
        sunLut: pixel(this.sunLutRT, SUN_LUT_WIDTH / 4, 0),
        cloud: pixel(this.cloudRT),
        resolve: pixel(this.resolveRT),
        scene: pixel(this.sceneRT),
        history: pixel(this.historyRT[0]),
      },
      canvas: canvasPixel(),
    };
    this.renderer.setRenderTarget(null);
    return report;
  }

  /** Reads the LUTs back and reports their ranges, for diagnosing the sky. */
  dumpLuts(): unknown {
    const sky = this.readPixelsRGBA(this.skyMsRT, SKY_LUT_WIDTH, SKY_LUT_HEIGHT);
    const sun = this.readPixelsRGBA(this.sunLutRT, SUN_LUT_WIDTH, 1);

    const weather = new Uint8Array(WEATHER_TEXELS * WEATHER_TEXELS * 4);
    this.renderer.readRenderTargetPixels(this.weatherRT, 0, 0, WEATHER_TEXELS, WEATHER_TEXELS, weather);

    // A coarse ASCII view of the weather map: the coverage (R) and the dome
    // (A), so a broken coverage map is visible without a screenshot.
    const ascii = (channel: number): string => {
      const rows: string[] = [];
      const ramp = ' .:-=+*#%@';
      for (let y = 0; y < 32; y++) {
        let row = '';
        for (let x = 0; x < 64; x++) {
          const sx = Math.floor((x / 64) * WEATHER_TEXELS);
          const sy = Math.floor((y / 32) * WEATHER_TEXELS);
          const v = weather[(sy * WEATHER_TEXELS + sx) * 4 + channel] / 255;
          row += ramp[Math.min(ramp.length - 1, Math.floor(v * ramp.length))];
        }
        rows.push(row);
      }
      return rows.join('\n');
    };

    const stat = (data: Float32Array, count: number) => {
      let max = -Infinity;
      let min = Infinity;
      let sum = 0;
      let nan = 0;
      for (let i = 0; i < count; i++) {
        const v = data[i * 4];
        if (!Number.isFinite(v)) {
          nan++;
          continue;
        }
        max = Math.max(max, v);
        min = Math.min(min, v);
        sum += v;
      }
      return { min, max, mean: sum / count, nan };
    };

    const row = (v: number) => {
      const y = Math.round(v * (SKY_LUT_HEIGHT - 1));
      const i = (y * SKY_LUT_WIDTH + SKY_LUT_WIDTH / 2) * 4;
      return [sky[i], sky[i + 1], sky[i + 2]];
    };

    return {
      sky: stat(sky, SKY_LUT_WIDTH * SKY_LUT_HEIGHT),
      sun: stat(sun, SUN_LUT_WIDTH),
      zenith: row(1),
      mid: row(0.75),
      horizon: row(0.5),
      below: row(0.45),
      irradiance: this.skyIrradiance.toArray(),
      threshold: this.weatherThreshold,
      weather: this.weatherStats,
      coverageMap: ascii(0),
      domeMap: ascii(3),
      sunLutGround: Array.from(sun.slice(0, 12)),
    };
  }

  /** Resizes the offscreen targets to the drawing buffer. */
  resize(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.sceneRT.setSize(size.x, size.y);
    if (this.volumetric) {
      this.cloudRT.setSize(
        Math.ceil(size.x * this.options.marchScale),
        Math.ceil(size.y * this.options.marchScale),
      );
    }
    this.resolveRT.setSize(size.x, size.y);
    for (const rt of this.historyRT) rt.setSize(size.x, size.y);
    // The cloud pass clips its march by the block a march pixel covers, so it
    // needs the cloud target's own texel size.
    this.cloudMat.uniforms.uMarchTexel.value.set(
      1 / this.cloudRT.width,
      1 / this.cloudRT.height,
    );
    // The history was sized for the old buffer; it cannot be reprojected.
    this.hasHistory = false;
  }
}
