/**
 * Block-first world generation (port of the Rust `src/world/path_network.rs`,
 * ADR-0002/0004).
 *
 * Algorithm: the map is partitioned into rectangular blocks (merged cell
 * groups — blocks are the positive shape, streets are the negative space
 * between them). Street unit edges are the grid lines between blocks, minus
 * the lines between adjacent outer-band cells (the enclosure band is never
 * crossed by streets). A complete rectangle partition plus the band rule
 * guarantees every street forms a cycle: an interior lattice vertex cannot
 * have street degree 1, and border vertices only see band-internal (excluded)
 * edges — so there are no dead ends.
 *
 * Determinism: a single seeded PRNG drives every decision in a fixed
 * cell-scan order, so the same seed always rebuilds the same world.
 */

import {
  ARTERIAL_WIDTH_MAX,
  ARTERIAL_WIDTH_MIN,
  CELL_SIZE,
  FOREST_EDGE_MAX_DISTANCE_CELLS,
  GRID_CELLS,
  OUTER_BAND_CELLS,
  PERTURB_MAX,
  STREET_WIDTH_MAX,
  STREET_WIDTH_MIN,
  VILLAGE_STREET_WIDTH_MAX,
  VILLAGE_STREET_WIDTH_MIN,
  WORLD_SIZE,
} from './constants';
import { insetPolygonClipWithInsets } from './geometry';
import {
  BlockType,
  EdgeKind,
  type LayoutBlock,
  type LayoutGraph,
  type NodeVertex,
  NodeKind,
  type StreetUnitEdge,
  type Vertex,
  blockCenter,
  layoutGraphFromGeneration,
} from './layoutGraph';
import { type Vec2, add, dot, lengthSquared, mul, normalize, sub } from './math';
import { Rng } from './rng';
import { subdivideBlocks } from './subdivision';
import { WorldGrid } from './worldGrid';

/** Block id used for cells that belong to no block: the scenery band. */
export const SCENERY_BAND_CELL = 0xffffffff;

/** Lattice vertices per axis: `GRID_CELLS + 1` nodes span the cell grid. */
export const NODES_PER_AXIS = GRID_CELLS + 1;

/**
 * Type selection weights (port of the original `_assign_interior_type`).
 *
 * Interior cells: PLAZA, FOREST (edge transition only), URBAN_VILLAGE, then
 * the remaining built-up remainder split OLD_CITY / APARTMENT. The
 * per-roll probabilities are the per-CELL area targets divided by each type's
 * expected district area, because one roll claims a whole district rectangle.
 */
const P_PLAZA_END = 0.1531;
const P_FOREST_END = 0.2102;
const P_VILLAGE_END = 0.332;
const P_OLD_AREA = 0.8;

/** The tier-0 arterial cross: one vertical and one horizontal main road. */
export interface ArterialCross {
  /** Lattice column of the vertical arterial (7 or 8). */
  col: number;
  /** Lattice row of the horizontal arterial (7 or 8). */
  row: number;
  widthV: number;
  widthH: number;
}

/** Draws the arterial cross in a fixed order, pinning the RNG stream. */
export function arterialCross(rng: Rng): ArterialCross {
  const col = rng.rangeInt(7, 8);
  const row = rng.rangeInt(7, 8);
  const widthV = rng.range(ARTERIAL_WIDTH_MIN, ARTERIAL_WIDTH_MAX);
  const widthH = rng.range(ARTERIAL_WIDTH_MIN, ARTERIAL_WIDTH_MAX);
  return { col, row, widthV, widthH };
}

/**
 * Generates every lattice node, perturbed by up to PERTURB_MAX on each axis.
 *
 * Index = `row * NODES_PER_AXIS + col`. Map-border nodes are not perturbed:
 * they must stay exactly on the world edge so the enclosure band closes
 * flush against it.
 */
