// cloud.frag.glsl — the primary ray march of the cloud layer, at half
// resolution.
//
// A transliteration of the Bevy build's clouds/march.wesl: the same cumulus
// density model, the same six-sample light cone, the same dual-lobe phase and
// Hillaire multiple-scattering octaves, the same ambient source. The one
// difference is the shell's geometry: the Bevy build's shell is a sphere about
// the planet's centre, this one is a flat slab, which the 0.8-3.2 km layer
// and the 22.55-60 degree view make indistinguishable.
//
// Output: the scattered radiance and the transmittance of the layer.

precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneDepth;
uniform sampler3D uBaseNoise;
uniform sampler3D uDetailNoise;
uniform sampler2D uWeather;
uniform sampler2D uSunLut;

uniform vec2 uMarchTexel;

uniform mat4 uInvViewProj;
uniform vec3 uCameraPos;
uniform vec3 uCameraForward;
uniform vec3 uSunDir;
uniform float uNear;
uniform float uFar;
uniform int uSteps;
uniform int uLightSteps;
uniform float uCover;
uniform float uAmbientScale;
uniform vec4 uGradient;
uniform float uSigma;
uniform float uDome;
uniform float uErosion;
uniform float uWindSkew;
uniform vec2 uWindDir;
uniform vec2 uDriftBase;
uniform vec2 uDriftDetail;
uniform vec2 uWeatherOrigin;
uniform float uWeatherExtent;
uniform float uSunIntensity;
uniform vec3 uSkyIrradiance;
uniform float uTime;
uniform int uDebug;
uniform float uClassic;

const float CLOUD_BOTTOM = 800.0;
const float CLOUD_TOP = 3200.0;
const float BASE_TILE = 2048.0;
const float DETAIL_TILE = 512.0;
const float MAX_SUN_ALTITUDE = 8000.0;
const float CONE_TAN = 0.1;
const float AMBIENT_BOTTOM = 0.45;
const float MIN_TRANSMITTANCE = 0.01;
/// The march's limit, m. The visible cloud is within ~10 km; beyond that the
/// far veil takes over.
const float MAX_MARCH_M = 16000.0;
/// The distance at which the cloud extinction starts to fade toward the limit.
const float FADE_START_M = 12000.0;
/// The path length past the fade over which the far field builds up to its
/// mean cover, m: a few cloud widths, so a full deck does not let the sky
/// through at the horizon.
const float FAR_LENGTH_M = 4000.0;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// The depth of this march pixel, taken at the farthest of its four corners.
//
// The march runs below full resolution, so one march pixel covers a block of
// the screen. The cloud has to fill that block right up to a silhouette,
// otherwise the block next to a building comes out empty and the bilinear
// upsample spreads that hole into a bright strip of bare sky along every
// building edge. So the clip is conservative: the cloud is only cut where
// the whole block is covered by geometry. The resolve pass then cuts it back
// to the exact silhouette, at full resolution (see resolve.frag.glsl).
float sceneDepthConservative(vec2 uv) {
  vec2 e = uMarchTexel * 0.5;
  float d = 0.0;
  d = max(d, texture(uSceneDepth, uv + vec2(-e.x, -e.y)).r);
  d = max(d, texture(uSceneDepth, uv + vec2(e.x, -e.y)).r);
  d = max(d, texture(uSceneDepth, uv + vec2(-e.x, e.y)).r);
  d = max(d, texture(uSceneDepth, uv + vec2(e.x, e.y)).r);
  return d;
}

// ---------------------------------------------------------------------------
// The density model.
// ---------------------------------------------------------------------------

// The height gradient: density ramps in between q.x and q.y and out between
// q.z and q.w, as fractions of the layer's height.
float heightGradientQ(float f, vec4 q) {
  float up = clamp((f - q.x) / max(q.y - q.x, 1e-4), 0.0, 1.0);
  float down = 1.0 - clamp((f - q.z) / max(q.w - q.z, 1e-4), 0.0, 1.0);
  return up * down;
}

// The rounded top of a cumuliform cloud: the dome factor is the weather map's
// A channel (0 at a blob's edge, 1 deep inside), `cell` jitters the profile
// per cell.
float cumulusEnvelope(float f, float dome, float cell, float weight) {
  float profile = pow(max(dome, 0.0), 0.62) * mix(0.65, 1.35, cell);
  float shaped = mix(0.45, 1.0, clamp(profile, 0.0, 1.0));
  float s = mix(1.0, shaped, clamp(weight, 0.0, 1.0));
  return 1.0 - smoothstep(s * 0.25, s, f);
}

