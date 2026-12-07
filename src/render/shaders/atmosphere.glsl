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
// The aerosol load. Bruneton's 3.996e-6 is a clean atmosphere; a dusk with
// any haze in it carries far more, and the Mie term is what spreads the
// reddened sunlight sideways into the band between the orange horizon and
// the blue zenith. That band is the violet in a real dusk.
const float BETA_M = 8.0e-6;
const float MIE_G = 0.76;
const float H_R = 8000.0;
const float H_M = 1200.0;

// The ozone layer.
//
// Ozone does not scatter, it absorbs, and it absorbs in the Chappuis band:
// a broad trough centred near 600 nm, so it eats green-yellow hardest and
// leaves red and blue nearly alone. The values are the extinction per metre
// at the three wavelengths the model samples (680 / 550 / 440 nm).
//
// This is where a dusk's violet comes from, and it is not a subtle effect.
// The sunlight reaching the air has to come in almost horizontally at a
// 2.6 degree sun, so it crosses the ozone layer over hundreds of kilometres:
// the green is down by nearly half by the time it gets here, and what is left
// is red where the path was long and blue where it was short. Multiply that
// by the Rayleigh coefficient and the olive band that a scattering-only model
// produces turns violet.
//
// Without this term the sky has no violet in it at all: the model gives
// yellow-green low down, cyan in the middle and blue at the zenith.
//
// The values are Bruneton's, scaled up: his column is a light one, and the
// dusk this game wants has the heavy air that goes with a real sunset.
const vec3 BETA_O3 = vec3(0.910e-6, 2.633e-6, 0.119e-6);
const float O3_CENTER = 25000.0;
const float O3_HALF = 15000.0;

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

// The ozone's number density: a tent centred at 25 km, half-width 15 km, so
// it runs from 10 km to 40 km.
float densityO3(float h) {
  return max(0.0, 1.0 - abs(h - O3_CENTER) / O3_HALF);
}

// The heights the atmosphere is cut into.
//
// The optical depth has to be integrated over the whole atmosphere, and the
// densities are steep functions of height: Rayleigh falls off with an 8 km
// scale height, Mie with 1.2 km, and the ozone sits in a layer between 10 km
// and 40 km. At dusk a ray crosses all of it — the sun's path is hundreds of
// kilometres long — so the integral is taken layer by layer rather than along
// the ray: each layer contributes its own density times the length of the ray
// inside it.
//
// Sampling the ray directly used to miss the low atmosphere completely. The
// path through it is hundreds of kilometres long, so even twenty-odd samples
// put the first one tens of kilometres out, above the air that does the
// scattering. The sky came out pale and the warm band around the sun came
// out missing.
const int LAYER_COUNT = 20;
const float LAYER_H[LAYER_COUNT] = float[LAYER_COUNT](
  0.0, 700.0, 1500.0, 2500.0, 4000.0, 6000.0, 8000.0, 10000.0, 12000.0,
  15000.0, 18000.0, 22000.0, 26000.0, 30000.0, 35000.0, 40000.0, 50000.0,
  65000.0, 90000.0, 150000.0);

// The ray's segment inside the shell between two heights, and when it enters
// and leaves it.
//
// The ray's distance from the planet's centre is sqrt(|p|^2 + 2 b t + t^2)
// with b = dot(p, dir), so the two shells are crossed at t = -b +- s(r), and
// s(r) - s(r0) is the length of the path between them. A ray that leaves the
// planet and one that falls into it use the two roots in opposite order, but
// the length is the same either way.
float shellSegment(vec3 p, vec3 dir, float h0, float h1, out float tEnter, out float tExit) {
  float rp = dot(p, p);
  float b = dot(p, dir);
  float r0 = PLANET_R + h0;
  float r1 = PLANET_R + h1;
  float s0 = sqrt(max(b * b - (rp - r0 * r0), 0.0));
  float s1 = sqrt(max(b * b - (rp - r1 * r1), 0.0));
  if (b >= 0.0) {
    tEnter = -b + s0;
    tExit = -b + s1;
  } else {
    tEnter = -b - s1;
    tExit = -b - s0;
  }
  return max(tExit - tEnter, 0.0);
}

// Rayleigh, Mie and ozone optical depth from p to the top of the atmosphere
// along dir, layer by layer.
vec3 opticalDepthToSpace(vec3 p, vec3 dir) {
  // The earth's shadow. A ray into the sun that runs into the planet never
  // arrives, so the point sees no direct sunlight at all. With the sun 2.6
  // degrees up the shadow's ceiling is at 134 km — far above the air that
  // scatters, which is why the upper sky at dusk is lit by scattered light
  // alone and reads blue rather than the horizon's orange.
  float g0, g1;
  if (raySphere(p, dir, PLANET_R, g0, g1) && g1 > 0.0) {
    return vec3(1e9);
  }

  vec3 od = vec3(0.0);
  for (int i = 0; i < LAYER_COUNT - 1; i++) {
    float tEnter, tExit;
    float seg = shellSegment(p, dir, LAYER_H[i], LAYER_H[i + 1], tEnter, tExit);
    float hMid = (LAYER_H[i] + LAYER_H[i + 1]) * 0.5;
    od += vec3(densityR(hMid), densityM(hMid), densityO3(hMid)) * seg;
  }
  return od;
}

// Sunlight reaching p, after the trip through the atmosphere.
vec3 sunTransmittance(vec3 p, vec3 sunDir) {
  vec3 od = opticalDepthToSpace(p, sunDir);
  vec3 tau = BETA_R * od.x + vec3(BETA_M * 1.1) * od.y + BETA_O3 * od.z;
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

  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float odR = 0.0;
  float odM = 0.0;
  float odO3 = 0.0;

  // One step per layer of the atmosphere: the ray's segment inside each one,
  // the air's density there, and the sunlight that reaches it.
  for (int i = 0; i < LAYER_COUNT - 1; i++) {
    float tEnter, tExit;
    shellSegment(ro, rd, LAYER_H[i], LAYER_H[i + 1], tEnter, tExit);
    float tA = max(tEnter, t0);
    float tB = min(tExit, tmax);
    float seg = max(tB - tA, 0.0);
    if (seg <= 0.0) continue;

    float hMid = (LAYER_H[i] + LAYER_H[i + 1]) * 0.5;
    float dR = densityR(hMid) * seg;
    float dM = densityM(hMid) * seg;
    odR += dR;
    odM += dM;
    odO3 += densityO3(hMid) * seg;

    // The scattering point, and the sunlight that has to reach it: through
    // the rest of the atmosphere along the ray, and through the atmosphere
    // again along the sun's path.
    vec3 p = ro + rd * ((tA + tB) * 0.5);
    vec3 odSun = opticalDepthToSpace(p, sunDir);
    vec3 tau = BETA_R * (odR + odSun.x) + vec3(BETA_M * 1.1) * (odM + odSun.y) +
               BETA_O3 * (odO3 + odSun.z);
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
