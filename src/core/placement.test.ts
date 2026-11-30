import { describe, expect, it } from 'vitest';

import { CollisionIndex } from './collision';
import { GRID_CELLS } from './constants';
import { convexHull, distPointToSegment } from './geometry';
import { BlockType } from './layoutGraph';
import { buildingParams, buildingFootprint, planBuildings, planTrees } from './placement';
import { arterialCross, generateWorld, streetUnitEdges } from './pathNetwork';
import { Rng } from './rng';

const SEEDS = [1, 7, 0x48454144, 123456789];

/** The four corners of an oriented footprint. */
function corners(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
): [number, number][] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([lx, lz]) => [x + lx * c - lz * s, z + lx * s + lz * c]);
}

/** Whether an oriented footprint fits inside an already computed hull. */
function footprintInsideHull(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
  hull: readonly { x: number; y: number }[],
): boolean {
  return corners(x, z, width, depth, yaw).every(([px, pz]) =>
    pointInHull(px, pz, hull),
  );
}

function pointInHull(px: number, pz: number, hull: readonly { x: number; y: number }[]): boolean {
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % n];
    const cross = (b.x - a.x) * (pz - a.y) - (b.y - a.y) * (px - a.x);
    if (cross < -1e-6) return false;
  }
  return true;
}

/**
 * The widest street half width at every lattice node.
 *
 * A junction is an open square as wide as the widest street meeting there,
 * so the corridor of a street is only checked outside that square.
 */
function junctionHalves(
  edges: readonly { vertices: [number, number][]; width: number }[],
): Map<string, number> {
  const halves = new Map<string, number>();
  for (const edge of edges) {
    const half = edge.width * 0.5;
    for (const [r, c] of edge.vertices) {
      const key = `${r},${c}`;
      halves.set(key, Math.max(halves.get(key) ?? 0, half));
    }
  }
  return halves;
}

/** A street corridor with the junction squares cut out of both ends. */
interface Corridor {
  from: { x: number; y: number };
  to: { x: number; y: number };
  half: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

describe('building parameters', () => {
  it('matches the ADR table', () => {
    const old = buildingParams(BlockType.OldCity)!;
    expect(old.length).toEqual([4, 6]);
    expect(old.setback).toBe(1);
    expect(old.streetTreeProbability).toBe(0.2);

    const apt = buildingParams(BlockType.Apartment)!;
    expect(apt.length).toEqual([25, 40]);
    expect(apt.streetTreeProbability).toBe(0.6);

    const factory = buildingParams(BlockType.Factory)!;
    expect(factory.length).toEqual([50, 50]);
    expect(factory.setback).toBe(10);
    expect(factory.streetTreeProbability).toBe(0.8);

    expect(buildingParams(BlockType.Plaza)).toBeNull();
    expect(buildingParams(BlockType.Forest)).toBeNull();
  });

  it('orders the tree probabilities old city < apartment < factory', () => {
    const old = buildingParams(BlockType.OldCity)!;
    const apt = buildingParams(BlockType.Apartment)!;
    const factory = buildingParams(BlockType.Factory)!;
    expect(old.streetTreeProbability).toBeLessThan(apt.streetTreeProbability);
    expect(apt.streetTreeProbability).toBeLessThan(factory.streetTreeProbability);
  });
});

describe('placement', () => {
  it('is deterministic per seed', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const a = planBuildings(graph, seed);
      const b = planBuildings(graph, seed);
      expect(a).toEqual(b);
    }
  });