// Wispy toward the base, billowy above it.
float billowWeight(float f) {
  return smoothstep(0.05, 0.25, f);
}

// The dimensional profile of a cumuliform cloud: the rounded envelope times
// the kind's height gradient times the coverage times the convective cells.
float cumulusProfile(float f, float dome, float r, float cell, float cover, vec4 grad, float domeWeight) {
  float c = clamp(cover, 0.0, 1.0);
  float closed = c * c * c * c;
  float gaps = mix(0.75 * smoothstep(0.25, 0.65, cell), 1.0, closed);
  float envelope = cumulusEnvelope(f, dome, cell, domeWeight);
  return envelope * heightGradientQ(f, grad) * r * gaps;
}

// The noise composite: the base Perlin-Worley shape, the base Worley octaves
// and the detail octaves.
float noiseComposite(float f, float shape, float lf, float hf) {
  float wispy = 0.6 * shape + 0.4 * (1.0 - hf);
  float billowy = 0.5 * shape + 0.3 * lf + 0.2 * hf;
  return mix(wispy, billowy, billowWeight(f));
}

// The largest noise composite any detail value gives: the coarse march's
// bound, so it never steps over a cloud the fine one would draw.
float noiseBound(float f, float shape, float lf) {
  return mix(0.6 * shape + 0.4, 0.5 * shape + 0.3 * lf + 0.2, billowWeight(f));
}

// Nubis' value erosion: 0 wherever the noise is below 1 - d, and a cloud's
// core as dense as its kind allows however thin the profile that carved it.
float valueErosion(float noise, float d) {
  if (d <= 0.0) return 0.0;
  return sqrt(clamp((noise - (1.0 - d)) / d, 0.0, 1.0));
}

// The flat base of a cumuliform cloud: the condensation level is a plane.
float cumulusBase(float f) {
  return smoothstep(0.0, 0.06, f);
}

// How much of the detail noise a step of `dt` metres resolves.
float detailWeight(float dt) {
  return 1.0 - smoothstep(DETAIL_TILE / 8.0, DETAIL_TILE / 4.0, dt);
}

vec4 weatherAt(vec2 xz) {
  return texture(uWeather, (xz - uWeatherOrigin) / uWeatherExtent);
}

// The base volume at a wind-leaned point: the world XZ minus the drift over
// the tile, and the absolute altitude over the tile.
vec4 baseAt(vec2 lean, float h) {
  return texture(uBaseNoise, vec3(lean.x, h, lean.y) / BASE_TILE);
}

vec4 detailAt(vec2 lean, float h) {
  return texture(uDetailNoise, vec3(lean.x, h, lean.y) / DETAIL_TILE);
}

// The density of the cloud at one point, 0-1.
//
// Two ways to place the noise threshold:
//   uClassic = 0  the Bevy build's: the threshold is 1 - d, where d is the
//                  whole profile (envelope × gradient × coverage × gaps). That
//                  profile sits well below 1 almost everywhere, so the noise
//                  has to be near its maximum to survive — and only its finest
//                  octaves ever are, which is what leaves a sky of popcorn.
//   uClassic = 1  Nubis' original: the threshold is 1 - coverage, and the
//                  profile multiplies the result. The noise's low frequencies
//                  then carve the shape and its high ones only fray it.
float densityFrom(float f, float shape, float lf, float hf, vec4 w, float cell, float d) {
  float composite = noiseComposite(f, shape, lf, hf);
  if (uClassic > 0.5) {
    float profile = d / max(w.r, 1e-3);
    return valueErosion(composite, w.r) * profile * cumulusBase(f);
  }
  return valueErosion(composite, d) * cumulusBase(f);
}

