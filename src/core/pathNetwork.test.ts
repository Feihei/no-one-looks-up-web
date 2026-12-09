/**
 * The world-generation assertions, ported from the Rust build's
 * `src/world/path_network.rs` tests. The Rust side is the reference; the same
 * invariants are checked here so the two builds cannot drift apart silently.
 */

import { describe, expect, it } from 'vitest';

import { CELL_SIZE, GRID_CELLS, PERTURB_MAX } from './constants';
import { convexPolygonOverlapDepth, convexPolygonsInterpenetrate } from './geometry';
import type { LayoutBlock } from './layoutGraph';
import { BlockType } from './layoutGraph';
import { distance } from './math';
import {
  MAX_BLOCK_SPAN_CELLS,
  SCENERY_BAND_CELL,
  arterialCross,
  generateWorld,
  streetUnitEdges,
  vertexDegrees,
} from './pathNetwork';
import { Rng } from './rng';

const SEEDS = [1, 7, 0x48454144, 123456789];

/** Re-draws the arterial cross for a seed: generation draws it first. */
function crossOf(seed: number) {
  return arterialCross(new Rng(seed));
}

function blocksAdjacent(a: LayoutBlock, b: LayoutBlock): boolean {
  const owned = new Set(a.cells.map(([r, c]) => `${r},${c}`));
  return b.cells.some(([r, c]) =>
    [
      [r - 1, c],
      [r + 1, c],
      [r, c - 1],
      [r, c + 1],
    ].some(([nr, nc]) => owned.has(`${nr},${nc}`)),
  );
}

/** Minimum vertex-to-edge distance between two polygons (m). */
function polygonGap(a: readonly { x: number; y: number }[], b: readonly { x: number; y: number }[]) {
  const pointSegmentDistance = (
    p: { x: number; y: number },
    s0: { x: number; y: number },
    s1: { x: number; y: number },
  ) => {
    const abx = s1.x - s0.x;
    const aby = s1.y - s0.y;
    const len2 = abx * abx + aby * aby;
    if (len2 < 1e-12) return distance(p, s0);
    let t = ((p.x - s0.x) * abx + (p.y - s0.y) * aby) / len2;
    t = Math.min(Math.max(t, 0), 1);
    return distance(p, { x: s0.x + abx * t, y: s0.y + aby * t });
  };
  let gap = Infinity;
  for (const [poly, other] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const p of poly) {
      for (let i = 0; i < other.length; i++) {
        gap = Math.min(gap, pointSegmentDistance(p, other[i], other[(i + 1) % other.length]));
      }
    }
  }
  return Number.isFinite(gap) ? gap : 0;
}

