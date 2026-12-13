// resolve.frag.glsl — the full-resolution composite.
//
// The sky behind the layer, the layer's own scattered radiance and
// transmittance (the march runs at half resolution), the scene's aerial
// perspective, and the exposure and the tonemap.

precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
uniform sampler2D uCloud;
uniform sampler2D uSkyLut;
uniform sampler2D uSunLut;
uniform sampler2D uHillRidge;
uniform vec3 uHillPeak;
uniform vec3 uHillNear;
uniform vec3 uHillMid;
uniform vec3 uHillFar;
uniform vec3 uHillAirlight;

uniform mat4 uInvViewProj;
uniform vec3 uCameraPos;
uniform vec3 uCameraForward;
uniform vec3 uSunDir;
uniform float uNear;
uniform float uFar;
uniform float uAltitude;
uniform float uExposure;
uniform float uSunIntensity;
uniform float uFogDistance;
uniform int uDebug;
// The low tier's procedural cirrus: on, the volumetric march never runs.
uniform float uNoiseClouds;
uniform float uTime;

const float SUN_RADIUS = 0.00465;
const float MAX_SUN_ALTITUDE = 8000.0;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec3 sunColorAt(float altitude) {
  vec3 tr = texture(uSunLut, vec2(clamp(altitude / MAX_SUN_ALTITUDE, 0.0, 1.0), 0.5)).rgb;
  return tr * SUN_SCALE * uSunIntensity;
}

// A cheap procedural cirrus for the tiers that skip the volumetric march:
// the view ray is projected onto a plane ~2.6 km up, and a small value-noise
// fBm is thresholded into sparse, wind-stretched streaks. A few ALU ops per
// pixel — no textures, no bake, no march.
vec3 cirrusOver(vec3 dir, vec3 sky) {
  if (uNoiseClouds <= 0.0 || dir.y < 0.04) return sky;
  vec3 hit = uCameraPos + dir * (2600.0 / dir.y);
  vec2 uv = hit.xz * 0.0006;
  uv += vec2(uTime * 0.004, uTime * 0.001);
  uv.y *= 0.35; // streaks stretched along the wind
  float f = vnoise(uv) * 0.55 + vnoise(uv * 2.7) * 0.28 + vnoise(uv * 6.1) * 0.17;
  float density = smoothstep(0.52, 0.78, f) * 0.5;
  density *= smoothstep(0.04, 0.18, dir.y);
  vec3 lit = sunColorAt(uAltitude) * 0.05 + sky * 1.45;
  return mix(sky, lit, density);
}

// The sky's radiance in a direction, with the sun's disc added.
vec3 skyColor(vec3 dir) {
  vec3 col = texture(uSkyLut, equirectUv(dir)).rgb;

  float ang = acos(clamp(dot(dir, uSunDir), -1.0, 1.0));
  float disc = 1.0 - smoothstep(SUN_RADIUS * 0.85, SUN_RADIUS * 1.15, ang);
  col += sunColorAt(uAltitude) * disc * 0.3;

  // Below the horizon the planet occludes the sky; the LUT holds the aerial
  // perspective toward the ground, which is far too bright to read as ground.
  vec3 ro = vec3(0.0, PLANET_R + uAltitude, 0.0);
  float g0, g1;
  if (raySphere(ro, dir, PLANET_R, g0, g1) && g1 > 0.0) {
    col *= 0.10;
  }
  return col;
}

