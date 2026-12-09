/**
 * Block-first world generation (ADR-0002/0004, Web-side street layout).
 *
 * Algorithm: a district kind field is seeded from a dozen weighted sites
 * (old city / village / apartment / factory / plaza / forest); every cell
 * takes the kind of its nearest site, so kinds form contiguous districts.
 * Each arterial quadrant is then recursively cut in two across its longer
 * side until the rectangle fits the district's target span (old city and
 * village 50-100 m, apartments 100-150 m, factories 150-250 m). Every cut runs
 * the whole current rectangle, so streets are two-way by construction and
 * deep cuts make T junctions instead of one more full-length straight road.
 * Blocks are the positive shape, streets are the negative space between them.
 * Street unit edges are the grid lines between blocks, minus the lines between
 * adjacent outer-band cells (the enclosure band is never crossed by streets).
 * A complete rectangle partition plus the band rule guarantees every street
 * forms a cycle: an interior lattice vertex cannot have street degree 1, and
 * border vertices only see band-internal (excluded) edges — so no dead ends.
 *
 * Determinism: a single seeded PRNG drives the arterial cross, the lattice
 * perturbation, the district field and the split recursion in a fixed order,
 * so the same seed always rebuilds the same world.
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
 * 1. Seed the district kind field: weighted sites, each cell takes the kind
 *    of its nearest site (one factory and one apartment site are guaranteed
 *    and kept clear of the map edge and of each other).
 * 2. Recursively cut each quadrant of the arterial cross in two across its
 *    longer side, until the rectangle fits the local kind's target span.
 *    Every cut runs the whole current rectangle, so it becomes a two-way
 *    street and deeper cuts make T junctions.
 * 3. Leaves smaller than a kind's minimum footprint degrade to old city.
 * 4. Build one inset polygon per block from its lattice rectangle.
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

  // District field: a handful of seeded sites, each with a kind; every cell
  // takes the kind of its nearest site, so kinds form contiguous districts
  // (and the recursion below can pick a target block size per district).
  const sites = districtSites(rng, innerStart, innerEndRow, innerEndCol);
  const kindAt = (row: number, col: number) => kindAtCell(sites, row, col);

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
      growQuadrant(rng, kindAt, owner, width, rects, blocks, rowStart, rowEnd, colStart, colEnd);
    }
  }

  // Phase 2: with the recursion done every block is final, so the inset
  // polygons are built here from the lattice rects — one inset per unit
  // perimeter edge.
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

/** Seed site of the district kind field. */
interface DistrictSite {
  row: number;
  col: number;
  kind: BlockType;
}

/** Kind shares of the district seed sites (area targets, not per-cell odds). */
const SITE_KIND_WEIGHTS: [BlockType, number][] = [
  [BlockType.OldCity, 0.52],
  [BlockType.UrbanVillage, 0.24],
  [BlockType.Apartment, 0.09],
  [BlockType.Factory, 0.07],
  [BlockType.Plaza, 0.05],
  [BlockType.Forest, 0.03],
];

/** Seed sites the kind field grows from. */
const DISTRICT_SITES = 12;

/** One weighted kind roll for a seed site. */
function pickSiteKind(rng: Rng): BlockType {
  let roll = rng.f32();
  for (const [kind, weight] of SITE_KIND_WEIGHTS) {
    if (roll < weight) return kind;
    roll -= weight;
  }
  return BlockType.OldCity;
}

/**
 * Places the seed sites of the kind field. One factory and one apartment are
 * guaranteed (they are the map's landmarks); the rest are weighted rolls.
 * Forest sites snap to the border band, matching the original edge transition.
 */