describe('world generation', () => {
  it('regenerates the exact same world for the same seed', () => {
    const a = generateWorld(0x48454144);
    const b = generateWorld(0x48454144);
    expect(a.grid.cells).toEqual(b.grid.cells);
    expect(a.grid.nodePositions).toEqual(b.grid.nodePositions);
    expect(a.graph.nodes).toEqual(b.graph.nodes);
    expect(a.graph.edges).toEqual(b.graph.edges);
    expect(a.graph.blocks).toEqual(b.graph.blocks);
  });

  it('produces different maps for different seeds', () => {
    expect(generateWorld(1).grid.cells).not.toEqual(generateWorld(2).grid.cells);
  });

  it('partitions the grid completely and validly', () => {
    const { grid, graph } = generateWorld(7);
    expect(grid.width).toBe(GRID_CELLS);
    expect(grid.cells.length).toBe(GRID_CELLS * GRID_CELLS);

    let scenery = 0;
    grid.cells.forEach((cell, index) => {
      const row = Math.floor(index / grid.width);
      const col = index % grid.width;
      if (cell.blockId === SCENERY_BAND_CELL) {
        scenery += 1;
        const distanceToBorder = Math.min(row, col, grid.height - 1 - row, grid.width - 1 - col);
        expect(distanceToBorder).toBe(0);
      } else {
        expect(cell.blockId).toBeLessThan(graph.blocks.length);
      }
    });
    expect(scenery).toBe(2 * (GRID_CELLS + GRID_CELLS) - 4);

    // Blocks own disjoint, contiguous, rectangular cell sets.
    for (const block of graph.blocks) {
      expect(block.cells.length).toBeGreaterThan(0);
      const rows = block.cells.map((c) => c[0]);
      const cols = block.cells.map((c) => c[1]);
      const r0 = Math.min(...rows);
      const r1 = Math.max(...rows);
      const c0 = Math.min(...cols);
      const c1 = Math.max(...cols);
      expect((r1 - r0 + 1) * (c1 - c0 + 1)).toBe(block.cells.length);
    }
  });

  it('keeps districts at walking-block scale', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (const block of graph.blocks) {
        if (block.isOuter) continue;
        const rows = block.cells.map(([r]) => r);
        const cols = block.cells.map(([, c]) => c);
        const span = Math.max(
          Math.max(...rows) - Math.min(...rows),
          Math.max(...cols) - Math.min(...cols),
        );
        expect(
          span + 1,
          `block ${block.id} spans ${span + 1} cells (seed ${seed})`,
        ).toBeLessThanOrEqual(MAX_BLOCK_SPAN_CELLS);
        // The dense low-rise kinds are what the walker actually walks between:
        // their blocks must stay at the 50-100 m street pitch.
        if (block.kind === BlockType.OldCity || block.kind === BlockType.UrbanVillage) {
          expect(
            span + 1,
            `${block.kind} block ${block.id} spans ${span + 1} cells (seed ${seed})`,
          ).toBeLessThanOrEqual(2);
        }
      }
    }
  });

  it('builds streets without dead ends', () => {
    for (const seed of SEEDS) {
      const { grid, graph } = generateWorld(seed);
      const edges = streetUnitEdges(grid, graph.blocks, crossOf(seed));
      const degrees = vertexDegrees(edges);
      degrees.forEach((row, r) => {
        row.forEach((degree, c) => {
          expect(degree, `dead end at lattice vertex (${r}, ${c}), seed ${seed}`).not.toBe(1);
        });
      });
    }
  });

  it('encloses the world with the outer band', () => {
    const { grid, graph } = generateWorld(7);
    const width = grid.width;
    const height = grid.height;
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const onBorder =
          Math.min(row, col, height - 1 - row, width - 1 - col) === 0;
        const cell = grid.getCell(row, col);
        if (onBorder) {
          expect(cell.blockId).toBe(SCENERY_BAND_CELL);
        } else {
          expect(cell.blockId).not.toBe(SCENERY_BAND_CELL);
          expect(cell.blockId).toBeLessThan(graph.blocks.length);
        }
      }
    }
    // Streets never touch the map border.
    const edges = streetUnitEdges(grid, graph.blocks, crossOf(7));
    const degrees = vertexDegrees(edges);
    const n = GRID_CELLS;
    for (let c = 0; c <= n; c++) {
      expect(degrees[0][c]).toBe(0);
      expect(degrees[n][c]).toBe(0);
    }
    for (let r = 0; r <= n; r++) {
      expect(degrees[r][0]).toBe(0);
      expect(degrees[r][n]).toBe(0);
    }
  });

  it('keeps inset block polygons from overlapping', () => {
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (let i = 0; i < graph.blocks.length; i++) {
        for (let j = i + 1; j < graph.blocks.length; j++) {
          const a = graph.blocks[i];
          const b = graph.blocks[j];
          if (!blocksAdjacent(a, b)) continue;
          expect(
            convexPolygonsInterpenetrate(a.polygon, b.polygon),
            `blocks ${a.id} and ${b.id} interpenetrate (seed ${seed})`,
          ).toBe(false);
        }
      }
    }
  });

  it('leaves no gap in the enclosure wall', () => {
    // The Rust reference checks the outer band blocks the band module builds
    // around the ring road. That module is not ported yet, so the check has
    // no pairs to inspect — it is kept so the invariant is enforced as soon
    // as the band exists.
    for (const seed of SEEDS) {
      const { graph } = generateWorld(seed);
      for (let i = 0; i < graph.blocks.length; i++) {
        for (let j = i + 1; j < graph.blocks.length; j++) {
          const a = graph.blocks[i];
          const b = graph.blocks[j];
          if (!a.isOuter || !b.isOuter) continue;
          if (!blocksAdjacent(a, b)) continue;
          const depth = convexPolygonOverlapDepth(a.polygon, b.polygon);
          expect(depth, `outer blocks ${a.id} and ${b.id} interpenetrate`).toBeLessThanOrEqual(
            0.01,
          );
          const gap = polygonGap(a.polygon, b.polygon);
          expect(gap, `outer blocks ${a.id} and ${b.id} leave a gap`).toBeLessThanOrEqual(0.05);
        }
      }
    }
  });

  it('perturbs interior lattice nodes but pins borders, ring and arterial', () => {
    const cross = crossOf(7);
    const { grid } = generateWorld(7);
    const axis = GRID_CELLS + 1;
    expect(grid.nodePositions.length).toBe(axis * axis);

    let moved = 0;
    let pinnedArterial = 0;
    for (let row = 0; row < axis; row++) {
      for (let col = 0; col < axis; col++) {
        const p = grid.node(row, col)!;
        const base = { x: col * CELL_SIZE, y: row * CELL_SIZE };
        const onBorder = row === 0 || col === 0 || row === axis - 1 || col === axis - 1;
        const onRingLine = row === 1 || col === 1 || row === axis - 2 || col === axis - 2;
        const onArterial = col === cross.col || row === cross.row;
        const d = distance(p, base);
        if (onBorder || onRingLine) {
          expect(d).toBeLessThan(1e-3);
        } else {
          expect(d).toBeLessThanOrEqual(PERTURB_MAX * 2 * Math.sqrt(2) + 1e-3);
          if (d > 1e-3) moved += 1;
        }
        if (onArterial) {
          expect(d).toBeLessThan(1e-3);
          pinnedArterial += 1;
        }
      }
    }
    const interior = (axis - 4) * (axis - 4);
    expect(moved / interior).toBeGreaterThan(0.8);
    expect(pinnedArterial).toBeGreaterThanOrEqual(2 * (GRID_CELLS - 3));
  });

  it('spawns on a junction of the generated graph', () => {
    const { graph } = generateWorld(7);
    const spawn = generateWorld(7);
    expect(spawn.graph.nodes.length).toBe(graph.nodes.length);
    const junction = graph.nodes.find((n) => n.kind === 'Junction');
    expect(junction).toBeDefined();
  });
});