export function perturbedNodes(rng: Rng, cross: ArterialCross): Vec2[] {
  const axis = NODES_PER_AXIS;
  const nodes: Vec2[] = [];
  for (let row = 0; row < axis; row++) {
    for (let col = 0; col < axis; col++) {
      const baseX = col * CELL_SIZE;
      const baseZ = row * CELL_SIZE;
      let perturbX = 0;
      let perturbZ = 0;
      const onBorder = row === 0 || col === 0 || row === axis - 1 || col === axis - 1;
      // The first interior lattice line on each axis is the ring road's
      // centerline; the arterial cross owns its two lines whole.
      const onRingLine = row === 1 || col === 1 || row === axis - 2 || col === axis - 2;
      const onArterial = col === cross.col || row === cross.row;
      if (!onBorder && !onRingLine && !onArterial) {
        perturbX = rng.range(-PERTURB_MAX, PERTURB_MAX);
        perturbZ = rng.range(-PERTURB_MAX, PERTURB_MAX);
      } else {
        // Consume the same two draws so the RNG stream stays aligned with the
        // Rust build regardless of border handling.
        rng.f32();
        rng.f32();
      }
      // Reserved plaza roll: the plaza anchors come from PLAZA blocks, so the
      // draw is consumed only to keep the stream aligned with the Rust build.
      if (row > 0 && row < axis - 1 && col > 0 && col < axis - 1) {
        rng.f32();
      }
      nodes.push({ x: baseX + perturbX, y: baseZ + perturbZ });
    }
  }
  return nodes;
}

/**
 * Partitions the interior grid into a complete, non-overlapping rectangle
 * tiling.
 *
 * The interior is split into four quadrants by the arterial cross; each
 * quadrant is processed (order NW, NE, SW, SE) with the same deterministic
 * steps:
 * 0. reserve ONE factory and ONE apartment district for the whole map, each
 *    centred in its own drawn quadrant;
 * 1. take the first unassigned cell;
 * 2. offer it to a same-kind district to the left or above;
 * 3. otherwise roll a district type and grow its rectangle inside the
 *    quadrant;
 * 4. undersized fits degrade to a 1x1 OLD_CITY.
 */
function partitionBlocks(
  rng: Rng,
  nodes: readonly Vec2[],
  cross: ArterialCross,
): { blocks: LayoutBlock[]; grid: WorldGrid } {
  const width = GRID_CELLS;
  const height = GRID_CELLS;
  const grid = WorldGrid.filled(width, height, SCENERY_BAND_CELL);
  const owner: (number | null)[] = new Array(width * height).fill(null);
  // Lattice rect (cell rows/cols; r1/c1 exclusive) per block id.
  const rects: [number, number, number, number][] = [];
  const blocks: LayoutBlock[] = [];

  const innerStart = OUTER_BAND_CELLS;
  const innerEndRow = height - OUTER_BAND_CELLS;
  const innerEndCol = width - OUTER_BAND_CELLS;

  // Reserved districts: one factory and one apartment for the whole map,
  // each centred in its own drawn quadrant.
  const [factoryReqW, factoryReqH] = districtSize(rng, BlockType.Factory);
  const [apartmentReqW, apartmentReqH] = districtSize(rng, BlockType.Apartment);
  const factoryQuadrant = rng.below(4);
  const apartmentQuadrant = (factoryQuadrant + 1 + rng.below(3)) % 4;

  const rowBands: [number, number][] = [
    [innerStart, cross.row],
    [cross.row, innerEndRow],
  ];
  const colBands: [number, number][] = [
    [innerStart, cross.col],
    [cross.col, innerEndCol],
  ];

  for (let rowBand = 0; rowBand < rowBands.length; rowBand++) {
    const [rowStart, rowEnd] = rowBands[rowBand];
    for (let colBand = 0; colBand < colBands.length; colBand++) {
      const [colStart, colEnd] = colBands[colBand];
      // NW=0, NE=1, SW=2, SE=3 — the iteration order of the fill scan.
      const quadrant = rowBand * 2 + colBand;
      if (quadrant === factoryQuadrant) {
        placeReservedDistrict(
          owner,
          width,
          rects,
          blocks,
          rng,
          BlockType.Factory,
          factoryReqW,
          factoryReqH,
          4,
          rowStart,
          rowEnd,
          colStart,
          colEnd,
        );
      }
      if (quadrant === apartmentQuadrant) {
        placeReservedDistrict(
          owner,
          width,
          rects,
          blocks,
          rng,
          BlockType.Apartment,
          apartmentReqW,
          apartmentReqH,
          2,
          rowStart,
          rowEnd,
          colStart,
          colEnd,
        );
      }
      for (let row = rowStart; row < rowEnd; row++) {
        for (let col = colStart; col < colEnd; col++) {
          if (owner[row * width + col] !== null) continue;

          // Same-kind extension: before rolling a new district, offer the free
          // cell to a same-kind neighbour.
          if (
            tryExtendDistrict(owner, width, rects, blocks, row, col, rowStart, colStart, rng)
          ) {
            continue;
          }

          const distanceToBorder = Math.min(
            row,
            col,
            height - 1 - row,
            width - 1 - col,
          );

          // Area-aware type pick: the bigger the footprint a type would
          // claim, the lower its probability at a fixed area quota.
          let kind = pickDistrictKind(rng, distanceToBorder);

          const [reqW, reqH] = districtSize(rng, kind);
          let [w, h] = largestFreeRect(
            owner,
            width,
            row,
            col,
            rowEnd,
            colEnd,
            reqW,
            reqH,
          );
          if (w === 0) continue;

          // A block smaller than its type's minimum footprint degrades to
          // OLD_CITY (the dense low-rise filler).
          const undersized =
            (kind === BlockType.Apartment && (w < 2 || h < 2)) ||
            (kind === BlockType.Factory && (w < 4 || h < 4)) ||
            (kind === BlockType.UrbanVillage && w * h < 2);
          if (undersized) {
            kind = BlockType.OldCity;
            w = 1;
            h = 1;
          }

          const blockId = blocks.length;
          // One draw either way, so the stream keeps one street-width draw per
          // district regardless of kind.
          const streetWidth =
            kind === BlockType.UrbanVillage
              ? rng.range(VILLAGE_STREET_WIDTH_MIN, VILLAGE_STREET_WIDTH_MAX)
              : rng.range(STREET_WIDTH_MIN, STREET_WIDTH_MAX);

          const cells: [number, number][] = [];
          for (let r = row; r < row + h; r++) {
            for (let c = col; c < col + w; c++) {
              owner[r * width + c] = blockId;
              cells.push([r, c]);
            }
          }
          rects.push([row, col, row + h, col + w]);
          blocks.push({
            id: blockId,
            kind,
            cells,
            streetWidth,
            isOuter: false,
            polygon: [],
            perimeter: [],
            edgeInsets: [],
            children: [],
          });
        }
      }
    }
  }

  // Phase 2: with the scan done every block is final, so the inset polygons
  // are built here from the lattice rects — one inset per unit perimeter edge.
  blocks.forEach((block, index) => {
    const [r0, c0, r1, c1] = rects[index];
    const perimeter = blockPerimeter(r0, c0, r1 - r0, c1 - c0, nodes);
    const n = perimeter.length;
    const insets = perimeter.map((_, i) => {
      const [, ra, ca] = perimeter[i];
      const [, rb, cb] = perimeter[(i + 1) % n];
      return edgeInset(ra, ca, rb, cb, r0, c0, blocks, index, owner, width, cross);
    });
    const vertices = perimeter.map(([p]) => p);
    const polygon = insetPolygonClipWithInsets(vertices, insets);
    if (!polygon) {
      throw new Error(`block ${index} polygon collapsed (width ${block.streetWidth})`);
    }
    block.polygon = polygon;
    block.perimeter = vertices;
    block.edgeInsets = insets;
  });

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      grid.getCell(row, col).blockId = owner[row * width + col] ?? SCENERY_BAND_CELL;
    }
  }
  return { blocks, grid };
}