function districtSites(
  rng: Rng,
  innerStart: number,
  innerEndRow: number,
  innerEndCol: number,
): DistrictSite[] {
  const row = () => rng.rangeInt(innerStart, innerEndRow - 1);
  const col = () => rng.rangeInt(innerStart, innerEndCol - 1);
  const sites: DistrictSite[] = [];
  const farEnough = (site: DistrictSite, gap: number, other: DistrictSite): boolean =>
    Math.max(Math.abs(site.row - other.row), Math.abs(site.col - other.col)) >= gap;
  // Factory and apartment are the map's landmarks: keep them away from the
  // map edge and from each other so their Voronoi cells stay large enough for
  // the minimum footprint (3x3 / 2x2) instead of degrading to old city.
  const pushLandmark = (kind: BlockType, gapFactory: number, gapApartment: number) => {
    let best = { row: row(), col: col(), kind };
    for (let attempt = 0; attempt < 24; attempt++) {
      const candidate = { row: row(), col: col(), kind };
      const edge = Math.min(
        candidate.row - innerStart,
        candidate.col - innerStart,
        innerEndRow - 1 - candidate.row,
        innerEndCol - 1 - candidate.col,
      );
      const clear =
        edge >= 3 &&
        (sites[0] === undefined || farEnough(candidate, gapFactory, sites[0])) &&
        (sites[1] === undefined || farEnough(candidate, gapApartment, sites[1]));
      if (clear) {
        best = candidate;
        break;
      }
    }
    sites.push(best);
  };
  pushLandmark(BlockType.Factory, 0, 0);
  pushLandmark(BlockType.Apartment, 4, 0);
  for (let i = sites.length; i < DISTRICT_SITES; i++) {
    const kind = pickSiteKind(rng);
    let siteRow = row();
    let siteCol = col();
    if (kind === BlockType.Forest) {
      const band = FOREST_EDGE_MAX_DISTANCE_CELLS;
      const side = rng.below(4);
      if (side === 0) siteRow = rng.rangeInt(innerStart, innerStart + band - 1);
      else if (side === 1) siteRow = rng.rangeInt(innerEndRow - band, innerEndRow - 1);
      else if (side === 2) siteCol = rng.rangeInt(innerStart, innerStart + band - 1);
      else siteCol = rng.rangeInt(innerEndCol - band, innerEndCol - 1);
    }
    // Keep the landmarks' Voronoi cells from being squeezed by a later site.
    for (let attempt = 0; attempt < 24; attempt++) {
      const candidate = { row: siteRow, col: siteCol, kind };
      if (
        farEnough(candidate, 3, sites[0]) &&
        farEnough(candidate, 2, sites[1])
      ) {
        break;
      }
      siteRow = row();
      siteCol = col();
    }
    sites.push({ row: siteRow, col: siteCol, kind });
  }
  return sites;
}

/** Kind of the site nearest to a cell (ties keep the earlier site). */
function kindAtCell(sites: readonly DistrictSite[], row: number, col: number): BlockType {
  let best = sites[0];
  let bestDistance = Infinity;
  for (const site of sites) {
    const dr = site.row - row;
    const dc = site.col - col;
    const d = dr * dr + dc * dc;
    if (d < bestDistance) {
      bestDistance = d;
      best = site;
    }
  }
  return best.kind;
}

/**
 * Recursively cuts one arterial quadrant into blocks: the recursion IS the
 * street generator. A rectangle longer than its district's target span is cut
 * across the longer axis at a 30-70% position; each cut runs the full width of
 * the current rectangle, so streets are two-way by construction and deeper
 * cuts make T junctions instead of another full-length straight road.
 */
function growQuadrant(
  rng: Rng,
  kindAt: (row: number, col: number) => BlockType,
  owner: (number | null)[],
  width: number,
  rects: [number, number, number, number][],
  blocks: LayoutBlock[],
  rowStart: number,
  rowEnd: number,
  colStart: number,
  colEnd: number,
): void {
  const stack: [number, number, number, number][] = [[rowStart, colStart, rowEnd, colEnd]];
  while (stack.length > 0) {
    const [r0, c0, r1, c1] = stack.pop()!;
    const rows = r1 - r0;
    const cols = c1 - c0;
    const kind = leafKind(kindAt(r0 + (rows >> 1), c0 + (cols >> 1)), r0, c0, r1, c1);
    const target = blockSpanTarget(kind, rng);
    if (rows <= target && cols <= target) {
      emitBlock(rng, owner, width, rects, blocks, kind, r0, c0, r1, c1);
      continue;
    }
    const splitCols = cols > rows || (cols === rows && rng.bool(0.5));
    if (splitCols) {
      const cut = c0 + splitOffset(rng, cols);
      stack.push([r0, c0, r1, cut], [r0, cut, r1, c1]);
    } else {
      const cut = r0 + splitOffset(rng, rows);
      stack.push([r0, c0, cut, c1], [cut, c0, r1, c1]);
    }
  }
}

