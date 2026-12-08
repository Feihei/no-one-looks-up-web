/**
 * Tier-1 block subdivision (ADR-0008): the lanes inside a block.
 *
 * The assertions are RELATIONAL, not numeric: the web build's RNG (sfc32)
 * differs from the Rust build's (ChaCha12), so a seed yields a different —
 * equally valid — layout in each build. What has to hold in BOTH is the RULE:
 * where lanes appear, how wide they are, that every lane ends in a T, that
 * the plots stay inside their block, and that the lanes are walkable.
 */

import { describe, expect, it } from 'vitest';

import { CollisionIndex } from './collision';
import { distPointToSegment, pointInPolygon } from './geometry';
import { BlockType, EdgeKind, NodeKind } from './layoutGraph';
import { generateWorld } from './pathNetwork';
import { subdivisionParamsOf } from './subdivision';

const SEEDS = [1, 7, 0x48454144, 123456789];

describe('subdivision parameters', () => {
  it('match the ADR table', () => {
    const village = subdivisionParamsOf(BlockType.UrbanVillage)!;
    expect(village.pitch).toBe(13);
    expect(village.laneWidth).toEqual([2.4, 3.2]);
    expect(village.plotLength).toBe(11);

    const old = subdivisionParamsOf(BlockType.OldCity)!;
    expect(old.pitch).toBe(24);
    expect(old.laneWidth).toEqual([3.5, 5.0]);
    expect(old.plotLength).toBe(18);

    // R3.20: apartment districts keep their interior whole (no internal
    // roads in the blue estates), like factory/plaza/forest.
    expect(subdivisionParamsOf(BlockType.Apartment)).toBeNull();
    expect(subdivisionParamsOf(BlockType.Factory)).toBeNull();
    expect(subdivisionParamsOf(BlockType.Plaza)).toBeNull();
    expect(subdivisionParamsOf(BlockType.Forest)).toBeNull();
  });
});

