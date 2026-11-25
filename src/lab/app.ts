import * as THREE from 'three';

import atmosphereGlsl from './shaders/atmosphere.glsl?raw';
import noiseGlsl from './shaders/noise.glsl?raw';
import skyLutFrag from './shaders/skyLut.frag.glsl?raw';
import skyMsFrag from './shaders/skyMs.frag.glsl?raw';
import sunLutFrag from './shaders/sunLut.frag.glsl?raw';
import noise3dFrag from './shaders/noise3d.frag.glsl?raw';
import weatherFrag from './shaders/weather.frag.glsl?raw';
import cloudFrag from './shaders/cloud.frag.glsl?raw';
import resolveFrag from './shaders/resolve.frag.glsl?raw';

// The sun sits 2.6 degrees above the horizon: the game's golden hour.
const SUN_ELEVATION = (2.6 * Math.PI) / 180;
const SUN_AZIMUTH = (25 * Math.PI) / 180;

const SKY_LUT_WIDTH = 512;
const SKY_LUT_HEIGHT = 256;
const SUN_LUT_WIDTH = 64;

// The weather window: 16 km, periodic, snapped to its texel lattice.
const WEATHER_EXTENT_M = 16000;
const WEATHER_TEXELS = 256;

// The cloud volumes: the base one over a 2.048 km tile (256 texels, 8 m per
// texel), the detail one over a 512 m tile (64 texels, 8 m per texel).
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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SkyLabOptions {
  steps?: number;
  lightSteps?: number;
  cover?: number;
  exposure?: number;
  ambient?: number;
  erosion?: number;
  pitch?: number;
  yaw?: number;
  marchScale?: number;
  fogDistance?: number;
  debugMode?: number;
  classic?: boolean;
}

export class SkyLab {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;

  private readonly sceneRT: THREE.WebGLRenderTarget;
  private readonly cloudRT: THREE.WebGLRenderTarget;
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

  private readonly sunDir = new THREE.Vector3(
    Math.cos(SUN_ELEVATION) * Math.sin(SUN_AZIMUTH),
    Math.sin(SUN_ELEVATION),
    -Math.cos(SUN_ELEVATION) * Math.cos(SUN_AZIMUTH),
  ).normalize();

  private readonly options: Required<SkyLabOptions>;

  private yaw: number;
  private pitch: number;
  private readonly position = new THREE.Vector3(0, 1.7, 0);
  private readonly keys = new Set<string>();

  private readonly clock = new THREE.Clock();
  private frames = 0;
  private fpsAccum = 0;
  private fps = 0;
  private readonly hud: HTMLElement;

  private weatherThreshold = 128;
  private weatherStats: Record<string, number> = {};
  private skyIrradiance = new THREE.Vector3(0.05, 0.07, 0.1);
  private readonly drift = new THREE.Vector2();

