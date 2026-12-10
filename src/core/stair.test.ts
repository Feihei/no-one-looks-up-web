/**
 * The frame of the 外挂楼梯.
 *
 * A stair is the one prop whose parts have to meet, so its rules are pinned
 * as relations between the members: a storey's two flights rise exactly one
 * storey between them, every handrail end that is not against the wall joins
 * another rail, the landings sit where the flights arrive, and the whole
 * stair stays out of the middle of the lane.
 */

import { describe, expect, it } from 'vitest';

import {
  STAIR_HALF,
  STAIR_LANDING,
  STAIR_MEMBER,
  STAIR_REACH,
  STAIR_RISE,
  STAIR_RUN,
  STAIR_STOREY,
  STAIR_STEPS,
  STAIR_TREAD,
  type StairBox,
  type StairPrism,
  type StairStorey,
  planStairStorey,
} from './stair';

/** A three-storey stair, looking at its ground storey, a middle one and its top. */
const GROUND: StairStorey = { top: 3 * STAIR_STOREY, ground: true, topmost: false };
const MIDDLE: StairStorey = { top: 3 * STAIR_STOREY, ground: false, topmost: false };
const TOP: StairStorey = { top: 3 * STAIR_STOREY, ground: false, topmost: true };

/** The handrails of a storey. */
function rails(storey: StairStorey): StairPrism[] {
  return planStairStorey(storey).filter((m): m is StairPrism => m.part === 'rail');
}

/** The boxes of one part of a storey. */
function boxes(storey: StairStorey, part: 'tread' | 'landing' | 'column'): StairBox[] {
  return planStairStorey(storey).filter((m): m is StairBox => m.part === part && m.kind === 'box');
}

/** A rail's two ends: the middle of each of its end faces, as (z, y). */
function ends(rail: StairPrism): [number, number][] {
  const [from, to] = rail.section;
  const half = (from[1] - rail.section[3][1]) * 0.5;
  return [
    [from[0], from[1] - half],
    [to[0], to[1] - half],
  ];
}