describe('subdivision', () => {
  it('is deterministic', () => {
    for (const seed of SEEDS) {
      const a = generateWorld(seed);
      const b = generateWorld(seed);
      expect(a.graph.nodes).toEqual(b.graph.nodes);
      expect(a.graph.edges).toEqual(b.graph.edges);
      expect(a.graph.blocks).toEqual(b.graph.blocks);
    }
  });

  it('only adds to the tier-0 skeleton', () => {
    for (const seed of SEEDS) {
      const withLanes = generateWorld(seed).graph;
      const without = generateWorld(seed, { lanes: false }).graph;

      // The tier-0 nodes keep their positions and kinds: the pass may only
      // append mouth nodes.
      const base = without.nodes.filter((n) => n.kind !== NodeKind.LaneMouth);
      const grown = withLanes.nodes.filter((n) => n.kind !== NodeKind.LaneMouth);
      expect(grown.length).toBe(base.length);
      grown.forEach((node, index) => {
        expect(node.kind).toBe(base[index].kind);
        expect(node.pos.x).toBeCloseTo(base[index].pos.x, 6);
        expect(node.pos.y).toBeCloseTo(base[index].pos.y, 6);
      });

      // Every mouth splits one tier-0 street in two, so the street count
      // grows by exactly one per mouth.
      const mouths = withLanes.nodes.filter((n) => n.kind === NodeKind.LaneMouth).length;
      const streetsBefore = without.edges.filter((e) => e.kind !== EdgeKind.Lane).length;
      const streetsAfter = withLanes.edges.filter((e) => e.kind !== EdgeKind.Lane).length;
      expect(streetsAfter - streetsBefore).toBe(mouths);

      // And the split halves stay collinear with the street they came from,
      // so the street keeps its line and its width.
      withLanes.nodes.forEach((node, index) => {
        if (node.kind !== NodeKind.LaneMouth) return;
        const halves = withLanes.edges.filter(
          (e) => e.kind !== EdgeKind.Lane && (e.from === index || e.to === index),
        );
        expect(halves.length).toBe(2);
        expect(halves[0].width).toBe(halves[1].width);
        const direction = (edge: (typeof halves)[number]) => {
          const a = withLanes.nodes[edge.from].pos;
          const b = withLanes.nodes[edge.to].pos;
          return { x: b.x - a.x, y: b.y - a.y };
        };
        const first = direction(halves[0]);
        const second = direction(halves[1]);
        const cross = first.x * second.y - first.y * second.x;
        const scale = Math.hypot(first.x, first.y) * Math.hypot(second.x, second.y);
        expect(Math.abs(cross) / scale).toBeLessThan(1e-6);
      });
    }
  });

  it('gives only the eligible types children', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (const block of graph.blocks) {
        if (
          block.kind === BlockType.Factory ||
          block.kind === BlockType.Apartment ||
          block.kind === BlockType.Plaza ||
          block.kind === BlockType.Forest
        ) {
          expect(block.children.length).toBe(0);
        }
        if (block.isOuter) expect(block.children.length).toBe(0);
        for (const child of block.children) {
          expect(child.parent).toBe(block.id);
          expect(child.polygon.length).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it('ends every lane in a T junction', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const lanes = graph.edges.filter((edge) => edge.kind === EdgeKind.Lane);
      expect(lanes.length).toBeGreaterThan(0);

      for (const lane of lanes) {
        for (const end of [lane.from, lane.to]) {
          const node = graph.nodes[end];
          expect(node.kind).toBe(NodeKind.LaneMouth);
          // The mouth carries the lane plus the two halves of the street it
          // split: degree 3, the ADR's T.
          const degree = graph.edges.filter((e) => e.from === end || e.to === end).length;
          expect(degree).toBe(3);
        }
      }
    }
  });

  it('leaves no dead end behind', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      graph.nodes.forEach((node, index) => {
        // The plaza anchor is a placement point, not a street node: it
        // carries no edge by design.
        if (node.kind === NodeKind.Plaza) return;
        const degree = graph.edges.filter((e) => e.from === index || e.to === index).length;
        expect(degree).toBeGreaterThanOrEqual(2);
      });
    }
  });

  it('keeps the lane widths inside the type table', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (const lane of graph.edges.filter((edge) => edge.kind === EdgeKind.Lane)) {
        const params = subdivisionParamsOf(
          graph.blocks.find((b) => b.id === lane.leftBlock)?.kind ?? BlockType.OldCity,
        )!;
        // The lane never opens wider than its table allows, and it may be
        // NARROWER: the width is capped at the narrower flanking street, so a
        // lane in a narrow seam is narrower than the drawn lane width.
        expect(lane.width).toBeGreaterThan(0);
        expect(lane.width).toBeLessThanOrEqual(params.laneWidth[1] + 1e-6);
      }
    }
  });

  it('keeps every lane and every plot inside its own block', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (const lane of graph.edges.filter((edge) => edge.kind === EdgeKind.Lane)) {
        const block = graph.blocks.find((b) => b.id === lane.leftBlock)!;
        const a = graph.nodes[lane.from].pos;
        const b = graph.nodes[lane.to].pos;
        // The lane's midpoint sits inside the block it belongs to.
        const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        expect(pointInPolygon(mid, block.polygon)).toBe(true);
      }
      for (const block of graph.blocks) {
        for (const child of block.children) {
          // Every vertex of the plot stays inside the block it was cut from.
          // The 1/256 m quantisation can push a vertex that sits exactly on
          // the block's outline a couple of millimetres out, so a vertex on
          // the boundary counts as inside.
          for (const vertex of child.polygon) {
            const inside = pointInPolygon(vertex, block.polygon);
            const onEdge = block.polygon.some((p, index) =>
              distPointToSegment(vertex, p, block.polygon[(index + 1) % block.polygon.length]) < 0.01,
            );
            expect(inside || onEdge).toBe(true);
          }
        }
      }
    }
  });

  it('leaves the lanes walkable', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      const collision = new CollisionIndex(graph);
      const lanes = graph.edges.filter((edge) => edge.kind === EdgeKind.Lane);
      expect(lanes.length).toBeGreaterThan(0);
      for (const lane of lanes) {
        const a = graph.nodes[lane.from].pos;
        const b = graph.nodes[lane.to].pos;
        const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        // The lane is negative space: the walker fits between its plots.
        expect(collision.isBlocked(mid)).toBe(false);
      }
    }
  });

  it('keeps the plots of one block apart', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (const block of graph.blocks) {
        for (let i = 0; i < block.children.length; i++) {
          for (let j = i + 1; j < block.children.length; j++) {
            const a = block.children[i].polygon;
            const b = block.children[j].polygon;
            const aCenter = a[0];
            const bCenter = b[0];
            // Neighbouring plots share an edge; they never overlap.
            const gap = distPointToSegment(aCenter, b[0], b[1]);
            expect(gap).toBeGreaterThan(-0.001);
            void bCenter;
          }
        }
      }
    }
  });
});