/**
 * Rolls a district type for one cell.
 *
 * The per-roll probabilities are the per-CELL area targets divided by each
 * type's expected district area, because one roll claims a whole district
 * rectangle rather than a single cell. FOREST is an edge transition zone, so
 * it degrades to OLD_CITY away from the border.
 */
function pickDistrictKind(rng: Rng, distanceToBorder: number): BlockType {
  const roll = rng.f32();
  let kind: BlockType;
  if (roll < P_PLAZA_END) {
    kind = BlockType.Plaza;
  } else if (roll < P_FOREST_END) {
    kind = BlockType.Forest;
  } else if (roll < P_VILLAGE_END) {
    kind = BlockType.UrbanVillage;
  } else {
    const builtRoll = rng.f32();
    kind = builtRoll < P_OLD_AREA ? BlockType.OldCity : BlockType.Apartment;
  }
  if (kind === BlockType.Forest && distanceToBorder > FOREST_EDGE_MAX_DISTANCE_CELLS) {
    kind = BlockType.OldCity;
  }
  return kind;
}

/**
 * Probability that an extendable same-kind district absorbs the free cell
 * next to it. Below 1.0 so districts keep some seams between them.
 */
const DISTRICT_EXTEND_PROB = 0.65;

/** Seam width of two same-kind old-city districts: a narrow lane. */
const OLD_CITY_SEAM_WIDTH = 4.0;

/** Seam width of two same-kind forest districts: a footpath. */
const FOREST_PATH_WIDTH = 3.0;

/** Kinds whose districts may grow by absorbing adjacent free cells. */
function extendable(kind: BlockType): boolean {
  return (
    kind === BlockType.UrbanVillage || kind === BlockType.Forest || kind === BlockType.OldCity
  );
}

