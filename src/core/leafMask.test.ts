/**
 * The baked leaf masks.
 *
 * The masks are the only thing that decides whether a crown reads as leaves or
 * as a blob, so they are asserted headless: deterministic, non-empty, different
 * per species and variant, and soft at the edge (the supersample downsample is
 * the only antialiasing the atlas gets).
 */

import { describe, expect, it } from 'vitest';

import {
  ATLAS_SIZE,
  LEAF_SPECIES,
  LEAF_VARIANTS,
  SPRIG_CELL,
  type Mask,
  atlasMask,
  atlasMips,
  cellRect,
  maskCoverage,
  speciesSprigMask,
} from './leafMask';

describe('the leaf masks', () => {
  it('bakes the same cell byte-for-byte every time', () => {
    expect(speciesSprigMask(0, 2).alpha).toEqual(speciesSprigMask(0, 2).alpha);
  });

  it('varies between variants, so a crown is not a wallpaper repeat', () => {
    expect(speciesSprigMask(0, 0).alpha).not.toEqual(speciesSprigMask(0, 1).alpha);
  });

  it('draws a leaf mass with gaps, not a filled square', () => {
    for (let species = 0; species < LEAF_SPECIES.length; species++) {
      for (let variant = 0; variant < LEAF_VARIANTS; variant++) {
        const coverage = maskCoverage(speciesSprigMask(species, variant));
        expect(coverage).toBeGreaterThan(0.04);
        expect(coverage).toBeLessThan(0.8);
      }
    }
  });

  it('keeps a soft edge from the supersample downsample', () => {
    const mask = speciesSprigMask(0, 0);
    let partial = 0;
    for (const value of mask.alpha) {
      if (value > 8 && value < 247) partial++;
    }
    expect(partial).toBeGreaterThan(50);
  });

  it('lays every species and variant out inside one atlas', () => {
    const atlas = atlasMask();
    expect(atlas.width).toBe(ATLAS_SIZE);
    expect(atlas.height).toBe(ATLAS_SIZE);
    expect(atlasMask()).toBe(atlas);
    for (let species = 0; species < LEAF_SPECIES.length; species++) {
      for (let variant = 0; variant < LEAF_VARIANTS; variant++) {
        const cell = speciesSprigMask(species, variant);
        const ox = variant * SPRIG_CELL;
        const oy = species * SPRIG_CELL;
        for (let y = 0; y < SPRIG_CELL; y += 19) {
          const from = (oy + y) * ATLAS_SIZE + ox;
          expect(atlas.alpha.subarray(from, from + SPRIG_CELL)).toEqual(
            cell.alpha.subarray(y * SPRIG_CELL, (y + 1) * SPRIG_CELL),
          );
        }
      }
    }
  });

  it('returns non-overlapping cells, inset by half a texel', () => {
    const [u0, u1, v0, v1] = cellRect(1, 3);
    expect(u0).toBeGreaterThan(0.75);
    expect(u1).toBeLessThan(1);
    expect(v0).toBeGreaterThan(0.25);
    expect(v1).toBeLessThan(0.5);
    // Every species row is distinct.
    expect(cellRect(0, 0)[2]).not.toBe(cellRect(1, 0)[2]);
  });

  it('averages coverage down the mip chain, then thickens the far levels', () => {
    const mips = atlasMips();
    expect(mips[0].width).toBe(ATLAS_SIZE);
    expect(mips[mips.length - 1].width).toBe(1);
    // The chain must get smaller by halves.
    for (let level = 1; level < mips.length; level++) {
      expect(mips[level].width).toBe(Math.max(1, mips[level - 1].width >> 1));
    }
    // A box average keeps the leaf area: the mip's fractional alpha is the
    // distant crown's transparency, not a vanishing shape.
    expect(maskCoverage(mips[1])).toBeGreaterThan(0.02);
    expect(maskCoverage(mips[4])).toBeGreaterThan(0.005);
    // A plain average would hold every level at ~0.21 opacity, which reads as
    // pale grey against the dusk sky. The far levels must carry more alpha,
    // while level 0 stays untouched (the near leaves keep their cut-out).
    const mean = (mask: Mask): number =>
      mask.alpha.reduce((sum, a) => sum + a, 0) / (255 * mask.alpha.length);
    expect(Math.abs(mean(mips[1]) - mean(mips[0]))).toBeLessThan(0.05);
    expect(mean(mips[3])).toBeGreaterThan(mean(mips[1]) + 0.15);
    expect(mean(mips[5])).toBeGreaterThan(mean(mips[3]) + 0.15);
    // Zero texels stay zero: the cell margins and the big gaps stay open.
    expect(mips[4].alpha).toContain(0);
  });
});
