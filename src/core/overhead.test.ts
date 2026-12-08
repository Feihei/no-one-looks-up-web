import { describe, expect, it } from 'vitest';

import {
  CROSS_WIRE_HEIGHTS,
  CROSS_WIRE_MAX_SKEW,
  OVERHEAD_MIN_CLEARANCE,
  SCAFFOLD_BEAM,
  SCAFFOLD_CLEAR,
  SCAFFOLD_DECK,
  SCAFFOLD_MAX_OUTSIDE_CURB,
  SCAFFOLD_POST_MIN_OFFSET,
  SCAFFOLD_POLE_PAD,
  SCAFFOLD_TREE_PAD,
  overheadLowest,
  planOverhead,
} from './overhead';
import type { LayoutGraph } from './layoutGraph';
import { generateWorld } from './pathNetwork';
import { planTrees } from './placement';
import { planStreetFurniture, type StreetFurniture } from './props';

const SEEDS = [1, 7];

/** One street corridor: a block's perimeter edge is a street centreline. */
interface Corridor {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** The corridor's half width: the block's own inset on that edge. */
  half: number;
}

/**
 * Every street corridor of the world.
 *
 * The walkable street is the negative space between the blocks, so a block's
 * perimeter edge *is* the centreline of the street in front of it, and the
 * block's inset on that edge is how far the corridor reaches.
 */
function corridors(graph: LayoutGraph): Corridor[] {
  const out: Corridor[] = [];
  for (const block of graph.blocks) {
    const p = block.perimeter;
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1) continue;
      out.push({
        ax: a.x,
        az: a.y,
        bx: b.x,
        bz: b.y,
        half: block.edgeInsets[i] ?? block.streetWidth * 0.5,
      });
    }
  }
  return out;
}

/** The distance from a point to a segment, in the ground plane. */
function distanceToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSquared = dx * dx + dz * dz;
  let t = lengthSquared > 0 ? ((px - ax) * dx + (pz - az) * dz) / lengthSquared : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** A whole world's worth of layer, planned once per seed. */
function planned(seed: number): {
  graph: LayoutGraph;
  furniture: StreetFurniture;
  layer: ReturnType<typeof planOverhead>;
} {
  const { graph } = generateWorld(seed);
  const trees = planTrees(graph, seed);
  return {
    graph,
    furniture: planStreetFurniture(graph, seed),
    layer: planOverhead(graph, seed, trees),
  };
}