// The extinction at a point of altitude `h`, m^-1. `detail` is how much of
// the detail noise the sample can resolve: 0 skips the tap (the light march).
float cloudSigma(vec2 xz, float h, float detail, out float f) {
  f = (h - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM);
  if (f < 0.0 || f > 1.0) return 0.0;
  vec4 w = weatherAt(xz);
  if (w.r <= 0.0) return 0.0;

  vec2 lean = xz - f * uWindSkew * uWindDir;
  vec4 b4 = baseAt(lean - uDriftBase, h);
  float lf = 0.625 * b4.g + 0.25 * b4.b + 0.125 * b4.a;
  float shape = clamp((b4.r + 1.0 - lf) / (2.0 - lf), 0.0, 1.0);

  float rawHf = 0.5;
  if (detail > 0.0) {
    vec4 d4 = detailAt(lean - uDriftDetail, h);
    rawHf = 0.45 * d4.r + 0.30 * d4.g + 0.25 * d4.b;
  }
  float hf = mix(0.5, rawHf, detail);

  float d = cumulusProfile(f, w.a, w.r, b4.g, uCover, uGradient, uDome);
  float density = densityFrom(f, shape, lf, hf, w, b4.g, d);
  // Cloud-side erosion: the detail noise eats the edges, which is what makes
  // a silhouette frayed instead of smooth.
  //
  // The erosion fades out with `detail`, the weight of the detail noise the
  // step can resolve. `detail` runs out where the step grows past
  // DETAIL_TILE/4, and the step grows with the ray's elevation, so switching
  // the erosion off there instead of fading it would draw a ring around the
  // sky: the cloud above the ring would be denser than the cloud below it.
  if (density > 0.0) {
    float wispy = mix(rawHf, 1.0 - rawHf, clamp(10.0 * f, 0.0, 1.0));
    float lo = uErosion * wispy * detail;
    density = clamp((density - lo) / (1.0 - max(lo, 1e-4)), 0.0, 1.0);
  }
  return uSigma * density;
}

// The base-shape term, 0 outside cloud: what the coarse march samples.
float coarseShape(vec2 xz, float h) {
  float f = (h - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM);
  if (f < 0.0 || f > 1.0) return 0.0;
  vec4 w = weatherAt(xz);
  if (w.r <= 0.0) return 0.0;
  vec2 lean = xz - f * uWindSkew * uWindDir;
  vec4 b4 = baseAt(lean - uDriftBase, h);
  float lf = 0.625 * b4.g + 0.25 * b4.b + 0.125 * b4.a;
  float shape = clamp((b4.r + 1.0 - lf) / (2.0 - lf), 0.0, 1.0);
  float d = cumulusProfile(f, w.a, w.r, b4.g, uCover, uGradient, uDome);
  float threshold = uClassic > 0.5 ? w.r : d;
  return max(noiseBound(f, shape, lf) - (1.0 - threshold), 0.0);
}

// ---------------------------------------------------------------------------
// The lighting model.
// ---------------------------------------------------------------------------

// The sun's colour at an altitude: the transmittance of the atmosphere on the
// way in, times the sun's illuminance.
vec3 sunColorAt(float altitude) {
  vec3 tr = texture(uSunLut, vec2(clamp(altitude / MAX_SUN_ALTITUDE, 0.0, 1.0), 0.5)).rgb;
  return tr * SUN_SCALE * uSunIntensity;
}

// Whether the light reaches a point of altitude `h`: below the planet's
// horizon it does not, and the blend is over half a sun disc.
float planetVisibility(float h, float mu) {
  float muH = -sqrt(max(h * (2.0 * PLANET_R + h), 0.0)) / (PLANET_R + h);
  return smoothstep(muH - 0.0044, muH + 0.0044, mu);
}

// The ambient source of luminance `s` in the colour of the sky's irradiance.
vec3 ambientLight(float s) {
  float lum = dot(uSkyIrradiance, LUMA);
  if (lum <= 1e-12) return vec3(s);
  return uSkyIrradiance * (s / lum);
}

