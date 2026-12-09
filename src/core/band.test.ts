import { describe, expect, it } from 'vitest';

import {
  BAND_INNER,
  CUT_REACH,
  cutCovers,
  planBand,
  planBandSquares,
} from './band';
import { WORLD_SIZE } from './constants';
import { generateWorld } from './pathNetwork';
import { planRingCuts, type RingCut } from './ring';

/** The corners of an oriented footprint. */
function corners(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
): { x: number; z: number }[] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([lx, lz]) => ({ x: x + lx * c - lz * s, z: z + lx * s + lz * c }));
}

const SEEDS = [1, 7, 0x48454144];

describe('scenery band', () => {
  it('gives every side of the ring a row', () => {
    for (const seed of SEEDS) {
      const { buildings, trees } = planBand(seed);
      // Perimeter is 3200 m at ~9 m of frontage: expect a few hundred.
      expect(buildings.length).toBeGreaterThan(200);

      // Count per side: on its band side of the boundary AND past the corner
      // cut, so the corner neighbours are not double counted.
      const onSide = (x: number, z: number, side: number): boolean => {
        switch (side) {
          case 0:
            return z < BAND_INNER && x > BAND_INNER;
          case 1:
            return z > WORLD_SIZE - BAND_INNER && x < WORLD_SIZE - BAND_INNER;
          case 2:
            return x < BAND_INNER && z > BAND_INNER;
          default:
            return x > WORLD_SIZE - BAND_INNER && z < WORLD_SIZE - BAND_INNER;
        }
      };
      for (let side = 0; side < 4; side++) {
        const count = buildings.filter((b) => onSide(b.x, b.z, side)).length;
        expect(count).toBeGreaterThan(40);
      }
      expect(trees.length).toBeGreaterThan(40);
    }
  });

  it('stands the row in the sealed band', () => {
    for (const seed of SEEDS) {
      for (const building of planBand(seed).buildings) {
        for (const corner of corners(
          building.x,
          building.z,
          building.width,
          building.depth,
          building.yaw,
        )) {
          expect(corner.x).toBeGreaterThanOrEqual(-1e-3);
          expect(corner.x).toBeLessThanOrEqual(WORLD_SIZE + 1e-3);
          expect(corner.z).toBeGreaterThanOrEqual(-1e-3);
          expect(corner.z).toBeLessThanOrEqual(WORLD_SIZE + 1e-3);
          const inBand =
            corner.x <= BAND_INNER ||
            corner.x >= WORLD_SIZE - BAND_INNER ||
            corner.z <= BAND_INNER ||
            corner.z >= WORLD_SIZE - BAND_INNER;
          expect(inBand).toBe(true);
        }
      }
    }
  });

  it('leaves the band empty behind the row', () => {
    for (const building of planBand(0x48454144).buildings) {
      expect(building.depth + 1.6).toBeLessThan(BAND_INNER * 0.5);
    }
  });

  it('places every object once', () => {
    for (const seed of SEEDS) {
      const seen = new Set<string>();
      for (const building of planBand(seed).buildings) {
        const key = `b${Math.round(building.x * 4)},${Math.round(building.z * 4)}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });

  it('opens 2-4 pocket squares per side without touching the corners', () => {
    for (const seed of SEEDS) {
      const squares = planBandSquares(seed);
      for (let side = 0; side < 4; side++) {
        const own = squares.filter((square) => square.side === side);
        expect(own.length).toBeGreaterThanOrEqual(2);
        expect(own.length).toBeLessThanOrEqual(4);
        for (let i = 0; i < own.length; i++) {
          const square = own[i];
          expect(square.depth).toBeGreaterThanOrEqual(10);
          expect(square.depth).toBeLessThanOrEqual(18);
          expect(square.from).toBeGreaterThan(BAND_INNER + 30);
          expect(square.to).toBeLessThan(WORLD_SIZE - BAND_INNER - 30);
          // Adjacent squares never merge into one wide notch.
          if (i > 0) expect(square.from).toBeGreaterThan(own[i - 1].to + 20);
        }
      }
      expect(planBand(seed).squares).toEqual(squares);
    }
  });

  it('steps the row forward over every cut ring edge', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const cuts = planRingCuts(graph, seed);
      const band = planBand(seed, cuts);
      expect(band.cuts).toEqual(cuts);
      for (const cut of cuts) {
        const mid = (cut.from + cut.to) / 2;
        // A cut building is one whose center sits past `BAND_INNER` — i.e. it
        // has stepped out over the ring corridor the removed street ran in.
        const filled = band.buildings.some((building) => {
          const along = cut.side < 2 ? building.x : building.z;
          const across =
            cut.side === 0
              ? building.z
              : cut.side === 1
                ? WORLD_SIZE - building.z
                : cut.side === 2
                  ? building.x
                  : WORLD_SIZE - building.x;
          return Math.abs(along - mid) <= 8 && across > BAND_INNER + 1;
        });
        expect(filled).toBe(true);
      }
    }
  });

  it('covers the cut corridor and nothing beside it', () => {
    const cuts: RingCut[] = [{ side: 0, from: 90, to: 140 }];
    expect(cutCovers(115, BAND_INNER + CUT_REACH * 0.5, cuts)).toBe(true);
    expect(cutCovers(60, BAND_INNER + CUT_REACH * 0.5, cuts)).toBe(false);
    // Behind the band line is always solid band, not a cut.
    expect(cutCovers(115, BAND_INNER - 3, cuts)).toBe(false);
  });

  it('is deterministic per seed', () => {
    expect(planBand(7)).toEqual(planBand(7));
  });
});