describe('the external stair', () => {
  it('climbs exactly one storey in two flights', () => {
    const treads = boxes(MIDDLE, 'tread');
    expect(treads).toHaveLength(STAIR_STEPS * 2);
    const tops = treads.map((t) => t.max[1]).sort((a, b) => a - b);
    // The first step is one rise off the floor and the last is one storey up.
    expect(tops[0]).toBeCloseTo(STAIR_RISE, 6);
    expect(tops[tops.length - 1]).toBeCloseTo(STAIR_STOREY, 6);
    // Every step is one rise above the one before it.
    for (let i = 1; i < tops.length; i++) {
      expect(tops[i] - tops[i - 1]).toBeCloseTo(STAIR_RISE, 6);
    }
  });

  it('turns the corner on a landing between its two flights', () => {
    boxes(MIDDLE, 'tread');
    // The first flight climbs away from the wall on one half of the width,
    // the second comes back on the other half.
    const out = boxes(MIDDLE, 'tread').filter((t) => t.max[0] < 0);
    const back = boxes(MIDDLE, 'tread').filter((t) => t.min[0] > 0);
    expect(out).toHaveLength(STAIR_STEPS);
    expect(back).toHaveLength(STAIR_STEPS);
    const lowest = (list: StairBox[]): StairBox => list.reduce((a, t) => (t.min[1] < a.min[1] ? t : a));
    const highest = (list: StairBox[]): StairBox => list.reduce((a, t) => (t.min[1] > a.min[1] ? t : a));
    const firstOut = lowest(out);
    const lastOut = highest(out);
    const firstBack = lowest(back);
    const lastBack = highest(back);
    // Away from the wall: the last step is the farthest out and the highest.
    expect(lastOut.max[2]).toBeGreaterThan(firstOut.max[2]);
    expect(lastOut.max[1]).toBeCloseTo(STAIR_STOREY * 0.5, 6);
    // ... and back: the last step is against the wall, a storey up.
    expect(lastBack.max[2]).toBeLessThan(firstBack.max[2]);
    expect(lastBack.max[2]).toBeLessThan(STAIR_TREAD + 0.03);

    // The landings sit exactly where the flights arrive: one at half the
    // storey, out at the far end of the run; one at the storey's floor
    // against the wall.
    const landings = boxes(MIDDLE, 'landing');
    expect(landings).toHaveLength(2);
    const heights = landings.map((l) => l.max[1]).sort((a, b) => a - b);
    expect(heights[0]).toBeCloseTo(STAIR_STOREY * 0.5, 6);
    expect(heights[1]).toBeCloseTo(STAIR_STOREY, 6);
  });

  it('joins every handrail end that is not against the wall', () => {
    // The old stair's rail was a row of separate stepped strips, one per
    // tread, and it stopped wherever a flight ended. A handrail is only a
    // handrail if it runs on: each of its ends either meets another rail or
    // sits against the wall -- at the foot of the stair or at a door. "Meets"
    // allows no gap wider than the section of a rail.
    for (const storey of [GROUND, MIDDLE, TOP]) {
      const all = rails(storey);
      expect(all.length).toBeGreaterThan(8);
      for (const [i, rail] of all.entries()) {
        for (const end of ends(rail)) {
          const againstWall = Math.abs(end[0]) < 1e-9;
          if (againstWall) continue;
          const joined = all.some((other, j) => {
            if (j === i) return false;
            // The bands of the two rails meet or lie side by side across the
            // 2 cm gap between the flights.
            const beside = Math.min(rail.x1, other.x1) - Math.max(rail.x0, other.x0) > -0.1;
            return beside && ends(other).some((e) => Math.hypot(e[0] - end[0], e[1] - end[1]) <= STAIR_MEMBER + 1e-6);
          });
          expect(joined, `rail ${rail.x0}..${rail.x1} ends loose at z=${end[0].toFixed(2)} y=${end[1].toFixed(2)}`).toBe(true);
        }
      }
    }
  });

  it('keeps the handrail one height above the nosing line', () => {
    // A rail that sags towards its flight is a rail to trip on, and one that
    // floats above it is a rail to miss.
    for (const storey of [GROUND, MIDDLE, TOP]) {
      for (const rail of rails(storey)) {
        const [[z0, y0], [z1, y1]] = ends(rail);
        const slope = Math.abs(y1 - y0) / Math.max(Math.abs(z1 - z0), 1e-9);
        // Every rail is either level (on a landing) or parallel to a flight.
        expect(slope < 1e-6 || Math.abs(slope - (STAIR_STOREY * 0.5) / STAIR_RUN) < 1e-6).toBe(true);
        // ... and it never drops below knee height over the structure: the
        // lower rail of a pair is a mid-rail, not the handrail.
        expect(Math.min(y0, y1)).toBeGreaterThan(0.45);
      }
    }
  });

  it('stands on columns only once, from the ground to the top of the stair', () => {
    const columns = (storey: StairStorey): number =>
      planStairStorey(storey).filter((m) => m.part === 'column').length;
    expect(columns(GROUND)).toBe(2);
    // The storeys above hang on the frame below: a column per storey would
    // be the same column drawn three times over.
    expect(columns(MIDDLE)).toBe(0);
    expect(columns(TOP)).toBe(0);
    for (const column of boxes(GROUND, 'column')) {
      // It starts under the ground and reaches the top landing's floor.
      expect(column.min[1]).toBeLessThan(0);
      expect(column.max[1]).toBeCloseTo(GROUND.top, 6);
    }
  });

  it('guards the top landing all round when no flight leaves it', () => {
    // A stair that stops at a door leaves a platform in the air: with the
    // next flight's foot on it, one edge is the stair; without it, every
    // open edge needs a rail.
    expect(rails(TOP).length).toBeGreaterThan(rails(MIDDLE).length);
  });

  it('stays inside its own width and out of the middle of the lane', () => {
    for (const storey of [GROUND, MIDDLE, TOP]) {
      for (const member of planStairStorey(storey)) {
        const xs = member.kind === 'box' ? [member.min[0], member.max[0]] : [member.x0, member.x1];
        const zs = member.kind === 'box' ? [member.min[2], member.max[2]] : member.section.map((c) => c[0]);
        for (const x of xs) expect(Math.abs(x)).toBeLessThanOrEqual(STAIR_HALF + 1e-9);
        for (const z of zs) expect(z).toBeGreaterThanOrEqual(-1e-9);
        for (const z of zs) expect(z).toBeLessThanOrEqual(STAIR_REACH + 1e-9);
      }
    }
    // The narrowest village lane is 2.4 m: the stair leaves a gap to walk
    // through, and it is deeper than a flight alone -- it has a landing.
    expect(STAIR_REACH).toBeLessThan(2.0);
    expect(STAIR_REACH).toBeCloseTo(STAIR_RUN + STAIR_LANDING, 6);
  });
});
