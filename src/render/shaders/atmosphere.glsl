// atmosphere.glsl — Rayleigh/Mie single scattering over a spherical planet.
//
// One source of truth for three consumers:
//   * the sky LUT pass      (radiance per equirect texel)
//   * the sun LUT pass      (transmittance per altitude)
//   * the cloud pass        (ambient sky lookup + sun colour)
//
// Metres throughout. The planet is earth-sized so the horizon and the
// twilight wedge land at the right angular scale — the game's camera looks up
// 22.55°–60° into a 0.8–3.2 km cloud shell, so the horizon gradient has to be
// where the eye expects it.

#define PI 3.141592653589793

const float PLANET_R = 6371000.0;
const float ATMOS_R = 6471000.0;
const vec3 BETA_R = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const float BETA_M = 3.996e-6;
const float MIE_G = 0.76;
const float H_R = 8000.0;
const float H_M = 1200.0;

// Overall radiance scale. The integral below is physical but unitless-ish, so
// this is the one knob that sets "how bright is the sky" before exposure.
const float SUN_SCALE = 20.0;

bool raySphere(vec3 ro, vec3 rd, float radius, out float t0, out float t1) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float disc = b * b - c;
  if (disc < 0.0) return false;
  disc = sqrt(disc);
  t0 = -b - disc;
  t1 = -b + disc;
  return true;
}

float densityR(float h) {
  return exp(-max(h, 0.0) / H_R);
}

float densityM(float h) {
  return exp(-max(h, 0.0) / H_M);
}

// Rayleigh and Mie optical depth from p to the top of the atmosphere along
// dir, cut short where the planet occludes the path.
//
// The samples are spaced exponentially: a near-horizontal ray at dusk stays
// inside the dense lower atmosphere for hundreds of kilometres, and uniform
// samples would step straight over the layer that actually matters.
vec2 opticalDepthToSpace(vec3 p, vec3 dir) {
  float t0, t1;
  if (!raySphere(p, dir, ATMOS_R, t0, t1)) return vec2(0.0);
  float tmax = t1;
  float g0, g1;
  if (raySphere(p, dir, PLANET_R, g0, g1) && g1 > 0.0) {
    tmax = min(tmax, max(g0, 0.0));
  }
  const int N = 8;
  float dt = 24.0;
  float t = 0.0;
  vec2 od = vec2(0.0);
  for (int i = 0; i < N; i++) {
    vec3 sp = p + dir * (t + dt * 0.5);
    float h = max(length(sp) - PLANET_R, 0.0);
    od += vec2(densityR(h), densityM(h)) * dt;
    t += dt;
    dt *= 4.0;
  }
  return od;
}

// Sunlight reaching p, after the trip through the atmosphere.
vec3 sunTransmittance(vec3 p, vec3 sunDir) {
  vec2 od = opticalDepthToSpace(p, sunDir);
  vec3 tau = BETA_R * od.x + vec3(BETA_M * 1.1) * od.y;
  return exp(-tau);
}

float rayleighPhase(float cosT) {
  return (3.0 / (16.0 * PI)) * (1.0 + cosT * cosT);
}

float miePhase(float cosT, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosT, 1e-4);
  return (3.0 / (8.0 * PI)) * ((1.0 - g2) * (1.0 + cosT * cosT)) /
         ((2.0 + g2) * pow(denom, 1.5));
}

// Single-scattered sky radiance along rd from ro (both planet-centred).
// `viewOdR` returns the Rayleigh optical depth of the view ray, which the
// second scattering order needs to attenuate the light it adds.
vec3 skyRadiance(vec3 ro, vec3 rd, vec3 sunDir, out float viewOdR) {
  viewOdR = 0.0;
  float t0, t1;
  if (!raySphere(ro, rd, ATMOS_R, t0, t1)) return vec3(0.0);

  // The camera sits inside the shell, so the near root is the shell's far side
  // behind the viewer (tens of thousands of km away for a ray that points up).
  // The integral starts at the camera, not at that root.
  t0 = max(t0, 0.0);

  float tmax = t1;
  float g0, g1;
  if (raySphere(ro, rd, PLANET_R, g0, g1) && g1 > 0.0) {
    tmax = max(g0, 0.0);
  }
  tmax = max(tmax, t0);

  const int N = 12;
  float dt = (tmax - t0) / float(N);
  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float odR = 0.0;
  float odM = 0.0;

  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (t0 + dt * (float(i) + 0.5));
    float h = max(length(p) - PLANET_R, 0.0);
    float dR = densityR(h) * dt;
    float dM = densityM(h) * dt;
    odR += dR;
    odM += dM;

    vec2 odSun = opticalDepthToSpace(p, sunDir);
    vec3 tau = BETA_R * (odR + odSun.x) + vec3(BETA_M * 1.1) * (odM + odSun.y);
    vec3 att = exp(-tau);
    sumR += dR * att;
    sumM += dM * att;
  }

  float cosT = dot(rd, sunDir);
  viewOdR = odR;
  return (BETA_R * sumR * rayleighPhase(cosT) +
          BETA_M * 1.1 * sumM * miePhase(cosT, MIE_G)) *
         SUN_SCALE;
}

// Henyey-Greenstein phase function, sr^-1.
float hg(float cosT, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * cosT, 1e-4), 1.5));
}

// The single-scattering dual lobe: a forward lobe (g = 0.8) weighted 0.7 and a
// backward lobe (g = -0.5) weighted 0.3. The backward lobe is what turns a
// backlit rim silver.
float cloudPhase(float cosT) {
  return 0.7 * hg(cosT, 0.8) + 0.3 * hg(cosT, -0.5);
}

// The dual lobe with the forward lobe's anisotropy narrowed, which is what the
// multiple-scattering octaves use.
float dualPhase(float cosT, float g) {
  return 0.7 * hg(cosT, g) + 0.3 * hg(cosT, -0.5);
}

// Equirectangular direction for a LUT texel: u is longitude, v is latitude.
vec3 equirectDirection(vec2 uv) {
  float lon = (uv.x * 2.0 - 1.0) * PI;
  float lat = (uv.y * 2.0 - 1.0) * PI * 0.5;
  return vec3(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon));
}

// Inverse of the above.
vec2 equirectUv(vec3 dir) {
  float lon = atan(dir.x, -dir.z);
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  return vec2(lon / (2.0 * PI) + 0.5, lat / PI + 0.5);
}
