/**
 * The crown silhouette metrics.
 *
 * These are the numbers the leaf art is tuned against, so they have to mean
 * what they claim: a solid sheet covers everything and encloses no hole, a
 * hollow frame encloses exactly one, and a transparent mask lets all the sky
 * through.
 */

import { describe, expect, it } from 'vitest';

import type { Mask } from './leafMask';
import { type LeafGeometryData, type WoodSegment, crownMetrics } from './treeMetrics';

function solidMask(size: number, value: number): Mask {
  return { width: size, height: size, alpha: new Uint8Array(size * size).fill(value) };
}

/** A flat quad from (x0, y0) to (x1, y1) in the z = 0 plane. */
function quad(x0: number, y0: number, x1: number, y1: number): LeafGeometryData {
  return {
    positions: [x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

/** Merges quads into one geometry. */
function merge(quads: LeafGeometryData[]): LeafGeometryData {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const part of quads) {
    const base = positions.length / 3;
    for (let index = 0; index < part.positions.length; index++) positions.push(part.positions[index]);
    for (let index = 0; index < part.uvs.length; index++) uvs.push(part.uvs[index]);
    for (let index = 0; index < part.indices.length; index++) indices.push(base + part.indices[index]);
  }
  return { positions, uvs, indices };
}

const NO_WOOD: WoodSegment[] = [];

describe('the crown metrics', () => {
  it('reports a solid sheet as fully covered with no holes', () => {
    const metrics = crownMetrics(quad(0, 0, 2, 2), NO_WOOD, solidMask(8, 255), {
      elevationDeg: 0,
    });
    expect(metrics.covered).toBeGreaterThan(0.98);
    expect(metrics.opening).toBeLessThan(0.02);
    expect(metrics.holes).toBe(0);
  });

  it('lets a transparent mask through and calls it all sky', () => {
    const metrics = crownMetrics(quad(0, 0, 2, 2), NO_WOOD, solidMask(8, 0), {
      elevationDeg: 0,
    });
    expect(metrics.covered).toBe(0);
    expect(metrics.opening).toBe(1);
    expect(metrics.holes).toBe(0);
  });

  it('counts the sky a hollow frame encloses as one hole', () => {
    // Four bars around a 0.5 m square gap.
    const frame = merge([
      quad(0, 0, 2, 0.5),
      quad(0, 1.5, 2, 2),
      quad(0, 0.5, 0.5, 1.5),
      quad(1.5, 0.5, 2, 1.5),
    ]);
    const metrics = crownMetrics(frame, NO_WOOD, solidMask(8, 255), { elevationDeg: 0 });
    expect(metrics.holes).toBe(1);
    // The gap is 0.5 x 1.0 m: an equivalent circle of ~0.8 m across.
    expect(metrics.medianHoleDiameter).toBeGreaterThan(0.5);
    expect(metrics.medianHoleDiameter).toBeLessThan(1.2);
    expect(metrics.holeBins.huge).toBeGreaterThan(0);
  });

  it('sees a branch block the sky where no leaf card is drawn', () => {
    // A transparent quad only defines the crown rectangle; the bar is what
    // covers pixels. A crown drawn as a branch frame must not measure as empty.
    const frame = quad(0, 0, 2, 2);
    const wood: WoodSegment[] = [{ start: [1, 0, 0], end: [1, 2, 0], radius: 0.25 }];
    const metrics = crownMetrics(frame, wood, solidMask(8, 0), { elevationDeg: 0 });
    expect(metrics.covered).toBeGreaterThan(0.1);
    expect(metrics.covered).toBeLessThan(0.6);
  });
});