/**
 * Places one reserved district centred in the given quadrant, claimed from
 * the still-empty `owner` grid before the fill scan.
 */
function placeReservedDistrict(
  owner: (number | null)[],
  width: number,
  rects: [number, number, number, number][],
  blocks: LayoutBlock[],
  rng: Rng,
  kind: BlockType,
  reqW: number,
  reqH: number,
  minSide: number,
  rowStart: number,
  rowEnd: number,
  colStart: number,
  colEnd: number,
): void {
  const quadrantH = rowEnd - rowStart;
  const quadrantW = colEnd - colStart;
  const row = rowStart + Math.floor((quadrantH - reqH) / 2);
  const col = colStart + Math.floor((quadrantW - reqW) / 2);
  const [w, h] = largestFreeRect(owner, width, row, col, rowEnd, colEnd, reqW, reqH);
  if (w < minSide || h < minSide) return;

  const blockId = blocks.length;
  const streetWidth = rng.range(STREET_WIDTH_MIN, STREET_WIDTH_MAX);
  const cells: [number, number][] = [];
  for (let r = row; r < row + h; r++) {
    for (let c = col; c < col + w; c++) {
      owner[r * width + c] = blockId;
      cells.push([r, c]);
    }
  }
  rects.push([row, col, row + h, col + w]);
  blocks.push({
    id: blockId,
    kind,
    cells,
    streetWidth,
    isOuter: false,
    polygon: [],
    perimeter: [],
    edgeInsets: [],
    children: [],
  });
}

/**
 * Tries to absorb the free cell `(row, col)` into a same-kind district to
 * its left or above. Only rectangle-preserving extensions are taken.
 */
function tryExtendDistrict(
  owner: (number | null)[],
  width: number,
  rects: [number, number, number, number][],
  blocks: LayoutBlock[],
  row: number,
  col: number,
  rowStart: number,
  colStart: number,
  rng: Rng,
): boolean {
  // Candidate A: the block to the left, extended east.
  const leftId =
    col > colStart ? owner[row * width + col - 1] : null;
  const left =
    leftId !== null &&
    extendable(blocks[leftId].kind) &&
    (() => {
      const [r0, , r1, c1] = rects[leftId];
      if (!(row >= r0 && row < r1 && col === c1)) return false;
      for (let r = r0; r < r1; r++) if (owner[r * width + col] !== null) return false;
      return true;
    })()
      ? leftId
      : null;

  // Candidate B: the block above, extended south.
  const upId = row > rowStart ? owner[(row - 1) * width + col] : null;
  const up =
    upId !== null &&
    extendable(blocks[upId].kind) &&
    (() => {
      const [, c0, r1, c1] = rects[upId];
      if (!(col >= c0 && col < c1 && row === r1)) return false;
      for (let c = c0; c < c1; c++) if (owner[row * width + c] !== null) return false;
      return true;
    })()
      ? upId
      : null;

  // A cell can have both a left and an up district — pick one with a coin flip.
  let chosen: number;
  if (left !== null && up !== null) {
    chosen = rng.bool(0.5) ? left : up;
  } else if (left !== null) {
    chosen = left;
  } else if (up !== null) {
    chosen = up;
  } else {
    return false;
  }
  if (!rng.bool(DISTRICT_EXTEND_PROB)) return false;

  const [r0, c0, r1, c1] = rects[chosen];
  // The strip the validated candidate claims: east (rows r0..r1 at col) or
  // south (cols c0..c1 at row).
  const east = row >= r0 && row < r1 && col === c1;
  const strip: [number, number][] = [];
  if (east) {
    for (let r = r0; r < r1; r++) strip.push([r, col]);
  } else {
    for (let c = c0; c < c1; c++) strip.push([row, c]);
  }
  for (const [r, c] of strip) {
    owner[r * width + c] = chosen;
    blocks[chosen].cells.push([r, c]);
  }
  rects[chosen] = [r0, c0, Math.max(r1, row + 1), Math.max(c1, col + 1)];
  return true;
}

/**
 * Largest rectangle (cols <= `reqW`, rows <= `reqH`) that fits at
 * `(row, col)` inside the quadrant scan range and is entirely unassigned.
 */