/** A cut strictly inside `span` cells, biased to the 30-70% band. */
function splitOffset(rng: Rng, span: number): number {
  const raw = Math.round(span * rng.range(0.3, 0.7));
  return Math.min(span - 1, Math.max(1, raw));
}

/** Target maximum side (cells) of a kind: the block pitch streets aim for. */
function blockSpanTarget(kind: BlockType, rng: Rng): number {
  switch (kind) {
    case BlockType.OldCity:
    case BlockType.UrbanVillage:
      // 50-100 m: one or two lattice cells.
      return rng.bool(0.5) ? 1 : 2;
    case BlockType.Apartment:
      return rng.rangeInt(2, 3);
    case BlockType.Factory:
      return rng.rangeInt(3, 5);
    case BlockType.Plaza:
      return rng.bool(0.5) ? 1 : 2;
    case BlockType.Forest:
      return rng.rangeInt(2, 3);
    default:
      return 2;
  }
}

/**
 * Final kind of a leaf. Types with a minimum footprint degrade to old city
 * when the recursion landed on a smaller rectangle, and forests only survive
 * in the border transition band.
 */
function leafKind(kind: BlockType, r0: number, c0: number, r1: number, c1: number): BlockType {
  const rows = r1 - r0;
  const cols = c1 - c0;
  const distanceToBorder = Math.min(
    r0,
    c0,
    GRID_CELLS - 1 - (r1 - 1),
    GRID_CELLS - 1 - (c1 - 1),
  );
  if (kind === BlockType.Forest && distanceToBorder > FOREST_EDGE_MAX_DISTANCE_CELLS) {
    return BlockType.OldCity;
  }
  if (kind === BlockType.Factory && (rows < 3 || cols < 3)) return BlockType.OldCity;
  if (kind === BlockType.Apartment && (rows < 2 || cols < 2)) return BlockType.OldCity;
  return kind;
}

/** Creates one leaf block and claims its cells in the ownership grid. */
function emitBlock(
  rng: Rng,
  owner: (number | null)[],
  width: number,
  rects: [number, number, number, number][],
  blocks: LayoutBlock[],
  kind: BlockType,
  r0: number,
  c0: number,
  r1: number,
  c1: number,
): void {
  const streetWidth =
    kind === BlockType.UrbanVillage
      ? rng.range(VILLAGE_STREET_WIDTH_MIN, VILLAGE_STREET_WIDTH_MAX)
      : rng.range(STREET_WIDTH_MIN, STREET_WIDTH_MAX);
  const id = blocks.length;
  const cells: [number, number][] = [];
  for (let r = r0; r < r1; r++) {
    for (let c = c0; c < c1; c++) {
      owner[r * width + c] = id;
      cells.push([r, c]);
    }
  }
  rects.push([r0, c0, r1, c1]);
  blocks.push({
    id,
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
 * Absolute block span cap, in cells: the factory's largest footprint. The
 * per-kind target above is tighter; this is the outer bound the tests pin.
 */
export const MAX_BLOCK_SPAN_CELLS = 5;

/** Seam width of two same-kind forest districts: a footpath. */
const FOREST_PATH_WIDTH = 3.0;

/**
 * Seam width between two blocks facing each other across a lattice line: the
 * average of the two street widths, except same-kind village and forest
 * districts, whose seam is downgraded to a narrow lane.
 */
function seamWidth(a: LayoutBlock, b: LayoutBlock): number {
  if (a.kind === b.kind) {
    if (a.kind === BlockType.UrbanVillage) return Math.min(a.streetWidth, b.streetWidth);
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