  constructor(canvas: HTMLCanvasElement, hud: HTMLElement, options: SkyLabOptions = {}) {
    this.options = {
      steps: options.steps ?? 48,
      lightSteps: options.lightSteps ?? 6,
      cover: options.cover ?? 0.5,
      exposure: options.exposure ?? 1.0,
      ambient: options.ambient ?? 1.0,
      erosion: options.erosion ?? 0.2,
      pitch: options.pitch ?? (38 * Math.PI) / 180,
      yaw: options.yaw ?? 0,
      marchScale: options.marchScale ?? 0.5,
      fogDistance: options.fogDistance ?? 2600,
      debugMode: options.debugMode ?? 0,
      classic: options.classic ?? true,
    };
    this.hud = hud;
    this.yaw = this.options.yaw;
    this.pitch = this.options.pitch;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.5, 80000);
    // The dusk sky is the street's main light: the sun rakes it from the
    // east, the sky fills the shadows.
    this.scene.add(new THREE.HemisphereLight(0x8ea4d8, 0x2a1c12, 1.9));
    const sun = new THREE.DirectionalLight(0xffb070, 3.2);
    sun.position.copy(this.sunDir).multiplyScalar(5000);
    this.scene.add(sun);

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const depth = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
    this.sceneRT = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      depthTexture: depth,
    });
    this.sceneRT.texture.minFilter = THREE.LinearFilter;
    this.sceneRT.texture.magFilter = THREE.LinearFilter;

    this.cloudRT = new THREE.WebGLRenderTarget(
      Math.ceil(size.x * this.options.marchScale),
      Math.ceil(size.y * this.options.marchScale),
      { type: THREE.HalfFloatType, depthBuffer: false },
    );
    this.cloudRT.texture.minFilter = THREE.LinearFilter;
    this.cloudRT.texture.magFilter = THREE.LinearFilter;

    this.skyLutRT = new THREE.WebGLRenderTarget(SKY_LUT_WIDTH, SKY_LUT_HEIGHT, {
      type: THREE.FloatType,
      depthBuffer: false,
    });
    this.skyMsRT = new THREE.WebGLRenderTarget(SKY_LUT_WIDTH, SKY_LUT_HEIGHT, {
      type: THREE.FloatType,
      depthBuffer: false,
    });
    this.sunLutRT = new THREE.WebGLRenderTarget(SUN_LUT_WIDTH, 1, {
      type: THREE.FloatType,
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
      type: THREE.FloatType,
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
        uGain: { value: 1.6 },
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
        uInvViewProj: { value: new THREE.Matrix4() },
        uCameraPos: { value: new THREE.Vector3() },
        uCameraForward: { value: new THREE.Vector3() },
        uSunDir: { value: this.sunDir },
        uNear: { value: this.camera.near },
        uFar: { value: this.camera.far },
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
        uInvViewProj: { value: new THREE.Matrix4() },
        uCameraPos: { value: new THREE.Vector3() },
        uCameraForward: { value: new THREE.Vector3() },
        uSunDir: { value: this.sunDir },
        uNear: { value: this.camera.near },
        uFar: { value: this.camera.far },
        uAltitude: { value: 2.0 },
        uExposure: { value: this.options.exposure },
        uSunIntensity: { value: 1.0 },
        uFogDistance: { value: this.options.fogDistance },
        uDebug: { value: this.options.debugMode },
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

    this.buildCity();
    this.bindInput(canvas);
    window.addEventListener('resize', () => this.resize());
    this.resize();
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

  private buildCity(): void {
    const rng = mulberry32(0x5eed);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(20000, 64),
      new THREE.MeshStandardMaterial({ color: 0x201b18, roughness: 0.95, metalness: 0.0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    this.scene.add(ground);

    const cells = 26;
    const cellSize = 72;
    const maxInstances = cells * cells * 2;
    const blocks = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0 }),
      maxInstances,
    );
    blocks.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const offset = new THREE.Vector3();
    const color = new THREE.Color();
    let i = 0;

    for (let gx = 0; gx < cells; gx++) {
      for (let gz = 0; gz < cells; gz++) {
        if (rng() < 0.1) continue;
        const count = 1 + Math.floor(rng() * 2);
        for (let k = 0; k < count; k++) {
          const w = 12 + rng() * 22;
          const d = 12 + rng() * 22;
          const tall = rng() < 0.06;
          const h = tall ? 40 + rng() * 50 : 6 + rng() * 26;
          const x = (gx - cells / 2) * cellSize + (rng() - 0.5) * 14;
          const z = (gz - cells / 2) * cellSize + (rng() - 0.5) * 14;
          offset.set(x, h / 2, z);
          scale.set(w, h, d);
          matrix.compose(offset, quat, scale);
          blocks.setMatrixAt(i, matrix);
          const v = 0.16 + rng() * 0.16;
          color.setRGB(v * 1.1, v, v * 1.05);
          blocks.setColorAt(i, color);
          i++;
        }
      }
    }
    blocks.count = i;
    blocks.instanceMatrix.needsUpdate = true;
    if (blocks.instanceColor) blocks.instanceColor.needsUpdate = true;
    this.scene.add(blocks);
  }

  private bindInput(canvas: HTMLCanvasElement): void {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointerup', (e) => {
      dragging = false;
      canvas.releasePointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw -= (e.clientX - lastX) * 0.003;
      this.pitch -= (e.clientY - lastY) * 0.003;
      this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch));
      lastX = e.clientX;
      lastY = e.clientY;
    });

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private updateCamera(dt: number): void {
    const speed = 12 * dt;
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    if (this.keys.has('KeyW')) this.position.addScaledVector(forward, speed);
    if (this.keys.has('KeyS')) this.position.addScaledVector(forward, -speed);
    if (this.keys.has('KeyA')) this.position.addScaledVector(right, -speed);
    if (this.keys.has('KeyD')) this.position.addScaledVector(right, speed);

    this.camera.position.copy(this.position);
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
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
  private updateWeather(): void {
    const texel = WEATHER_EXTENT_M / WEATHER_TEXELS;
    const originX = Math.floor((this.position.x - 0.5 * WEATHER_EXTENT_M) / texel) * texel;
    const originZ = Math.floor((this.position.z - 0.5 * WEATHER_EXTENT_M) / texel) * texel;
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
    const data = new Float32Array(SKY_LUT_WIDTH * SKY_LUT_HEIGHT * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, SKY_LUT_WIDTH, SKY_LUT_HEIGHT, data);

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
    this.generateVolume(this.baseNoiseRT, BASE_TEXELS, 0);
    this.generateVolume(this.detailNoiseRT, DETAIL_TEXELS, 1);
    this.computeWeatherThreshold();
    this.updateWeather();

    this.quad.material = this.skyLutMat;
    this.renderer.setRenderTarget(this.skyLutRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    // The second scattering order is lit by the sky's own average radiance.
    const first = this.computeSkyIrradiance(this.skyLutRT);
    this.skyMsMat.uniforms.uMsSource.value.copy(first);
    this.quad.material = this.skyMsMat;
    this.renderer.setRenderTarget(this.skyMsRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    this.skyIrradiance = this.computeSkyIrradiance(this.skyMsRT);
    this.cloudMat.uniforms.uSkyIrradiance.value.copy(this.skyIrradiance);

    this.quad.material = this.sunLutMat;
    this.renderer.setRenderTarget(this.sunLutRT);
    this.renderer.render(this.quadScene, this.quadCamera);

    this.renderer.setRenderTarget(null);
  }

  /** Reads the LUTs back and reports their ranges, for diagnosing the sky. */
  dumpLuts(): unknown {
    const sky = new Float32Array(SKY_LUT_WIDTH * SKY_LUT_HEIGHT * 4);
    this.renderer.readRenderTargetPixels(this.skyMsRT, 0, 0, SKY_LUT_WIDTH, SKY_LUT_HEIGHT, sky);
    const sun = new Float32Array(SUN_LUT_WIDTH * 4);
    this.renderer.readRenderTargetPixels(this.sunLutRT, 0, 0, SUN_LUT_WIDTH, 1, sun);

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

  private resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.sceneRT.setSize(size.x, size.y);
    this.cloudRT.setSize(
      Math.ceil(size.x * this.options.marchScale),
      Math.ceil(size.y * this.options.marchScale),
    );
  }

  start(): void {
    this.clock.start();
    const loop = () => {
      requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.updateCamera(dt);

      // The clouds drift; the base volume slides slower than the detail one.
      this.drift.x += dt * 1.4;
      this.drift.y += dt * 0.4;

      const invViewProj = this.resolveMat.uniforms.uInvViewProj.value;
      invViewProj
        .multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
        .invert();
      this.cloudMat.uniforms.uInvViewProj.value.copy(invViewProj);
      this.cloudMat.uniforms.uCameraPos.value.copy(this.camera.position);
      this.cloudMat.uniforms.uCameraForward.value.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.cloudMat.uniforms.uTime.value += dt;
      this.cloudMat.uniforms.uDriftBase.value.set(this.drift.x, this.drift.y);
      this.cloudMat.uniforms.uDriftDetail.value.set(this.drift.x * 1.6, this.drift.y * 1.6);

      this.resolveMat.uniforms.uCameraPos.value.copy(this.camera.position);
      this.resolveMat.uniforms.uCameraForward.value.copy(
        this.cloudMat.uniforms.uCameraForward.value,
      );

      this.updateWeather();

      this.renderer.setRenderTarget(this.sceneRT);
      this.renderer.render(this.scene, this.camera);

      this.quad.material = this.cloudMat;
      this.renderer.setRenderTarget(this.cloudRT);
      this.renderer.render(this.quadScene, this.quadCamera);

      this.quad.material = this.resolveMat;
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.quadScene, this.quadCamera);

      this.frames++;
      this.fpsAccum += dt;
      if (this.fpsAccum >= 0.5) {
        this.fps = this.frames / this.fpsAccum;
        this.frames = 0;
        this.fpsAccum = 0;
      }
      this.hud.textContent = [
        `${this.fps.toFixed(0)} fps`,
        `pos ${this.position.x.toFixed(0)} ${this.position.y.toFixed(1)} ${this.position.z.toFixed(0)}`,
        `yaw ${((this.yaw * 180) / Math.PI).toFixed(0)}°  pitch ${((this.pitch * 180) / Math.PI).toFixed(0)}°`,
        `steps ${this.options.steps}  cover ${this.options.cover.toFixed(2)}  march ${this.options.marchScale}`,
        'drag to look · WASD to move',
      ].join('\n');
    };
    loop();
  }
}
