// noise.glsl — the periodic Perlin and Worley the cloud volumes are built from.
//
// A transliteration of bevy_elements::noise (vendor/bevy_elements/src/noise.wesl):
// the same PCG hash, the same periodic Perlin lattice and the same Worley
// search, so the web volumes carry the same cloud shapes as the Bevy build.
//
// The lattice is periodic with NOISE_PERIOD cells on every axis; a periodic
// Perlin octave of period `n` wraps its cell indices modulo `n`, so the noise
// tiles with the texture period and the drift can run forever without a seam.

const int NOISE_PERIOD = 4096;

uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

vec3 hash33(ivec3 p) {
  ivec3 w = p & ivec3(NOISE_PERIOD - 1);
  return vec3(pcg3d(uvec3(w)) >> 8u) * (1.0 / 16777216.0);
}

vec3 latticeGradient(ivec3 cell) {
  return normalize(hash33(cell) * 2.0 - 1.0 + vec3(1e-6));
}

// Integer lattice offset that decorrelates an octave (a different hash seed
// without moving the lattice).
vec3 seedOffset(int k) {
  return vec3(
    float((k * 1031) % 4096),
    float((k * 2053) % 4096),
    float((k * 3079) % 4096)
  );
}

// Gradient (Perlin) noise on a lattice that wraps every `period` cells on every
// axis. Roughly in [-1, 1], quintic interpolation.
float perlin3Periodic(vec3 p, int period, vec3 offset) {
  vec3 fl = floor(p);
  ivec3 i = ivec3(fl) + ivec3(offset);
  vec3 f = p - fl;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec3 m = ivec3(period - 1);

  vec3 ga = latticeGradient(i & m);
  vec3 gb = latticeGradient((i + ivec3(1, 0, 0)) & m);
  vec3 gc = latticeGradient((i + ivec3(0, 1, 0)) & m);
  vec3 gd = latticeGradient((i + ivec3(1, 1, 0)) & m);
  vec3 ge = latticeGradient((i + ivec3(0, 0, 1)) & m);
  vec3 gf = latticeGradient((i + ivec3(1, 0, 1)) & m);
  vec3 gg = latticeGradient((i + ivec3(0, 1, 1)) & m);
  vec3 gh = latticeGradient((i + ivec3(1, 1, 1)) & m);

  float va = dot(ga, f);
  float vb = dot(gb, f - vec3(1.0, 0.0, 0.0));
  float vc = dot(gc, f - vec3(0.0, 1.0, 0.0));
  float vd = dot(gd, f - vec3(1.0, 1.0, 0.0));
  float ve = dot(ge, f - vec3(0.0, 0.0, 1.0));
  float vf = dot(gf, f - vec3(1.0, 0.0, 1.0));
  float vg = dot(gg, f - vec3(0.0, 1.0, 1.0));
  float vh = dot(gh, f - vec3(1.0, 1.0, 1.0));

  float x0 = mix(mix(va, vb, u.x), mix(vc, vd, u.x), u.y);
  float x1 = mix(mix(ve, vf, u.x), mix(vg, vh, u.x), u.y);
  return mix(x0, x1, u.z) * 1.1547;
}

// Fractal sum of periodic Perlin octaves (lacunarity 2, gain 0.5), divided by
// the sum of the amplitudes.
float fbm3Periodic(vec3 p, int period, int octaves) {
  float sum = 0.0;
  float amplitude = 0.5;
  float norm = 0.0;
  vec3 q = p;
  int n = period;
  for (int o = 0; o < octaves; o++) {
    sum += amplitude * perlin3Periodic(q, n, seedOffset(o + 1));
    norm += amplitude;
    amplitude *= 0.5;
    q = q * 2.0;
    n = n * 2;
  }
  return sum / max(norm, 1e-6);
}

// Worley (cellular) noise: the distance to the nearest feature point, in
// lattice units. `period` > 0 wraps the lattice so the result tiles.
float worley3(vec3 p, int period) {
  vec3 fl = floor(p);
  ivec3 i = ivec3(fl);
  vec3 f = p - fl;
  float best = 1e9;
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        ivec3 o = ivec3(x, y, z);
        ivec3 c = i + o;
        if (period > 0) {
          c = ((c % period) + period) % period;
        }
        vec3 d = vec3(o) + hash33(c) - f;
        best = min(best, dot(d, d));
      }
    }
  }
  return sqrt(best);
}

// Inverted Worley: 1 at a feature point, 0 in the middle of a cell.
float invertedWorley(vec3 x, int k) {
  return 1.0 - min(worley3(x * float(k), k), 1.0);
}