function largestFreeRect(
  owner: readonly (number | null)[],
  width: number,
  row: number,
  col: number,
  endRow: number,
  endCol: number,
  reqW: number,
  reqH: number,
): [number, number] {
  let bestW = 0;
  let bestH = 0;
  let bestArea = 0;
  const maxH = Math.min(reqH, endRow - row);
  const maxW = Math.min(reqW, endCol - col);
  for (let h = maxH; h >= 1; h--) {
    for (let w = maxW; w >= 1; w--) {
      if (w * h <= bestArea) break;
      let fits = true;
      for (let r = row; r < row + h && fits; r++) {
        for (let c = col; c < col + w; c++) {
          if (owner[r * width + c] !== null) {
            fits = false;
            break;
          }
        }
      }
      if (fits) {
        bestW = w;
        bestH = h;
        bestArea = w * h;
      }
    }
  }
  return [bestW, bestH];
}

/**
 * Seam width between two blocks facing each other across a lattice line: the
 * average of the two street widths, except same-kind village/old-city/forest
 * districts, whose seam is downgraded to a narrow lane.
 */
function seamWidth(a: LayoutBlock, b: LayoutBlock): number {
  if (a.kind === b.kind) {
    if (a.kind === BlockType.UrbanVillage) return Math.min(a.streetWidth, b.streetWidth);
    if (a.kind === BlockType.OldCity) return OLD_CITY_SEAM_WIDTH;
    if (a.kind === BlockType.Forest) return FOREST_PATH_WIDTH;
  }
  return (a.streetWidth + b.streetWidth) * 0.5;
}

/**
 * Half-width inset for one unit perimeter edge of block `index`.
 *
 * - an edge on the arterial lines retreats by the arterial half width;
 * - an edge facing a same-kind district retreats by half the narrow seam;
 * - every other edge retreats by the block's own half street width.
 */
function edgeInset(
  ra: number,
  ca: number,
  rb: number,
  cb: number,
  r0: number,
  c0: number,
  blocks: readonly LayoutBlock[],
  index: number,
  owner: readonly (number | null)[],
  width: number,
  cross: ArterialCross,
): number {
  if (ca === cb && ca === cross.col) return cross.widthV * 0.5;
  if (ra === rb && ra === cross.row) return cross.widthH * 0.5;

  const half = blocks[index].streetWidth * 0.5;
  // The neighbour cell across this unit edge: a horizontal edge lies on the
  // block's top (r == r0) or bottom (r == r1) lattice line, a vertical edge
  // on its left (c == c0) or right (c == c1) line. A vertical edge is walked
  // upwards on the left side and downwards on the right, so the cell it
  // borders is the one at the smaller row.
  let nr: number;
  let nc: number;
  if (ra === rb) {
    if (ra === r0) {
      nr = ra - 1;
      nc = Math.min(ca, cb);
    } else {
      nr = ra;
      nc = Math.min(ca, cb);
    }
  } else if (ca === c0) {
    nr = Math.min(ra, rb);
    nc = ca - 1;
  } else {
    nr = Math.min(ra, rb);
    nc = ca;
  }
  const id = owner[nr * width + nc];
  if (id !== null && id !== undefined && id !== index) {
    return seamWidth(blocks[id], blocks[index]) * 0.5;
  }
  return half;
}

/** District footprint per type. Draws `(cols, rows)` in that fixed order. */
function districtSize(rng: Rng, kind: BlockType): [number, number] {
  switch (kind) {
    case BlockType.Apartment: {
      const side = rng.bool(0.5) ? 2 : 3;
      return [side, side];
    }
    case BlockType.Factory: {
      const side = rng.bool(0.5) ? 4 : 5;
      return [side, side];
    }
    case BlockType.OldCity:
      return [rng.rangeInt(1, 2), rng.rangeInt(1, 2)];
    case BlockType.UrbanVillage:
      return [rng.rangeInt(1, 2), rng.rangeInt(2, 3)];
    case BlockType.Forest:
      return [rng.rangeInt(2, 3), rng.rangeInt(2, 3)];
    case BlockType.Plaza:
      return [1, 1];
  }
}

/** Node position by lattice coordinates. */
function nodeAt(nodes: readonly Vec2[], row: number, col: number): Vec2 {
  return nodes[row * NODES_PER_AXIS + col];
}

/**
 * Builds a block's polygon by walking its full perimeter of lattice nodes.
 *
 * Taking only the 4 corner nodes would make a merged block's straight edges
 * ignore the perturbed nodes in between. Order: top, right, bottom, left.
 * Each vertex carries its lattice coordinates so the caller can tell which
 * perimeter edges lie on the arterial lines.
 */