// Optical depth toward the light from a point: six samples in a cone, base
// shape only. The segment lengths 30, 60, 120, 240, 480 m and a far sample at
// 1800 m covering 1740 m; each sample sits at a fixed golden-angle azimuth
// around the light direction.
float lightOpticalDepth(vec3 p) {
  float dist[6] = float[6](15.0, 60.0, 150.0, 330.0, 690.0, 1800.0);
  float len[6] = float[6](30.0, 60.0, 120.0, 240.0, 480.0, 1740.0);
  vec3 l = uSunDir;
  vec3 helper = abs(l.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 e1 = normalize(cross(l, helper));
  vec3 e2 = cross(l, e1);
  float tau = 0.0;
  for (int j = 0; j < 6; j++) {
    if (j >= uLightSteps) break;
    float phi = 2.39996323 * float(j + 1);
    vec3 perp = cos(phi) * e1 + sin(phi) * e2;
    vec3 o = p + l * dist[j] + perp * (CONE_TAN * dist[j]);
    float f;
    tau += cloudSigma(o.xz, o.y, 0.0, f) * len[j];
  }
  return tau;
}

// Hillaire's analytic multiple-scattering octaves: the light that has bounced
// off the cloud twice or more, as three attenuated, phase-shifted copies of
// the single-scattering answer. This is what keeps a dusk cloud from going
// black on its shadowed side.
float multiScatter(float tauL, float cosT) {
  float a = 0.4;
  float b = 0.4;
  float c = 0.7;
  float sum = 0.0;
  for (int i = 0; i < 3; i++) {
    sum += a * exp(-tauL * b) * dualPhase(cosT, 0.8 * c);
    a *= 0.4;
    b *= 0.4;
    c *= 0.7;
  }
  return sum;
}

// Single scattering with the dual-lobe phase and Beer-powder, plus the
// multiple-scattering octaves and the ambient source.
vec3 cloudScatter(vec3 sun, float tauL, float cosT, float powderWeight, vec3 ambient) {
  float powder = mix(1.0, 1.0 - exp(-2.0 * tauL), powderWeight);
  float bounced = multiScatter(tauL, cosT);
  return sun * (powder * exp(-tauL) * cloudPhase(cosT) + bounced) + ambient;
}

bool intersectSlab(vec3 ro, vec3 rd, float y0, float y1, out float t0, out float t1) {
  if (abs(rd.y) < 1e-5) {
    if (ro.y < y0 || ro.y > y1) return false;
    t0 = 0.0;
    t1 = 1e9;
    return true;
  }
  float a = (y0 - ro.y) / rd.y;
  float b = (y1 - ro.y) / rd.y;
  t0 = max(min(a, b), 0.0);
  t1 = max(a, b);
  return t1 > t0;
}

// A horizontal slice through the density model, for diagnosing it: the values
// the march would see at one altitude, before any lighting.
vec4 debugSlice(vec3 dir, float altitude) {
  if (abs(dir.y) < 1e-4) return vec4(0.0);
  float t = (altitude - uCameraPos.y) / dir.y;
  if (t <= 0.0) return vec4(0.0);
  vec3 p = uCameraPos + dir * t;
  float f = (altitude - CLOUD_BOTTOM) / (CLOUD_TOP - CLOUD_BOTTOM);
  vec4 w = weatherAt(p.xz);
  vec2 lean = p.xz - f * uWindSkew * uWindDir;
  vec4 b4 = baseAt(lean - uDriftBase, altitude);
  float lf = 0.625 * b4.g + 0.25 * b4.b + 0.125 * b4.a;
  float shape = clamp((b4.r + 1.0 - lf) / (2.0 - lf), 0.0, 1.0);
  vec4 d4 = detailAt(lean - uDriftDetail, altitude);
  float rawHf = 0.45 * d4.r + 0.30 * d4.g + 0.25 * d4.b;
  float d = cumulusProfile(f, w.a, w.r, b4.g, uCover, uGradient, uDome);
  float composite = noiseComposite(f, shape, lf, rawHf);
  float density = densityFrom(f, shape, lf, rawHf, w, b4.g, d);

  if (uDebug == 1) return vec4(vec3(density), 1.0);
  if (uDebug == 2) return vec4(vec3(d), 1.0);
  if (uDebug == 3) return vec4(vec3(composite), 1.0);
  if (uDebug == 4) return vec4(vec3(w.r), 1.0);
  if (uDebug == 5) return vec4(vec3(w.a), 1.0);
  if (uDebug == 6) return vec4(vec3(shape), 1.0);
  if (uDebug == 7) return vec4(vec3(rawHf), 1.0);
  if (uDebug == 8) return vec4(vec3(lf), 1.0);
  return vec4(0.0);
}

void main() {
  vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec4 world = uInvViewProj * ndc;
  vec3 dir = normalize(world.xyz / world.w - uCameraPos);

  if (uDebug > 0) {
    fragColor = vec4(debugSlice(dir, 1200.0).rgb, 1.0);
    return;
  }

  float depth = sceneDepthConservative(vUv);
  float sceneDist = 1e9;
  if (depth < 1.0) {
    float z = depth * 2.0 - 1.0;
    float viewZ = (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
    sceneDist = viewZ / max(dot(dir, uCameraForward), 1e-4);
  }

  vec3 radiance = vec3(0.0);
  float transmittance = 1.0;

  float t0, t1;
  if (intersectSlab(uCameraPos, dir, CLOUD_BOTTOM, CLOUD_TOP, t0, t1)) {
    t1 = min(t1, min(sceneDist, MAX_MARCH_M));
    if (t1 > t0) {
      float n = float(uSteps);
      float dt = clamp((t1 - t0) / n, 25.0, 400.0);
      dt = max(dt, (t1 - t0) / (1.5 * n));
      float jitter = hash12(gl_FragCoord.xy + fract(uTime) * 137.0);
      float t = t0 + dt * jitter;

      float cosT = dot(dir, uSunDir);
      float powderWeight = clamp(0.5 - 0.5 * cosT, 0.0, 1.0);
      float detail = detailWeight(dt);
      float ambientTop = max(dot(uSkyIrradiance, LUMA), dot(sunColorAt(uCameraPos.y), LUMA) * 0.004) * uAmbientScale;

      bool coarse = true;
      int empty = 0;
      float resume = t;

      for (int it = 0; it < 256; it++) {
        if (t >= t1 || transmittance < MIN_TRANSMITTANCE) break;
        vec3 p = uCameraPos + dir * t;

        if (coarse) {
          if (coarseShape(p.xz, p.y) > 0.0) {
            coarse = false;
            empty = 0;
            t = max(t - 2.0 * dt, resume);
          } else {
            t += 2.0 * dt;
          }
          continue;
        }

        float f;
        float sigma = cloudSigma(p.xz, p.y, detail, f);
        // Distant cloud thins out with distance instead of ending in a hard
        // wall at the march limit; the far veil takes over behind it.
        sigma *= 1.0 - smoothstep(FADE_START_M, MAX_MARCH_M, t);
        if (sigma <= 0.0) {
          empty += 1;
          if (empty >= 10) {
            coarse = true;
            resume = t + dt;
          }
          t += dt;
          continue;
        }
        empty = 0;

        float seg = clamp(t1 - (t - dt * jitter), 0.0, dt);
        float stepT = exp(-sigma * seg);

        float tauL = lightOpticalDepth(p);
        vec3 sun = sunColorAt(p.y) * planetVisibility(p.y, uSunDir.y);
        vec3 ambient = ambientLight(ambientTop * (AMBIENT_BOTTOM + (1.0 - AMBIENT_BOTTOM) * clamp(f, 0.0, 1.0)));
        vec3 scatter = cloudScatter(sun, tauL, cosT, powderWeight, ambient);

        radiance += transmittance * scatter * (1.0 - stepT);
        transmittance *= stepT;
        t += dt;
      }

      // A march that stopped on its transmittance floor met an opaque cloud:
      // the rest of the column scatters like what was met.
      if (transmittance < MIN_TRANSMITTANCE) {
        radiance /= (1.0 - transmittance);
        transmittance = 0.0;
      }

      // The far veil: past the fade the marched cloud thins out and a uniform
      // deck takes over behind it, lit by the sky and by the sun through the
      // deck. Smooth in the ray, so it cannot alias.
      float veilLength = max(t1 - max(t0, FADE_START_M), 0.0);
      float above = smoothstep(-0.03, 0.0, dir.y);
      float veilAlpha = uCover * (1.0 - exp(-veilLength / FAR_LENGTH_M)) * above;
      if (veilAlpha > 0.0) {
        vec3 veilSun = sunColorAt(CLOUD_BOTTOM) * planetVisibility(CLOUD_BOTTOM, uSunDir.y);
        vec3 veilRad = veilSun * 0.25 + ambientLight(ambientTop * AMBIENT_BOTTOM);
        radiance += transmittance * veilAlpha * veilRad;
        transmittance *= 1.0 - veilAlpha;
      }
    }
  }

  fragColor = vec4(radiance, transmittance);
}