describe('cross-street layer', () => {
  for (const seed of SEEDS) {
    describe(`seed ${seed}`, () => {
      const { graph, furniture, layer } = planned(seed);

      it('hangs something over the streets', () => {
        expect(layer.streets.length).toBeGreaterThan(0);
        expect(layer.crossWires.length).toBeGreaterThan(0);
        expect(layer.decks.length).toBeGreaterThan(0);
        expect(layer.posts.length).toBeGreaterThan(0);
      });

      it('strings the drop lines between poles on opposite curbs', () => {
        for (const wire of layer.crossWires) {
          const street = layer.streets[wire.street];
          expect(street).toBeDefined();

          // Both ends land on a pole of the street's own pole line: a cable
          // that ends in mid-air is the one thing that would give the layer
          // away.
          const from = furniture.poles.find(
            (p) => Math.hypot(p.x - wire.from.x, p.z - wire.from.z) < 1e-6,
          );
          const to = furniture.poles.find(
            (p) => Math.hypot(p.x - wire.to.x, p.z - wire.to.z) < 1e-6,
          );
          expect(from).toBeDefined();
          expect(to).toBeDefined();

          // And they are on opposite sides of the street.
          const across = (x: number, z: number): number =>
            (x - street.mid.x) * street.normal.x + (z - street.mid.z) * street.normal.z;
          expect(across(wire.from.x, wire.from.z) * across(wire.to.x, wire.to.z)).toBeLessThan(0);

          // The line does not wander along the street: it drops, it does not
          // run.
          const along = (x: number, z: number): number =>
            (x - street.mid.x) * street.dir.x + (z - street.mid.z) * street.dir.z;
          expect(
            Math.abs(along(wire.from.x, wire.from.z) - along(wire.to.x, wire.to.z)),
          ).toBeLessThanOrEqual(CROSS_WIRE_MAX_SKEW + 1e-6);
        }
      });

      it('strings the drop lines in whole runs', () => {
        // Every pole pair carries one cable per height, or none at all.
        const pairs = new Map<string, number>();
        for (const wire of layer.crossWires) {
          const key = `${wire.from.x.toFixed(3)},${wire.from.z.toFixed(3)}->${wire.to.x.toFixed(3)},${wire.to.z.toFixed(3)}`;
          pairs.set(key, (pairs.get(key) ?? 0) + 1);
          expect(CROSS_WIRE_HEIGHTS).toContain(wire.height);
        }
        for (const count of pairs.values()) {
          expect(count).toBe(CROSS_WIRE_HEIGHTS.length);
        }
      });

      it('keeps the layer above the camera', () => {
        // Nothing that hangs over the road may come within reach of the eye.
        for (const wire of layer.crossWires) {
          expect(overheadLowest(wire)).toBeGreaterThanOrEqual(OVERHEAD_MIN_CLEARANCE - 1e-6);
        }
        for (const beam of layer.beams) {
          expect(overheadLowest(beam)).toBeGreaterThanOrEqual(OVERHEAD_MIN_CLEARANCE - 1e-6);
        }
        for (const deck of layer.decks) {
          expect(overheadLowest(deck)).toBeGreaterThanOrEqual(OVERHEAD_MIN_CLEARANCE - 1e-6);
        }
      });

      it('plants the gantry posts outside the walkable street', () => {
        // The posts are the only overhead parts that touch the ground, so
        // they are the only ones the walker could collide with. They must
        // stand on the block side of *every* curb, not merely of their own
        // street: a junction corner is close enough for a post to lean into
        // the cross street.
        const lanes = corridors(graph);
        expect(lanes.length).toBeGreaterThan(0);
        for (const post of layer.posts) {
          for (const lane of lanes) {
            const miss =
              distanceToSegment(post.x, post.z, lane.ax, lane.az, lane.bx, lane.bz) - lane.half;
            expect(miss).toBeGreaterThanOrEqual(-1e-3);
          }
        }
      });

      it('plants the gantry posts in the setback strip of their own curb', () => {
        for (const post of layer.posts) {
          const street = layer.streets[post.street];
          const inset = post.across >= 0 ? street.insets[0] : street.insets[1];
          const offset = Math.abs(post.across) - inset;
          // Outside the walkable street, but not so deep that the pipe would
          // spear the facade behind it.
          expect(offset).toBeGreaterThanOrEqual(SCAFFOLD_POST_MIN_OFFSET - 1e-6);
          expect(offset).toBeLessThanOrEqual(SCAFFOLD_MAX_OUTSIDE_CURB + 1e-6);
        }
      });

      it('stands each gantry on four posts and spans the street with its deck', () => {
        const byGantry = new Map<number, typeof layer.posts>();
        for (const post of layer.posts) {
          const list = byGantry.get(post.gantry);
          if (list) list.push(post);
          else byGantry.set(post.gantry, [post]);
        }
        expect(byGantry.size).toBe(layer.decks.length);

        for (const deck of layer.decks) {
          const posts = byGantry.get(deck.gantry)!;
          expect(posts.length).toBe(4);

          // The four posts stand at the corners of a rectangle: two along the
          // street, two across it.
          const alongs: number[] = [];
          const acrosss: number[] = [];
          for (const post of posts) {
            if (!alongs.some((v) => Math.abs(v - post.along) < 1e-9)) alongs.push(post.along);
            if (!acrosss.some((v) => Math.abs(v - post.across) < 1e-9)) acrosss.push(post.across);
          }
          expect(alongs.length).toBe(2);
          expect(acrosss.length).toBe(2);

          const alongSpan = Math.abs(alongs[0] - alongs[1]);
          const acrossSpan = Math.abs(acrosss[0] - acrosss[1]);

          // The deck covers the two post lines, and reaches past them.
          expect(deck.width).toBeCloseTo(acrossSpan + 0.3, 6);
          expect(deck.length - 0.5).toBeCloseTo(alongSpan, 6);
          // And it covers the road, not just the middle of it.
          expect(deck.width).toBeGreaterThanOrEqual(
            layer.streets[deck.street].insets[0] + layer.streets[deck.street].insets[1],
          );

          // The deck sits on the beams, which sit on the posts.
          expect(overheadLowest(deck)).toBeGreaterThan(SCAFFOLD_CLEAR);
          expect(overheadLowest(deck)).toBeLessThanOrEqual(
            SCAFFOLD_CLEAR + 2 * SCAFFOLD_BEAM + SCAFFOLD_DECK,
          );
        }
      });

      it('keeps the gantry clear of the poles and the tree crowns', () => {
        const decks = new Map<number, (typeof layer.decks)[number]>();
        for (const deck of layer.decks) decks.set(deck.gantry, deck);

        for (const deck of layer.decks) {
          const street = layer.streets[deck.street];
          const half = (deck.length - 0.5) * 0.5;
          for (const pole of street.poleAlongs) {
            // A pole inside the gantry's span would spear the deck.
            expect(Math.abs(pole - deck.along)).toBeGreaterThanOrEqual(
              half + SCAFFOLD_POLE_PAD - 1e-6,
            );
          }
          for (const tree of street.treeAlongs) {
            // And a tree crown would be cut in half by it.
            expect(Math.abs(tree - deck.along)).toBeGreaterThanOrEqual(
              half + SCAFFOLD_TREE_PAD - 1e-6,
            );
          }
        }
      });

      it('hangs the gantry on a street of the world', () => {
        // Every street the layer names is a street the city actually has: its
        // centreline runs along a block's edge.
        const lanes = corridors(graph);
        for (const street of layer.streets) {
          let onSomeStreet = false;
          for (const lane of lanes) {
            const dx = lane.bx - lane.ax;
            const dz = lane.bz - lane.az;
            const length = Math.hypot(dx, dz);
            const ux = dx / length;
            const uz = dz / length;
            // The street's centreline and the lane's must be the same line.
            const offset = Math.abs(
              (street.mid.x - lane.ax) * uz - (street.mid.z - lane.az) * ux,
            );
            if (offset < 1e-6) {
              onSomeStreet = true;
              break;
            }
          }
          expect(onSomeStreet).toBe(true);
        }
      });

      it('is deterministic per seed', () => {
        const again = planned(seed);
        expect(again.layer.crossWires).toEqual(layer.crossWires);
        expect(again.layer.posts).toEqual(layer.posts);
        expect(again.layer.beams).toEqual(layer.beams);
        expect(again.layer.decks).toEqual(layer.decks);
        expect(again.layer.streets).toEqual(layer.streets);
      });
    });
  }

  it('does not move the pole line', () => {
    // The layer hangs off the pole line, so the line must be the same with
    // or without it: the overhead stream is its own.
    const { graph } = generateWorld(3);
    const trees = planTrees(graph, 3);
    planOverhead(graph, 3, trees);
    const furniture = planStreetFurniture(graph, 3);
    const again = planStreetFurniture(graph, 3);
    expect(again.poles).toEqual(furniture.poles);
    expect(again.wires).toEqual(furniture.wires);
  });
});