function blockPerimeter(
  row: number,
  col: number,
  rows: number,
  cols: number,
  nodes: readonly Vec2[],
): [Vec2, number, number][] {
  const poly: [Vec2, number, number][] = [];
  const lastRow = row + rows;
  const lastCol = col + cols;
  // Top: (row, col..=last_col)
  for (let c = col; c <= lastCol; c++) poly.push([nodeAt(nodes, row, c), row, c]);
  // Right: (row+1..=last_row, last_col)
  for (let r = row + 1; r <= lastRow; r++) poly.push([nodeAt(nodes, r, lastCol), r, lastCol]);
  // Bottom: (last_row, last_col-1..col)
  for (let c = lastCol - 1; c >= col; c--) poly.push([nodeAt(nodes, lastRow, c), lastRow, c]);
  // Left: (last_row-1..=row+1, col)
  for (let r = lastRow - 1; r >= row + 1; r--) poly.push([nodeAt(nodes, r, col), r, col]);
  return poly;
}

/**
 * Street unit edges: grid lines between cells of different blocks, excluding
 * lines between two outer-band cells.
 */
export function streetUnitEdges(
  grid: WorldGrid,
  blocks: readonly LayoutBlock[],
  cross: ArterialCross,
): StreetUnitEdge[] {
  const width = grid.width;
  const height = grid.height;
  const edges: StreetUnitEdge[] = [];
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const neighbours: [number, number][] = [
        [row, col + 1],
        [row + 1, col],
      ];
      for (const [nr, nc] of neighbours) {
        if (nr >= height || nc >= width) continue;
        const a = grid.getCell(row, col).blockId;
        const b = grid.getCell(nr, nc).blockId;
        // Two scenery cells: no street behind the ring road.
        if (a === SCENERY_BAND_CELL && b === SCENERY_BAND_CELL) continue;
        const aScenery = a === SCENERY_BAND_CELL;
        const bScenery = b === SCENERY_BAND_CELL;
        let edgeWidth: number;
        if (!aScenery && !bScenery) {
          if (a === b) continue; // merged block interior
          edgeWidth = seamWidth(blocks[a], blocks[b]);
        } else if (aScenery && !bScenery) {
          edgeWidth = blocks[b].streetWidth;
        } else {
          edgeWidth = blocks[a].streetWidth;
        }
        const vertices: [Vertex, Vertex] =
          nr === row
            ? // Side-by-side cells: vertical line at col = max.
              [
                [row, Math.max(col, nc)],
                [row + 1, Math.max(col, nc)],
              ]
            : // Stacked cells: horizontal line at row = max.
              [
                [Math.max(row, nr), col],
                [Math.max(row, nr), col + 1],
              ];
        // A seam on the arterial lines IS the arterial.
        const onArterialV = vertices[0][1] === vertices[1][1] && vertices[0][1] === cross.col;
        const onArterialH = vertices[0][0] === vertices[1][0] && vertices[0][0] === cross.row;
        const kind = onArterialV || onArterialH ? EdgeKind.Arterial : EdgeKind.Street;
        if (onArterialV) edgeWidth = cross.widthV;
        else if (onArterialH) edgeWidth = cross.widthH;
        edges.push({ vertices, width: edgeWidth, kind });
      }
    }
  }
  return edges;
}

/** Street degree per lattice vertex, from the unit edges. */
export function vertexDegrees(unitEdges: readonly StreetUnitEdge[]): Uint8Array[] {
  const axis = GRID_CELLS + 1;
  const degrees: Uint8Array[] = [];
  for (let i = 0; i < axis; i++) degrees.push(new Uint8Array(axis));
  for (const edge of unitEdges) {
    const [[r0, c0], [r1, c1]] = edge.vertices;
    degrees[r0][c0] += 1;
    degrees[r1][c1] += 1;
  }
  return degrees;
}

/**
 * Lattice vertices hosting graph nodes: junctions (degree >= 3), corners
 * (degree 2 with perpendicular edges) and straight degree-2 vertices
 * (pass anchors). Every unit-edge endpoint must host a node.
 */
function nodeVertices(unitEdges: readonly StreetUnitEdge[]): NodeVertex[] {
  const degrees = vertexDegrees(unitEdges);
  const nodes: NodeVertex[] = [];
  for (let row = 0; row < degrees.length; row++) {
    for (let col = 0; col < degrees[row].length; col++) {
      const degree = degrees[row][col];
      if (degree >= 3) {
        nodes.push({ row, col, kind: NodeKind.Junction });
      } else if (degree === 2) {
        const vertical = unitEdges.some((e) => {
          const [[er0, ec0], [er1, ec1]] = e.vertices;
          return er0 === er1 && (ec0 === col || ec1 === col) && (er0 === row || er1 === row);
        });
        const horizontal = unitEdges.some((e) => {
          const [[er0, ec0], [er1, ec1]] = e.vertices;
          return ec0 === ec1 && (er0 === row || er1 === row) && (ec0 === col || ec1 === col);
        });
        nodes.push({ row, col, kind: vertical && horizontal ? NodeKind.Corner : NodeKind.Pass });
      }
    }
  }
  return nodes;
}

