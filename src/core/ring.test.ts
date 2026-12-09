import { describe, expect, it } from 'vitest';

import { CELL_SIZE, OUTER_BAND_CELLS, WORLD_SIZE } from './constants';
import { generateWorld } from './pathNetwork';
import { applyRingCuts, planRingCuts } from './ring';

const SEEDS = [1, 7, 0x48454144];

const RING_LO = OUTER_BAND_CELLS * CELL_SIZE;
const RING_HI = WORLD_SIZE - OUTER_BAND_CELLS * CELL_SIZE;
const EPS = 0.6;

/** Whether a point sits on one of the four ring lines. */
function onAnyRing(x: number, z: number): boolean {
  return (
    Math.abs(x - RING_LO) < EPS ||
    Math.abs(x - RING_HI) < EPS ||
    Math.abs(z - RING_LO) < EPS ||
    Math.abs(z - RING_HI) < EPS
  );
}

describe('ring cuts', () => {
  it('is deterministic per seed', () => {
    const { graph } = generateWorld(7);
    expect(planRingCuts(graph, 7)).toEqual(planRingCuts(graph, 7));
  });

  it('removes ring stretches only, never an inner street', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const cuts = planRingCuts(graph, seed);
      expect(cuts.length).toBeGreaterThan(0);
      const nonRing = (g: typeof graph): number =>
        g.edges.filter((edge) => {
          const a = g.nodes[edge.from].pos;
          const b = g.nodes[edge.to].pos;
          return !(onAnyRing(a.x, a.y) && onAnyRing(b.x, b.y));
        }).length;
      const before = nonRing(graph);
      const totalBefore = graph.edges.length;
      applyRingCuts(graph, cuts);
      expect(nonRing(graph)).toBe(before);
      expect(graph.edges.length).toBeLessThan(totalBefore);
    }
  });

  it('leaves no dead-end street behind', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      applyRingCuts(graph, planRingCuts(graph, seed));
      const degree = new Map<number, number>();
      for (const edge of graph.edges) {
        degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
        degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
      }
      // A cut leaves the corner it isolates at degree zero; that is intended.
      // Every node that still has a street must keep at least two, or the walk
      // would end against the band that filled the corridor.
      for (const count of degree.values()) {
        expect(count).toBeGreaterThanOrEqual(2);
      }
    }
  });
});