  it('places buildings and trees', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      expect(planBuildings(graph, seed).length).toBeGreaterThan(0);
      expect(planTrees(graph, seed).length).toBeGreaterThan(0);
    }
  });

  it('sizes every tree by the species it is drawn as', () => {
    // The species decides the size, so the street reads as a row of trees
    // of different heights instead of one species repeated: the poplar
    // stands over the street, the street tree and the broadleaf are lower.
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const trees = planTrees(graph, seed);
      const mean = [0, 1, 2].map((species) => {
        const list = trees.filter((tree) => tree.species === species);
        expect(list.length).toBeGreaterThan(0);
        return list.reduce((sum, tree) => sum + tree.height, 0) / list.length;
      });
      expect(mean[0]).toBeGreaterThan(mean[1]);
      expect(mean[1]).toBeGreaterThan(mean[2]);
      // The poplar is the tree that closes over the street: four to five
      // storeys on average.
      expect(mean[0]).toBeGreaterThan(11);
    }
  });

  it('gives the poplar a narrow crown and the broadleaf a wide one', () => {
    // The crown's width follows the species' own proportions, so the
    // silhouette that reaches the sky is a column and not a ball.
    const { graph } = generateWorld(7);
    const trees = planTrees(graph, 7);
    const ratio = (species: number): number => {
      const list = trees.filter((tree) => tree.species === species);
      return (
        list.reduce((sum, tree) => sum + (tree.radius * 2) / tree.height, 0) / list.length
      );
    };
    expect(ratio(0)).toBeLessThan(ratio(1));
    expect(ratio(0)).toBeLessThan(ratio(2));
    expect(ratio(2)).toBeGreaterThan(0.5);
  });

  it('keeps buildings out of the streets and inside their block', () => {
    for (const seed of SEEDS) {
      const { grid, graph } = generateWorld(seed);
      const cross = arterialCross(new Rng(seed));
      const nodes = grid.nodePositions;
      const buildings = planBuildings(graph, seed);
      expect(buildings.length).toBeGreaterThan(0);

      const unitEdges = streetUnitEdges(grid, graph.blocks, cross);
      const halves = junctionHalves(unitEdges);

      // The physical corridor between two blocks is bounded by their own
      // cell edges, so the unit edges carry the clearance rule. The merged
      // runs in the graph are straight lines between junctions and drift
      // from the wobbled cell edges by up to the lattice perturbation, so
      // they cannot judge the clearance. The corridor is checked outside
      // the junction squares, which are open ground.
      const corridors: Corridor[] = [];
      for (const edge of unitEdges) {
        const a = nodes[edge.vertices[0][0] * (GRID_CELLS + 1) + edge.vertices[0][1]];
        const b = nodes[edge.vertices[1][0] * (GRID_CELLS + 1) + edge.vertices[1][1]];
        const half = edge.width * 0.5 - 1e-3;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const ha = halves.get(`${edge.vertices[0][0]},${edge.vertices[0][1]}`) ?? 0;
        const hb = halves.get(`${edge.vertices[1][0]},${edge.vertices[1][1]}`) ?? 0;
        if (ha + hb >= len) continue;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const from = { x: a.x + ux * ha, y: a.y + uy * ha };
        const to = { x: b.x - ux * hb, y: b.y - uy * hb };
        corridors.push({
          from,
          to,
          half,
          minX: Math.min(from.x, to.x),
          maxX: Math.max(from.x, to.x),
          minY: Math.min(from.y, to.y),
          maxY: Math.max(from.y, to.y),
        });
      }

      const hulls = graph.blocks.map((block) => convexHull(block.polygon));

      for (const building of buildings) {
        const pts = corners(building.x, building.z, building.width, building.depth, building.yaw);
        const box = buildingFootprint(
          building.x,
          building.z,
          building.width,
          building.depth,
          building.yaw,
        );
        for (const corridor of corridors) {
          if (
            box.maxX < corridor.minX - corridor.half ||
            box.minX > corridor.maxX + corridor.half ||
            box.maxZ < corridor.minY - corridor.half ||
            box.minZ > corridor.maxY + corridor.half
          ) {
            continue;
          }
          for (const [px, pz] of pts) {
            const d = distPointToSegment({ x: px, y: pz }, corridor.from, corridor.to);
            expect(d).toBeGreaterThanOrEqual(corridor.half);
          }
        }
        const inside = graph.blocks.some((_, index) =>
          footprintInsideHull(
            building.x,
            building.z,
            building.width,
            building.depth,
            building.yaw,
            hulls[index],
          ),
        );
        expect(inside).toBe(true);
      }
    }
  }, 120000);

  it('never overlaps two buildings of the same block', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const buildings = planBuildings(graph, seed);
      const byBlock = new Map<number, typeof buildings>();
      for (const building of buildings) {
        const list = byBlock.get(building.blockId) ?? [];
        list.push(building);
        byBlock.set(building.blockId, list);
      }
      for (const list of byBlock.values()) {
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = buildingFootprint(
              list[i].x,
              list[i].z,
              list[i].width,
              list[i].depth,
              list[i].yaw,
            );
            const b = buildingFootprint(
              list[j].x,
              list[j].z,
              list[j].width,
              list[j].depth,
              list[j].yaw,
            );
            const overlap =
              a.minX < b.maxX - 0.05 &&
              b.minX < a.maxX - 0.05 &&
              a.minZ < b.maxZ - 0.05 &&
              b.minZ < a.maxZ - 0.05;
            expect(overlap).toBe(false);
          }
        }
      }
    }
  });
});

describe('collision', () => {
  it('keeps a street point free', () => {
    const { graph } = generateWorld(7);
    const collision = new CollisionIndex(graph);
    // The spawn point sits on a junction, which is by definition walkable.
    const spawn = graph.nodes[0].pos;
    expect(collision.isBlocked({ x: spawn.x, y: spawn.y })).toBe(false);
  });

  it('pushes a point out of a block', () => {
    const { graph } = generateWorld(7);
    const collision = new CollisionIndex(graph);
    const block = graph.blocks.find((b) => b.polygon.length >= 3)!;
    const inside = {
      x: (block.polygon[0].x + block.polygon[2].x) / 2,
      y: (block.polygon[0].y + block.polygon[2].y) / 2,
    };
    expect(collision.isBlocked(inside)).toBe(true);
    const fixed = collision.resolve(inside);
    expect(collision.isBlocked(fixed)).toBe(false);
  });

  it('seals the outer band', () => {
    const { graph } = generateWorld(7);
    const collision = new CollisionIndex(graph);
    // The scenery band lies outside the ring road: it is not walkable.
    expect(collision.isBlocked({ x: 10, y: 10 })).toBe(true);
    expect(collision.isBlocked({ x: 790, y: 790 })).toBe(true);
    // The ring road itself is walkable.
    expect(collision.isBlocked({ x: 50, y: 50 })).toBe(false);
  });
});