/**
 * Fills the derived `isRoad`/`isJunction` flags on the grid.
 *
 * - `isRoad`: the cell flanks at least one street unit edge.
 * - `isJunction`: a corner vertex of the cell hosts a graph node.
 */
function markGridFlags(
  grid: WorldGrid,
  unitEdges: readonly StreetUnitEdge[],
  nodeVertices: readonly NodeVertex[],
): void {
  for (const edge of unitEdges) {
    const [[r0, c0], [r1, c1]] = edge.vertices;
    if (c0 === c1 && r0 !== r1) {
      const col = c0;
      if (col > 0) grid.getCell(r0, col - 1).isRoad = true;
      if (col < grid.width) grid.getCell(r0, col).isRoad = true;
    }
    if (r0 === r1 && c0 !== c1) {
      const row = r0;
      if (row > 0) grid.getCell(row - 1, c0).isRoad = true;
      if (row < grid.height) grid.getCell(row, c0).isRoad = true;
    }
  }
  for (const node of nodeVertices) {
    for (const r of [Math.max(node.row - 1, 0), node.row]) {
      for (const c of [Math.max(node.col - 1, 0), node.col]) {
        if (r < grid.height && c < grid.width) grid.getCell(r, c).isJunction = true;
      }
    }
  }
}

/**
 * Associates every street segment with the block on each side.
 *
 * The first unit edge of a run fixes the assignment: run "left" is the plane
 * whose normal is `(-dy, dx)` of the `from -> to` direction. Flanks in the
 * scenery band yield null.
 */
function associateEdgesWithBlocks(
  graph: LayoutGraph,
  unitEdges: readonly StreetUnitEdge[],
  grid: WorldGrid,
  nodePositions: readonly Vec2[],
): void {
  const axis = NODES_PER_AXIS;
  for (let index = 0; index < graph.edges.length; index++) {
    const edge = graph.edges[index];
    const a = graph.nodes[edge.from].pos;
    const b = graph.nodes[edge.to].pos;
    const raw = sub(b, a);
    if (lengthSquared(raw) < 1e-6) continue;
    const dir = normalize(raw);
    const leftNormal = { x: -dir.y, y: dir.x };
    const len = Math.hypot(raw.x, raw.y);
    for (const unit of unitEdges) {
      // Unit geometry must follow the perturbed lattice: the run's line does.
      const [[ur0, uc0], [ur1, uc1]] = unit.vertices;
      const p0 = nodePositions[ur0 * axis + uc0];
      const p1 = nodePositions[ur1 * axis + uc1];
      const point = mul(add(p0, p1), 0.5);
      const along = dot(sub(point, a), dir);
      const perp = dot(sub(point, a), leftNormal);
      if (Math.abs(perp) > 1e-3 || along < -1e-3 || along > len + 1e-3) continue;
      const flanks = flankingBlocks(unit, grid);
      if (!flanks) continue;
      // Assign flanks by geometry, not by unit orientation.
      for (const flank of flanks) {
        if (flank === null) continue;
        const center = blockCenter(graph.blocks[flank], CELL_SIZE);
        const isLeft = dot(sub(center, a), leftNormal) > 0;
        if (isLeft) {
          if (edge.leftBlock === null) edge.leftBlock = flank;
        } else if (edge.rightBlock === null) {
          edge.rightBlock = flank;
        }
      }
    }
  }
}

/**
 * Blocks on both sides of a unit street edge, as (north_or_west,
 * south_or_east): the first flank is the cell on the -Z/-X side of the unit
 * line, the second the +Z/+X side.
 */
function flankingBlocks(
  unit: StreetUnitEdge,
  grid: WorldGrid,
): [number | null, number | null] | null {
  const [[r0, c0], [r1, c1]] = unit.vertices;
  const blockAt = (r: number | null, c: number | null): number | null => {
    if (r === null || c === null) return null;
    if (r >= grid.height || c >= grid.width) return null;
    const id = grid.getCell(r, c).blockId;
    return id === SCENERY_BAND_CELL ? null : id;
  };
  let first: number | null;
  let second: number | null;
  if (r0 === r1) {
    void c1;
    first = blockAt(r0 - 1 >= 0 ? r0 - 1 : null, c0);
    second = blockAt(r0, c0);
  } else {
    first = blockAt(r0, c0 - 1 >= 0 ? c0 - 1 : null);
    second = blockAt(r0, c0);
  }
  return first !== null || second !== null ? [first, second] : null;
}