vec3 aces(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// The tonemap keeps the hue.
//
// A per-channel curve spends the shoulder unevenly: a bright orange goes in
// as (1.26, 0.48, 0.11) -- a hue of 23 degrees -- and comes out as
// (0.88, 0.70, 0.15), a hue of 46 degrees. The red saturates against the
// shoulder while the green still has room to rise, and the colour slides to
// yellow. That is the whole dusk grade undone at exactly the place it
// matters most: the glare around the sun.
//
// So the peak channel carries the hue and the other two keep their ratio to
// it. The result is then scaled back to the luminance the per-channel curve
// would have given, so the grade changes the colour and not the exposure:
// the walls keep their measured brightness against the sky, and only the
// over-exposed core of the glare loses some of it to the clip.
vec3 tonemap(vec3 x) {
  vec3 perChannel = aces(x);
  float peak = max(x.r, max(x.g, x.b));
  if (peak < 1e-6) return perChannel;
  vec3 kept = (x / peak) * aces(vec3(peak)).r;
  float want = dot(perChannel, LUMA);
  float have = dot(kept, LUMA);
  return clamp(kept * (want / max(have, 1e-6)), 0.0, 1.0);
}

void main() {
  vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec4 world = uInvViewProj * ndc;
  vec3 dir = normalize(world.xyz / world.w - uCameraPos);

  float depth = texture(uSceneDepth, vUv).r;
  float sceneDist = 1e9;
  if (depth < 1.0) {
    float z = depth * 2.0 - 1.0;
    float viewZ = (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
    sceneDist = viewZ / max(dot(dir, uCameraForward), 1e-4);
  }

  vec3 sky = skyColor(dir);
  vec3 skyBehind = cirrusOver(dir, sky);

  // The scene pass cleared to transparent black and the geometry wrote its
  // own alpha, so this is the fraction of the pixel the geometry covers: the
  // silhouette, at full resolution, with the MSAA coverage included. The sky
  // and the cloud are behind that, so they only show through the rest.
  vec4 scene = texture(uSceneColor, vUv);
  float coverage = scene.a;

  // The aerial perspective: the dusk haze between the camera and the street.
  float haze = 1.0 - exp(-sceneDist / uFogDistance);
  // The geometry, hazed. Its own colour is already weighted by the coverage,
  // so only the hazy part carries it.
  vec3 geometry = scene.rgb * (1.0 - haze) + coverage * sky * 0.85 * haze;

  vec4 cloud = texture(uCloud, vUv);
  if (uDebug > 0) {
    fragColor = vec4(clamp(cloud.rgb, 0.0, 1.0), 1.0);
    return;
  }
  // The sky behind the geometry, with the cloud in front of it. The cloud is
  // marched below full resolution, so it is cut by the full-res coverage
  // rather than by its own half-res silhouette: that keeps the edge of every
  // building crisp and leaves no bright rim along it.
  vec3 color = geometry + (1.0 - coverage) * (skyBehind * cloud.a + cloud.rgb);

  // The distant hills: three concentric ridge bands 640-840 m out, ported from
  // the Bevy build's `hills.rs`. A band follows the camera, so its bearing
  // relative to the eye is fixed and the ridge can be read from the view ray
  // alone. The row holds each layer's profile (R/G/B); `uHillPeak` is that
  // layer's peak as the sine of its elevation, so a ray is inside a band when
  // it points below that band's ridge.
  //
  // The Bevy bands are flat unlit colours, which reads as a cardboard ring: the
  // sky is warm toward the sun and cool away from it, and one tint cannot be
  // right in every bearing. So the terrain tint gets the air in front of it
  // added back -- the sky at this bearing, at horizon height, times a small
  // in-scattering coefficient (farther layers take more). That is aerial
  // perspective: the ridges stay darker than the sky, but pick up its hue and
  // brightness around the ring, warm on the sun side and cool on the other.
  vec3 ridge = texture(uHillRidge, vec2(equirectUv(dir).x, 0.5)).rgb;
  vec3 air = texture(uSkyLut, equirectUv(normalize(vec3(dir.x, 0.035, dir.z)))).rgb;
  vec3 nearC = uHillNear + air * uHillAirlight.x;
  vec3 midC = uHillMid + air * uHillAirlight.y;
  vec3 farC = uHillFar + air * uHillAirlight.z;
  vec3 hill = farC;
  hill = mix(hill, midC, step(dir.y, ridge.g * uHillPeak.y));
  hill = mix(hill, nearC, step(dir.y, ridge.r * uHillPeak.x));
  float hillMask = step(dir.y, ridge.b * uHillPeak.z);
  // Opaque and 640-840 m away: in front of the clouds, behind the scene's
  // silhouette (so only the uncovered fraction of the pixel takes the hill).
  color = mix(color, hill, hillMask * (1.0 - coverage));

  color *= uExposure;
  // The tonemap works on linear radiance; the sRGB encode happens in the
  // blit, after the temporal resolve. The hash dither hides the banding of
  // the byte LUTs the low tier runs on: a couple of least significant bits
  // there, half a bit on the full tiers where the LUTs are float and the
  // march already breaks the bands up.
  float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float ditherAmp = uNoiseClouds > 0.0 ? 2.0 : 0.5;
  fragColor = vec4(tonemap(color) + (dither - 0.5) / 255.0 * ditherAmp, 1.0);
}
