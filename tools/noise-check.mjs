// A JS transliteration of src/lab/shaders/noise.glsl, to check the noise on the
// CPU. Not shipped: it exists to make a shader bug reproducible outside a GPU.
const PERIOD = 4096;

function pcg3d(v) {
  // 32-bit unsigned arithmetic.
  const mul = (a, b) => Math.imul(a, b) >>> 0;
  const add = (a, b) => (a + b) >>> 0;
  let x = v[0], y = v[1], z = v[2];
  x = add(mul(x, 1664525), 1013904223);
  y = add(mul(y, 1664525), 1013904223);
  z = add(mul(z, 1664525), 1013904223);
  let nx = add(x, mul(y, z));
  let ny = add(y, mul(z, x));
  let nz = add(z, mul(x, y));
  x = nx >>> 0; y = ny >>> 0; z = nz >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  y = (y ^ (y >>> 16)) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  nx = add(x, mul(y, z));
  ny = add(y, mul(z, x));
  nz = add(z, mul(x, y));
  return [nx >>> 0, ny >>> 0, nz >>> 0];
}

function hash33(p) {
  const w = [(p[0] & (PERIOD - 1)) >>> 0, (p[1] & (PERIOD - 1)) >>> 0, (p[2] & (PERIOD - 1)) >>> 0];
  const h = pcg3d(w);
  return [(h[0] >>> 8) / 16777216, (h[1] >>> 8) / 16777216, (h[2] >>> 8) / 16777216];
}

function latticeGradient(cell) {
  const h = hash33(cell);
  const v = [h[0] * 2 - 1 + 1e-6, h[1] * 2 - 1 + 1e-6, h[2] * 2 - 1 + 1e-6];
  const len = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
}

function seedOffset(k) {
  return [(k * 1031) % 4096, (k * 2053) % 4096, (k * 3079) % 4096];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => a + (b - a) * t;

function perlin3Periodic(p, period, offset) {
  const fl = p.map(Math.floor);
  const i = fl.map((v, k) => v + offset[k]);
  const f = p.map((v, k) => v - fl[k]);
  const u = f.map((v) => v * v * v * (v * (v * 6 - 15) + 10));
  const m = period - 1;
  const at = (dx, dy, dz) => latticeGradient([(i[0] + dx) & m, (i[1] + dy) & m, (i[2] + dz) & m]);
  const ga = at(0, 0, 0), gb = at(1, 0, 0), gc = at(0, 1, 0), gd = at(1, 1, 0);
  const ge = at(0, 0, 1), gf = at(1, 0, 1), gg = at(0, 1, 1), gh = at(1, 1, 1);
  const va = dot(ga, f);
  const vb = dot(gb, [f[0] - 1, f[1], f[2]]);
  const vc = dot(gc, [f[0], f[1] - 1, f[2]]);
  const vd = dot(gd, [f[0] - 1, f[1] - 1, f[2]]);
  const ve = dot(ge, [f[0], f[1], f[2] - 1]);
  const vf = dot(gf, [f[0] - 1, f[1], f[2] - 1]);
  const vg = dot(gg, [f[0], f[1] - 1, f[2] - 1]);
  const vh = dot(gh, [f[0] - 1, f[1] - 1, f[2] - 1]);
  const x0 = mix(mix(va, vb, u[0]), mix(vc, vd, u[0]), u[1]);
  const x1 = mix(mix(ve, vf, u[0]), mix(vg, vh, u[0]), u[1]);
  return mix(x0, x1, u[2]) * 1.1547;
}

function fbm3Periodic(p, period, octaves) {
  let sum = 0, amplitude = 0.5, norm = 0;
  let q = p.slice(), n = period;
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * perlin3Periodic(q, n, seedOffset(o + 1));
    norm += amplitude;
    amplitude *= 0.5;
    q = q.map((v) => v * 2);
    n *= 2;
  }
  return sum / Math.max(norm, 1e-6);
}

// The coverage field, as the weather shader computes it.
const FIELD_MAX = 0.385;
let min = Infinity, max = -Infinity, sum = 0;
const samples = [];
for (let ty = 0; ty < 256; ty += 16) {
  for (let tx = 0; tx < 256; tx += 16) {
    const xz = [(tx + 0.5) * 62.5, (ty + 0.5) * 62.5];
    const q = [xz[0] / 4000, xz[1] / 4000];
    const n = fbm3Periodic([q[0], q[1], 0.31], 4, 3);
    const field = Math.min(Math.max(0.5 + 0.5 * n / FIELD_MAX, 0), 1);
    min = Math.min(min, field); max = Math.max(max, field); sum += field;
    if (samples.length < 6) samples.push({ tx, ty, n, field });
  }
}
console.log('field min/max/mean', min, max, sum / 256);
console.log(samples);

// The base volume's channels at a few points.
const perlin = Math.min(Math.max(0.5 + 0.5 * fbm3Periodic([0.11, 0.22, 0.33], 8, 3) / 0.55, 0), 1);
console.log('perlin sample', perlin);