/**
 * Generates the complete world layout for `seed`.
 *
 * Runs in well under a second (pure CPU over a 16x16 grid, no mesh data).
 */
export function generateWorld(
  seed: number,
  options?: { lanes?: boolean },
): { grid: WorldGrid; graph: LayoutGraph } {
  const rng = new Rng(seed);
  // The arterial cross is the first tier-0 decision, drawn before anything
  // else so the rest of the stream stays deterministic behind it.
  const cross = arterialCross(rng);
  // Perturbed lattice nodes are the single vertex source for every block
  // polygon.
  const nodes = perturbedNodes(rng, cross);
  const { blocks, grid } = partitionBlocks(rng, nodes, cross);
  const unitEdges = streetUnitEdges(grid, blocks, cross);
  const nodeVerts = nodeVertices(unitEdges);
  markGridFlags(grid, unitEdges, nodeVerts);
  const graph = layoutGraphFromGeneration(
    blocks,
    unitEdges,
    nodeVerts,
    nodes,
    NODES_PER_AXIS,
    WORLD_SIZE,
    CELL_SIZE,
    (STREET_WIDTH_MIN + STREET_WIDTH_MAX) * 0.5,
  );
  associateEdgesWithBlocks(graph, unitEdges, grid, nodes);
  // ADR-0008 tier-1 pass: lanes and sub-blocks inside built blocks. Runs on
  // its own RNG so every tier-0 decision above stays bit-exact, and AFTER
  // edge association so lane mouths can find their street edges.
  // `lanes: false` skips it, which is how the tests prove the pass only
  // ADDS to the tier-0 skeleton.
  if (options?.lanes !== false) subdivideBlocks(graph, seed);
  grid.nodePositions = nodes;
  return { grid, graph };
}

/** Salt mixed into the seed for the spawn draw, so it is independent of the
 * generation stream. */
const SPAWN_SALT = 0xc1055;

/**
 * Picks one tier-0 junction of the graph with a seed-derived RNG, so the same
 * save seed always spawns on the same crossroads.
 *
 * Returns the eye position (world XZ) and the body yaw facing down one of the
 * junction's streets.
 */
export function spawnPoint(graph: LayoutGraph, seed: number): { pos: Vec2; yaw: number } {
  // The Rust build mixes the seed with a 64-bit multiply and a rotate; the
  // same mix keeps the spawn independent of the generation stream.
  const mixed = (BigInt(seed >>> 0) * 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  const rotated = ((mixed << 23n) | (mixed >> 41n)) & 0xffffffffffffffffn;
  const rng = new Rng(Number((rotated ^ BigInt(SPAWN_SALT)) & 0xffffffffn));
  // Only junctions that still have at least two real streets: a ring cut can
  // leave a corner node behind with no edge at all, and spawning inside the
  // solid band there would drop the walker into a wall.
  const degree = new Map<number, number>();
  for (const edge of graph.edges) {
    if (edge.kind === EdgeKind.Lane) continue;
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  const junctions: number[] = [];
  graph.nodes.forEach((node, index) => {
    if (node.kind === 'Junction' && (degree.get(index) ?? 0) >= 2) {
      junctions.push(index);
    }
  });
  if (junctions.length === 0) {
    return { pos: { x: WORLD_SIZE * 0.5, y: WORLD_SIZE * 0.5 }, yaw: 0 };
  }
  const index = junctions[rng.below(junctions.length)];
  const pos = graph.nodes[index].pos;
  // Face along the junction's first tier-0 street so the first view is down a
  // road, not into a block face.
  let yaw = 0;
  for (const edge of graph.edges) {
    if (edge.kind === EdgeKind.Lane) continue;
    let other: number | null = null;
    if (edge.from === index) other = edge.to;
    else if (edge.to === index) other = edge.from;
    if (other === null) continue;
    const d = sub(graph.nodes[other].pos, pos);
    if (lengthSquared(d) < 1e-6) continue;
    const n = normalize(d);
    yaw = Math.atan2(-n.x, -n.y);
    break;
  }
  return { pos: { x: pos.x, y: pos.y }, yaw };
}
