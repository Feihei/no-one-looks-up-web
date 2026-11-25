/**
 * Deterministic PRNG for world generation.
 *
 * The Rust build drives generation with `rand_chacha::StdRng` (ChaCha12);
 * this build uses sfc32 seeded through splitmix64. Both are deterministic per
 * seed and both are seeded exactly once per generation stage, so the same
 * seed always rebuilds the same world — but the two streams differ, so a seed
 * yields a different (equally valid) layout in each build. Web saves are
 * therefore web-only; see `docs/adr-0001-web-build.md`.
 *
 * The API mirrors the `rand` crate's shape so the ported generators read the
 * same as the Rust ones: `f32()` is `random::<f32>()`, `range()` is
 * `random_range()`, `bool()` is `random_bool()`.
 */
export class Rng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  constructor(seed: number) {
    // splitmix32 expands the 32-bit seed into four well-mixed words.
    let x = seed >>> 0;
    const next = (): number => {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
      return (z ^ (z >>> 15)) >>> 0;
    };
    this.s0 = next();
    this.s1 = next();
    this.s2 = next();
    this.s3 = next();
    // Discard the first few outputs so low-entropy seeds still start clean.
    for (let i = 0; i < 12; i++) this.nextU32();
  }

  /** The next 32-bit word. */
  nextU32(): number {
    const t = (this.s0 + this.s3) >>> 0;
    this.s0 = (this.s1 ^ (this.s1 >>> 9)) >>> 0;
    this.s2 = (this.s2 + (this.s2 << 3)) >>> 0;
    this.s3 = ((this.s3 << 21) | (this.s3 >>> 11)) >>> 0;
    this.s2 = (this.s2 + t) >>> 0;
    this.s3 = (this.s3 + this.s0) >>> 0;
    return t;
  }

  /** The next 64-bit word, as a pair of 32-bit halves. */
  nextU64(): [number, number] {
    const lo = this.nextU32();
    const hi = this.nextU32();
    return [lo, hi];
  }

  /** A uniform float in [0, 1). */
  f32(): number {
    // 24 bits of mantissa, like the `rand` crate's f32 sampling.
    return (this.nextU32() >>> 8) / 16777216;
  }

  /** A uniform float in [0, 1) with 53 bits of precision. */
  f64(): number {
    const [lo, hi] = this.nextU64();
    // 53 significant bits: the top 32 of hi plus the low 21 of lo.
    return (hi * 2097152 + (lo >>> 11)) / 9007199254740992;
  }

  /** A uniform float in [min, max]. */
  range(min: number, max: number): number {
    return min + (max - min) * this.f32();
  }

  /** A uniform integer in [min, max] (inclusive). */
  rangeInt(min: number, max: number): number {
    const span = max - min + 1;
    return min + Math.floor(this.f32() * span);
  }

  /** A uniform integer in [0, n). */
  below(n: number): number {
    return Math.floor(this.f32() * n);
  }

  /** True with probability `p`. */
  bool(p: number): boolean {
    return this.f32() < p;
  }

  /** A uniformly chosen element. */
  pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)];
  }
}

/**
 * Derives an independent stream seed from a master seed and a salt.
 *
 * Used to give every block its own deterministic sub-stream, so adding a
 * placement stage does not reshuffle the generation stage's draws.
 */
export function mixSeed(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}
