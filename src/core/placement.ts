/**
 * Building and tree placement along block edges (port of the Rust
 * `src/world/placement.rs`).
 *
 * The world model is block-first: blocks are positive shapes, streets are the
 * negative space between them. A building therefore sits *inside* a block
 * polygon, its facade set back from the curb of the street that fronts it.
 * The curb of a block edge lies `edgeInsets[i]` inside the block perimeter
 * (the street centerline), so the facade sits
 * `edgeInsets[i] + setback` inside the perimeter.
 *
 * Placement is deterministic: every block draws from its own RNG stream
 * derived from the world seed, so adding a placement stage never reshuffles
 * the generation stage's draws.
 */

import { convexHull, distPointToSegment, pointInPolygon } from './geometry';
import { facadeDims, facadeStyleOf } from './facade';
import {
  BlockType,
  EdgeKind,
  type LayoutBlock,
  type LayoutGraph,
  type SubBlock,
  type Vec2Like,
} from './layoutGraph';
import { type Vec2, dot, mul, normalize, sub } from './math';
import { mixSeed, Rng } from './rng';
import { TREE_SIZES } from './treeShape';

/** Per-style building dimensions (meters). */
export interface BuildingParams {
  /** Extent along the street: `[min, max]`. */
  length: [number, number];
  /** Extent away from the street: `[min, max]`. */
  depth: [number, number];
  /** Height: `[min, max]`. */
  height: [number, number];
  /** Gap between neighbours along the edge. */
  spacing: number;
  /** Distance from the curb to the facade. */
  setback: number;
  /** Street-tree probability in the setback strip. */
  streetTreeProbability: number;
}

/** The placement table of the Rust build. */
export function buildingParams(kind: BlockType): BuildingParams | null {
  switch (kind) {
    case BlockType.OldCity:
      return {
        length: [4, 6],
        depth: [4, 6],
        height: [3, 6],
        spacing: 0.1,
        setback: 1,
        streetTreeProbability: 0.2,
      };
    case BlockType.Apartment:
      return {
        length: [25, 40],
        depth: [12, 14],
        height: [18, 18],
        spacing: 0,
        setback: 5,
        streetTreeProbability: 0.6,
      };
    case BlockType.Factory:
      return {
        length: [50, 50],
        depth: [50, 50],
        height: [24, 24],
        spacing: 0,
        setback: 10,
        streetTreeProbability: 0.8,
      };
    case BlockType.UrbanVillage:
      return {
        length: [4, 7],
        depth: [5, 8],
        height: [8.5, 10],
        spacing: 0,
        setback: 0.25,
        streetTreeProbability: 0,
      };
    case BlockType.Plaza:
    case BlockType.Forest:
      return null;
  }
}

/** Muted dusk palette of the Rust build's box placeholders. */
export const STYLE_PALETTE: Record<BlockType, [number, number, number]> = {
  [BlockType.OldCity]: [0.8, 0.6, 0.3],
  [BlockType.Apartment]: [0.5, 0.5, 0.6],
  [BlockType.Factory]: [0.4, 0.25, 0.25],
  [BlockType.UrbanVillage]: [0.78, 0.68, 0.54],
  [BlockType.Plaza]: [0.7, 0.7, 0.65],
  [BlockType.Forest]: [0.3, 0.38, 0.24],
};

/** One placed building volume. */
export interface PlacedBuilding {
  kind: BlockType;
  /** Id of the block the building belongs to. */
  blockId: number;
  /** Center of the footprint, in world XZ. */
  x: number;
  z: number;
  /** Extent along the street. */
  width: number;
  /** Extent away from the street. */
  depth: number;
  height: number;
  /** Street direction of the facade, as an angle in the XZ plane. */
  yaw: number;
}

/** The curb a street tree stands on. */
export interface TreeFrontage {
  /** The block that owns the curb. */
  blockId: number;
  /** The block's perimeter edge index. */
  edge: number;
  /** The tree's distance from the edge's midpoint, along the edge (m). */
  along: number;
}

/** One placed tree. */
export interface PlacedTree {
  x: number;
  z: number;
  /** The tree's height, meters. */
  height: number;
  /** The crown's radius, meters: the tree's footprint. */
  radius: number;
  /** Which species the tree is drawn as (an index into `TREE_PROFILES`). */
  species: number;
  /** Which shape variant of that species (an index into the bakes). */
  variant: number;
  /** Forest trees are bigger and denser than street trees. */
  forest: boolean;
  /**
   * The curb the tree stands on; street trees only.
   *
   * The cross-street layer must not throw a gantry over a tree crown, and a
   * crown is 2.2 m wide around a trunk it cannot see from the plan -- so the
   * layer needs to know which curb the tree belongs to, not just where it
   * stands. Forest trees have none: they are not on a street.
   */
  frontage?: TreeFrontage;
}

/** Axis-aligned footprint, used for the overlap rejection. */
export interface Footprint {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * The axis-aligned bounds of an oriented footprint.
 *
 * Every perimeter edge is axis-aligned, so a rotated building is still
 * axis-aligned: its half extents swap when the street runs along Z.
 */
export function buildingFootprint(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
): Footprint {
  const along = Math.abs(Math.cos(yaw)) > 0.5 ? width : depth;
  const across = Math.abs(Math.cos(yaw)) > 0.5 ? depth : width;
  const hx = along * 0.5;
  const hz = across * 0.5;
  return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
}

function overlaps(a: Footprint, b: Footprint): boolean {
  const eps = 0.05;
  return (
    a.minX < b.maxX - eps &&
    b.minX < a.maxX - eps &&
    a.minZ < b.maxZ - eps &&
    b.minZ < a.maxZ - eps
  );
}

/** The four corners of an oriented footprint. */
export function footprintCorners(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
): Vec2Like[] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  return [
    { x: x - hw * c + hd * s, y: z - hw * s - hd * c },
    { x: x + hw * c + hd * s, y: z + hw * s - hd * c },
    { x: x + hw * c - hd * s, y: z + hw * s + hd * c },
    { x: x - hw * c - hd * s, y: z - hw * s + hd * c },
  ];
}

/**
 * Safety gap between a facade and the curb line (m).
 *
 * The block polygon is an approximation of the curb (its corners are mitred),
 * so buildings keep a small gap to stay strictly inside the block.
 */
const FACADE_SAFETY = 0.35;

/**
 * Extra clearance kept outside a street corridor (m).
 *
 * The invariant the city is measured by is "no corner inside the corridor",
 * so the placement keeps a hair to spare against rounding.
 */
const CORRIDOR_SLACK = 0.02;

/** Whether an oriented footprint's corners all lie inside a polygon. */
function footprintInsidePolygon(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
  polygon: readonly Vec2Like[],
): boolean {
  return footprintCorners(x, z, width, depth, yaw).every((p) => pointInPolygon(p, polygon));
}

/** One street segment and the half width of its corridor. */
export interface StreetSegment {
  a: Vec2Like;
  b: Vec2Like;
  half: number;
}

/**
 * Every street segment meeting at a lattice node.
 *
 * The segments are the block perimeters: each perimeter edge is one street
 * unit edge, and its inset is the half width of the corridor it carries.
 */
export function incidentSegments(graph: LayoutGraph): Map<string, StreetSegment[]> {
  const map = new Map<string, StreetSegment[]>();
  const key = (p: Vec2Like): string => `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
  for (const block of graph.blocks) {
    const n = block.perimeter.length;
    for (let i = 0; i < n; i++) {
      const a = block.perimeter[i];
      const b = block.perimeter[(i + 1) % n];
      const half = block.edgeInsets[i] ?? block.streetWidth * 0.5;
      for (const p of [a, b]) {
        const k = key(p);
        const list = map.get(k);
        if (list) list.push({ a, b, half });
        else map.set(k, [{ a, b, half }]);
      }
    }
  }
  return map;
}

/**
 * The street segments meeting at a lattice node.
 *
 * A junction is the meeting of several streets; a building at the end of a
 * frontage has to keep clear of all of them, not just the one that crosses
 * the frontage.
 */
function segmentsAt(
  incidents: Map<string, StreetSegment[]>,
  vertex: Vec2Like,
): StreetSegment[] {
  return incidents.get(`${vertex.x.toFixed(3)},${vertex.y.toFixed(3)}`) ?? [];
}

/** The widest corridor half width of the streets meeting at a node. */
function widestHalfAt(
  incidents: Map<string, StreetSegment[]>,
  vertex: Vec2Like,
): number {
  let widest = 0;
  for (const seg of segmentsAt(incidents, vertex)) {
    widest = Math.max(widest, seg.half);
  }
  return widest;
}

/**
 * Whether a footprint stays clear of a corridor.
 *
 * The rule the whole city is measured by: no building corner may stand
 * inside the street corridor, so every corner keeps at least the corridor's
 * half width from the centerline.
 */
function clearsCorridor(
  corners: readonly Vec2Like[],
  seg: StreetSegment,
  slack: number,
): boolean {
  for (const p of corners) {
    const d = distPointToSegment(p, seg.a, seg.b);
    if (d < seg.half + slack) return false;
  }
  return true;
}

/**
 * Places the factory halls of one block.
 *
 * A factory hall is a full-cell volume (50 x 50 m), so it cannot line a
 * street edge the way the smaller styles do — it would leave no clearance at
 * the corners. Instead the halls tile the block interior, which reads as a
 * factory campus behind the street.
 */
function placeFactoryHalls(block: LayoutBlock, params: BuildingParams): PlacedBuilding[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of block.polygon) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.y);
    maxZ = Math.max(maxZ, p.y);
  }
  if (!Number.isFinite(minX)) return [];

  const pad = params.setback;
  const x0 = minX + pad;
  const x1 = maxX - pad;
  const z0 = minZ + pad;
  const z1 = maxZ - pad;
  const spanX = x1 - x0;
  const spanZ = z1 - z0;
  if (spanX < 8 || spanZ < 8) return [];

  const cols = Math.max(1, Math.floor(spanX / params.length[0]));
  const rows = Math.max(1, Math.floor(spanZ / params.depth[0]));
  const cellX = spanX / cols;
  const cellZ = spanZ / rows;

  const halls: PlacedBuilding[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const width = Math.min(params.length[1], cellX - 4);
      const depth = Math.min(params.depth[1], cellZ - 4);
      if (width < 8 || depth < 8) continue;
      halls.push({
        kind: block.kind,
        blockId: block.id,
        x: x0 + cellX * (c + 0.5),
        z: z0 + cellZ * (r + 0.5),
        width,
        depth,
        height: params.height[0],
        yaw: 0,
      });
    }
  }
  return halls;
}

/**
 * Places the buildings of one block along its street frontages.
 *
 * The anchor is the block perimeter: its edges are the street centrelines, so
 * a facade placed `inset + setback` inside an edge keeps the exact clearance
 * from the corridor it faces. Corner overlap is resolved by rejecting a
 * candidate whose footprint intersects one already placed on an adjacent
 * edge, so the first edge to claim a corner keeps it.
 *
 * A candidate that reaches into the corridor of a crossing street is pushed
 * along the frontage instead of being kept: the mitred corners of the block
 * polygon leave the curb line off the exact offset, so the clearance has to
 * be measured rather than assumed.
 */
function placeBlockBuildings(
  block: LayoutBlock,
  rng: Rng,
  incidents: Map<string, StreetSegment[]>,
): PlacedBuilding[] {
  const params = buildingParams(block.kind);
  if (!params) return [];
  const n = block.perimeter.length;
  if (n < 2) return [];

  if (block.kind === BlockType.Factory) return placeFactoryHalls(block, params);

  const placed: PlacedBuilding[] = [];
  const footprints: Footprint[] = [];
  const hull = convexHull(block.polygon);

  for (let i = 0; i < n; i++) {
    const a = block.perimeter[i];
    const b = block.perimeter[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 1) continue;

    const ux = dx / edgeLen;
    const uz = dz / edgeLen;
    // The perimeter runs counter-clockwise, so the left normal points into the
    // block.
    const nx = -uz;
    const nz = ux;
    const inset = block.edgeInsets[i] ?? block.streetWidth * 0.5;
    const facade = inset + params.setback + FACADE_SAFETY;

    const startSegments = segmentsAt(incidents, a);
    const endSegments = segmentsAt(incidents, b);

    // Keep clear of the corners: the cross street claims the space up to its
    // own curb, and a street's width changes along its run, so the margin
    // follows the widest street meeting at either end of this edge.
    const cornerHalf = Math.max(
      widestHalfAt(incidents, a),
      widestHalfAt(incidents, b),
    );
    const margin = Math.min(
      Math.max(inset + 2, cornerHalf + 0.5),
      Math.max(0, (edgeLen - params.length[0]) * 0.5),
    );

    let t = margin;
    while (t < edgeLen - margin) {
      let length = rng.range(params.length[0], params.length[1]);
      if (t + length > edgeLen - margin) length = edgeLen - margin - t;
      if (length < params.length[0]) break;

      const depth = rng.range(params.depth[0], params.depth[1]);
      const height = rng.range(params.height[0], params.height[1]);
      const yaw = Math.atan2(uz, ux);

      let x = 0;
      let z = 0;
      let corners: Vec2Like[] = [];
      // The junction at either end of the frontage: the building may not
      // reach into the corridor of the street crossing there. A candidate that
      // does is pushed along the frontage (or shortened) until it clears.
      let pushed = false;
      let cleared = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        const along = t + length * 0.5;
        // The block polygon mitres its corners, so the curb line wobbles a
        // little around the ideal offset. Nudge the building deeper until its
        // footprint is fully inside the block.
        let across = facade + depth * 0.5;
        let inside = false;
        for (let nudge = 0; nudge < 10; nudge++) {
          x = a.x + ux * along + nx * across;
          z = a.y + uz * along + nz * across;
          if (footprintInsidePolygon(x, z, length, depth, yaw, hull)) {
            inside = true;
            break;
          }
          across += 0.15;
        }
        // Pushing the building along the frontage can slide it past a mitred
        // block corner, so containment is re-checked for every candidate.
        if (!inside) {
          t += 0.25;
          pushed = true;
          break;
        }
        corners = footprintCorners(x, z, length, depth, yaw);

        // The junction at either end of the frontage: the building may not
        // reach into the corridor of any street meeting there.
        if (startSegments.some((seg) => !clearsCorridor(corners, seg, CORRIDOR_SLACK))) {
          t += 0.25;
          pushed = true;
          break;
        }
        if (endSegments.some((seg) => !clearsCorridor(corners, seg, CORRIDOR_SLACK))) {
          length -= 0.25;
          if (length < params.length[0]) break;
          continue;
        }
        cleared = true;
        break;
      }
      if (pushed) continue;
      if (!cleared) break;

      const footprint = buildingFootprint(x, z, length, depth, yaw);
      if (!footprints.some((f) => overlaps(f, footprint))) {
        footprints.push(footprint);
        placed.push({
          kind: block.kind,
          blockId: block.id,
          x,
          z,
          width: length,
          depth,
          height,
          yaw,
        });
      }
      t += length + params.spacing;
    }
  }
  return placed;
}

/** How many shape variants each species has. */
export const TREE_VARIANTS = 4;

/**
 * Which species a tree is drawn as.
 *
 * The street is mostly street trees, with a few aspens (poplars) and
 * broadleaves mixed in so a street does not read as one species repeated;
 * the forest blocks take all three.
 *
 * The species decides the tree's SIZE as well as its shape, so the choice
 * has to happen where the tree is placed, not where it is drawn.
 */
export function treeSpecies(x: number, z: number, forest: boolean, index: number): number {
  const hash =
    (Math.imul(Math.round(x * 73856093) ^ Math.round(z * 19349663) ^ index, 0x9e3779b9) >>> 0);
  const pick = hash % 100;
  if (forest) return pick % 3;
  if (pick < 15) return 0;
  if (pick < 35) return 2;
  return 1;
}

/** The shape variant of the species a tree is drawn as. */
export function treeVariant(x: number, z: number, index: number): number {
  const hash =
    (Math.imul(Math.round(z * 83492791) ^ Math.round(x * 29838417) ^ index, 0x85ebca6b) >>> 0);
  return hash % TREE_VARIANTS;
}

/** Places the street trees of one block in the strip between curb and facade. */
function placeBlockStreetTrees(
  block: LayoutBlock,
  rng: Rng,
  firstIndex: number,
): PlacedTree[] {
  const params = buildingParams(block.kind);
  if (!params || params.streetTreeProbability <= 0) return [];
  const n = block.perimeter.length;
  const trees: PlacedTree[] = [];

  for (let i = 0; i < n; i++) {
    const a = block.perimeter[i];
    const b = block.perimeter[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 1) continue;

    const ux = dx / edgeLen;
    const uz = dz / edgeLen;
    const nx = -uz;
    const nz = ux;
    const inset = block.edgeInsets[i] ?? block.streetWidth * 0.5;
    // Just behind the curb, on the block side, so the tree never stands in
    // the roadway.
    const across = inset + 0.5;

    const step = 7;
    for (let t = step * 0.5; t < edgeLen; t += step) {
      if (!rng.bool(params.streetTreeProbability)) continue;
      const x = a.x + ux * t + nx * across;
      const z = a.y + uz * t + nz * across;
      const index = firstIndex + trees.length;
      const species = treeSpecies(x, z, false, index);
      const size = TREE_SIZES[species];
      // Street trees read as saplings below one storey of the facades they
      // stand against. Real street trees clear two to four storeys, and the
      // tall poplars cut the sky over the street when looked up at (the view
      // band tops out at 60 degrees). One in five draws a grand old tree.
      // The crown's width follows the species' own proportions, so the
      // instance keeps the shape of the baked skeleton instead of being
      // stretched out of shape.
      const grand = rng.bool(0.2);
      const base = rng.range(size.street[0], size.street[1]);
      const height = grand ? base * 1.2 : base;
      trees.push({
        x,
        z,
        height,
        radius: ((height * size.crown) / 2) * rng.range(0.92, 1.08),
        species,
        variant: treeVariant(x, z, index),
        forest: false,
        frontage: { blockId: block.id, edge: i, along: t - edgeLen * 0.5 },
      });
    }
  }
  return trees;
}

/** Distance between a forest block's trees (ADR-0001: dense 8 m spacing). */
const FOREST_TREE_SPACING = 8;

/** Scatters the forest of a forest block on a jittered 8 m lattice. */
function placeForestTrees(
  block: LayoutBlock,
  rng: Rng,
  firstIndex: number,
): PlacedTree[] {
  const trees: PlacedTree[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of block.polygon) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.y);
    maxZ = Math.max(maxZ, p.y);
  }
  if (!Number.isFinite(minX)) return trees;

  for (let z = minZ + FOREST_TREE_SPACING * 0.5; z < maxZ; z += FOREST_TREE_SPACING) {
    for (let x = minX + FOREST_TREE_SPACING * 0.5; x < maxX; x += FOREST_TREE_SPACING) {
      const jx = x + rng.range(-2, 2);
      const jz = z + rng.range(-2, 2);
      if (!pointInPolygon({ x: jx, y: jz }, block.polygon)) continue;
      // Forest trunks reach into the canopy layer: at 8 m spacing the crowns
      // of the taller species meet their neighbours, so the forest reads as
      // one overhead canopy.
      const index = firstIndex + trees.length;
      const species = treeSpecies(jx, jz, true, index);
      const size = TREE_SIZES[species];
      const height = rng.range(size.forest[0], size.forest[1]);
      trees.push({
        x: jx,
        z: jz,
        height,
        radius: ((height * size.crown) / 2) * rng.range(0.92, 1.08),
        species,
        variant: treeVariant(jx, jz, index),
        forest: true,
      });
    }
  }
  return trees;
}

/** Smallest facade length/depth tried before giving up on a frontage (m). */
const MIN_FACADE = 3.0;

/**
 * The slack a lot row keeps from the lot's own side edges (m).
 *
 * A lot needs this hair of slack: the containment test cannot tell "flush"
 * from "crossing", so a row that ended exactly on the lot's edge would
 * reject itself. At walking scale it is invisible and far below the 0.25 m
 * drainage setback the walls already keep.
 */
const ROW_CLEARANCE = 0.08;

/**
 * The shallowest house a plot row may place (m).
 *
 * A row that cannot hold one of these is not a row: the lot's depth is
 * better left as a courtyard than filled with a sliver of a wall.
 */
const MIN_ROW_DEPTH = 2.0;

/**
 * The shallowest band a FACING pair may close the gap with (m).
 *
 * Two rows that meet in the middle of a lot divide it into halves, and half
 * of a lot rarely comes out at a whole table depth: a 14 m lot splits into
 * two 7 m halves, a 4-6 m house leaves 1-3 m over. A row that stopped there
 * left a bare strip down the middle of every lane, so the last band of a
 * facing row is allowed to be a shallow shed instead.
 */
const MIN_SHED_DEPTH = 1.2;

/** How many back-to-back rows one plot may hold (ADR-0008's 房排). */
const MAX_PLOT_BANDS = 8;

/** One open side of a plot. */
interface OpenFace {
  a: Vec2;
  b: Vec2;
  /** The face lies on the parent block's outline, so it looks at a street. */
  onStreet: boolean;
}

/**
 * The open sides of a plot, as segments in plot order.
 *
 * An "open side" is either a lane frontage or a stretch of the plot's
 * boundary that lies on the block outline (that is where the plot meets a
 * tier-0 street). Sides shared with a NEIGHBOUR plot are not open: they take
 * the party wall of whatever faces them.
 */
function openFaces(block: LayoutBlock, child: SubBlock): OpenFace[] {
  const n = child.polygon.length;
  const m = block.polygon.length;
  if (n < 3 || m < 3) return [];
  const out: OpenFace[] = [];
  for (let i = 0; i < n; i++) {
    const a = child.polygon[i];
    const b = child.polygon[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_FACADE) continue;
    const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    // Lane side?
    const isLane = child.frontages.some(
      (f) => distPointToSegment(mid, f.a, f.b) < 0.05,
    );
    // Street side? (lies on the parent block's outline)
    let onStreet = false;
    for (let j = 0; j < m && !onStreet; j++) {
      if (distPointToSegment(mid, block.polygon[j], block.polygon[(j + 1) % m]) < 0.05) {
        onStreet = true;
      }
    }
    if (isLane || onStreet) out.push({ a, b, onStreet });
  }
  // A plot cut by the lane-less fallback grid has neither a lane frontage nor
  // a reachable street side, yet it must still be built up. Fall back to its
  // own longest edge as the building line: the row then faces the
  // neighbouring plot across the strip, which is exactly the row-and-gap
  // rhythm the fallback grid was cut for.
  if (out.length === 0) {
    let bestIndex = 0;
    let bestLength = 0;
    for (let i = 0; i < n; i++) {
      const p = child.polygon[i];
      const q = child.polygon[(i + 1) % n];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len > bestLength) {
        bestLength = len;
        bestIndex = i;
      }
    }
    if (bestLength >= MIN_FACADE) {
      out.push({
        a: child.polygon[bestIndex],
        b: child.polygon[(bestIndex + 1) % n],
        onStreet: false,
      });
    }
  }
  return out;
}

/**
 * The count and the length of one house in a tiled row.
 *
 * The count is the nearest whole number of houses that averages `target`
 * metres of frontage, and the returned length is the exact tile width so the
 * last house closes the lot. `bay` snaps the count to whole facade bays when
 * the tile is still wide enough, keeping every window the same physical size.
 */
function tiledRow(
  frontage: number,
  target: number,
  bay: number | null,
  spacing: number,
): [number, number] {
  const pitch = Math.max(target + spacing, 0.5);
  const raw = Math.max(1, Math.round((frontage + spacing) / pitch));
  if (bay && bay > 0) {
    // Whole BAYS per house: the facade shader derives `u` from the building's
    // own size, so a 6.07 m frontage on a 2 m bay cuts the last window in
    // half. Taking the largest whole-bay length that still fits the lot keeps
    // every window physically identical, and the tiny leftover is absorbed by
    // the row's own clearance.
    const baysTotal = Math.max(1, Math.floor(frontage / bay));
    const baysPerHouse = Math.max(1, Math.round(baysTotal / raw));
    const count = Math.max(1, Math.floor(baysTotal / baysPerHouse));
    return [count, baysPerHouse * bay];
  }
  const length = Math.max(0.5, (frontage - spacing * (raw - 1)) / raw);
  return [raw, length];
}

/** The extent of a polygon along `dir` (m): how deep the lot is that way. */
function extentAlong(polygon: readonly Vec2Like[], dir: Vec2): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of polygon) {
    const d = dir.x * p.x + dir.y * p.y;
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  return Math.max(0, hi - lo);
}

/** One street corridor: a centerline segment and the half width that must stay clear. */
interface Corridor {
  a: Vec2;
  b: Vec2;
  half: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Every corridor a building must stay clear of: the tier-0 streets (the block
 * perimeters carry the street centrelines) and the tier-1 lanes.
 *
 * The tier-0 half width is the block's own inset on that side, which is the
 * shared corridor's half width: two blocks facing each other share the
 * centerline and each insets by half the seam.
 */
function corridorsOf(graph: LayoutGraph): Corridor[] {
  const out: Corridor[] = [];
  for (const block of graph.blocks) {
    const n = block.perimeter.length;
    for (let i = 0; i < n; i++) {
      const a = block.perimeter[i];
      const b = block.perimeter[(i + 1) % n];
      const half = block.edgeInsets[i] ?? block.streetWidth * 0.5;
      out.push({
        a,
        b,
        half,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
      });
    }
  }
  for (const edge of graph.edges) {
    if (edge.kind !== EdgeKind.Lane) continue;
    const a = graph.nodes[edge.from].pos;
    const b = graph.nodes[edge.to].pos;
    out.push({
      a,
      b,
      half: edge.width * 0.5,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
    });
  }
  return out;
}

/**
 * Whether a footprint keeps clear of every corridor.
 *
 * EVERY corridor is checked, lanes included: a lane is negative space a
 * building must not occupy either. A plot row still clears its own lane
 * because it stands `setback` behind the lane edge.
 */
function clearsCorridors(
  corners: readonly Vec2[],
  corridors: readonly Corridor[],
  slack: number,
): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  for (const corridor of corridors) {
    if (
      maxX < corridor.minX - corridor.half ||
      minX > corridor.maxX + corridor.half ||
      maxY < corridor.minY - corridor.half ||
      minY > corridor.maxY + corridor.half
    ) {
      continue;
    }
    for (const corner of corners) {
      if (distPointToSegment(corner, corridor.a, corridor.b) < corridor.half + slack) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Places the buildings of one subdivided block, plot by plot (ADR-0008).
 *
 * Each plot is one lot; its OPEN faces (a lane edge, or a stretch of the
 * block outline that faces a street) each get a row of houses, and a lot
 * open on two opposite sides splits its depth between them. That is the same
 * "one row per open face" rule the whole-block pass uses, applied to the
 * smaller polygon — so a lane and a street both end up lined, and the lot's
 * middle is filled by the two rows meeting.
 */
function placePlotBuildings(
  block: LayoutBlock,
  rng: Rng,
  corridors: readonly Corridor[],
): PlacedBuilding[] {
  const params = buildingParams(block.kind);
  if (!params) return [];
  const style = facadeStyleOf(block.kind);
  const bay = style ? facadeDims(style).bay : null;
  const placed: PlacedBuilding[] = [];
  const footprints: Footprint[] = [];

  for (const child of block.children) {
    const faces = openFaces(block, child);
    if (faces.length === 0) continue;
    const plotCenter = {
      x: child.polygon.reduce((s, p) => s + p.x, 0) / child.polygon.length,
      y: child.polygon.reduce((s, p) => s + p.y, 0) / child.polygon.length,
    };

    // Each open face's row: the direction it runs in, the inward normal and
    // the depth the lot offers along that normal.
    const rows = faces.map((face) => {
      const faceLen = Math.hypot(face.b.x - face.a.x, face.b.y - face.a.y);
      const dir = normalize(sub(face.b, face.a));
      const mid = { x: (face.a.x + face.b.x) * 0.5, y: (face.a.y + face.b.y) * 0.5 };
      let inward = { x: -dir.y, y: dir.x };
      if (dot(inward, sub(plotCenter, mid)) < 0) inward = mul(inward, -1);
      return { face, faceLen, dir, mid, inward, lotDepth: extentAlong(child.polygon, inward) };
    });

    // How deep each row may grow into the lot.
    //
    // Two rows that face each other (a lane frontage and the street on the
    // other side, or the two lanes of a lane-to-lane plot) SHARE the lot's
    // depth. The Rust build lets both of them grow into it and lets the walls
    // interpenetrate; here the walls must not overlap, so the loser used to
    // be dropped WHOLE and every lane ended up with a bare strip down its
    // middle. Splitting the depth instead makes the two rows MEET on the
    // lot's centre line: wall to wall, no gap, no overlap.
    const front = params.setback + ROW_CLEARANCE;
    const reach = new Array<number>(rows.length).fill(-1);
    const facing = new Array<boolean>(rows.length).fill(false);
    for (let i = 0; i < rows.length; i++) {
      if (reach[i] >= 0) continue;
      // The row that faces this one, if any.
      let partner = -1;
      for (let j = i + 1; j < rows.length; j++) {
        if (reach[j] >= 0) continue;
        if (dot(rows[j].inward, rows[i].inward) < -0.5) {
          partner = j;
          break;
        }
      }
      const lotDepth = rows[i].lotDepth;
      if (partner < 0) {
        // The only row along this axis: it may use the whole depth.
        reach[i] = lotDepth - 0.02;
        continue;
      }
      const shared = Math.min(lotDepth, rows[partner].lotDepth);
      if (shared >= 2 * (front + MIN_ROW_DEPTH)) {
        // Both rows fit: each takes half, and they meet in the middle.
        reach[i] = shared * 0.5;
        reach[partner] = shared * 0.5;
        facing[i] = true;
        facing[partner] = true;
      } else {
        // Too shallow for two rows: the first one takes the whole lot and
        // the other one gets nothing (Rust's rule 4 fallback).
        reach[i] = lotDepth - 0.02;
        reach[partner] = -1;
      }
    }

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const { faceLen, dir, mid, inward } = row;
      if (faceLen < MIN_FACADE) continue;
      if (dir.x === 0 && dir.y === 0) continue;
      if (reach[index] < 0) continue;

      // The band loop's budget: the row's far edge lands at
      // `ROW_CLEARANCE + budget` metres from its face.
      const budget = Math.max(0, reach[index] - ROW_CLEARANCE) - 0.05;

      // The row's frontage: the face minus the clearance at both ends.
      const span = faceLen - 2 * ROW_CLEARANCE;
      if (span < MIN_FACADE) continue;
      const target = (params.length[0] + params.length[1]) * 0.5;
      const [count, length] = tiledRow(span, target, bay, params.spacing);
      if (count === 0 || length < MIN_FACADE) continue;

      const depth = rng.range(params.depth[0], params.depth[1]);
      const height = rng.range(params.height[0], params.height[1]);
      const yaw = Math.atan2(dir.y, dir.x);

      // Bands: a lot is filled by back-to-back rows from its frontage inward,
      // so a 7-8 m village lot takes one and a ~20 m old-city lot two or
      // three. The last band closes against the lot's back edge instead of
      // leaving a bare strip. A row that faces another one may close the
      // gap in the middle with a shallow shed: half a lot rarely comes out
      // at a whole table depth, and the leftover was a bare strip down the
      // middle of every lane.
      const floor = facing[index] ? MIN_SHED_DEPTH : MIN_ROW_DEPTH;
      let offset = params.setback;
      for (let band = 0; band < MAX_PLOT_BANDS; band++) {
        const remaining = budget - offset;
        if (remaining < floor) break;
        const bandDepth = Math.max(floor, Math.min(depth, remaining));
        for (let i = 0; i < count; i++) {
          const t = (i + 0.5) / count;
          const along = (t - 0.5) * span;
          // A plot is a tilted quad: its width shrinks with depth, so a row
          // cut to one length for the whole frontage overhangs the lot at its
          // narrow end and gets rejected column by column, leaving the plot
          // empty. Each house takes the longest bay-aligned length that still
          // fits at its own position, and the depth adapts the same way: try
          // the band depth, then progressively shallower houses, so a lot gets
          // built up to its back edge instead of staying empty.
          let placedHere = false;
          const depthFloor = Math.min(MIN_ROW_DEPTH, bandDepth);
          for (const lengthFactor of [1, 0.75, 0.5, 0.25]) {
            const houseLength = Math.max(bay ?? 0.5, length * lengthFactor);
            for (const depthFactor of [1, 0.75, 0.5, 0.25]) {
              const houseDepth = Math.max(depthFloor, bandDepth * depthFactor);
              const across = ROW_CLEARANCE + offset + houseDepth * 0.5;
              const x = mid.x + dir.x * along + inward.x * across;
              const z = mid.y + dir.y * along + inward.y * across;
              if (!footprintInsidePolygon(x, z, houseLength, houseDepth, yaw, child.polygon)) {
                continue;
              }
              // The corridor rule: a building may not stand in a street or a
              // lane. A row that runs past a lane's mouth would otherwise end
              // up in the crossing street.
              const corners = footprintCorners(x, z, houseLength, houseDepth, yaw);
              if (!clearsCorridors(corners, corridors, CORRIDOR_SLACK)) continue;
              const footprint = buildingFootprint(x, z, houseLength, houseDepth, yaw);
              if (footprints.some((f) => overlaps(f, footprint))) continue;
              footprints.push(footprint);
              placed.push({
                kind: block.kind,
                blockId: block.id,
                x,
                z,
                width: houseLength,
                depth: houseDepth,
                height,
                yaw,
              });
              placedHere = true;
              break;
            }
            if (placedHere) break;
          }
        }
        offset += bandDepth;
      }
    }
  }
  return placed;
}

/** Plans every building of the world. */
export function planBuildings(graph: LayoutGraph, seed: number): PlacedBuilding[] {
  const buildings: PlacedBuilding[] = [];
  const incidents = incidentSegments(graph);
  const corridors = corridorsOf(graph);
  for (const block of graph.blocks) {
    if (block.isOuter) continue;
    const rng = new Rng(mixSeed(seed, block.id * 2654435761));
    if (block.children.length > 0) {
      // ADR-0008: a subdivided block is built entirely by the plot pass (each
      // plot is one lot, filled from its own open faces), so the whole-block
      // street row would double-stack the outer strip.
      buildings.push(
        ...placePlotBuildings(
          block,
          new Rng(mixSeed(seed, block.id * 2654435761 + 0x14000)),
          corridors,
        ),
      );
    } else {
      buildings.push(...placeBlockBuildings(block, rng, incidents));
    }
  }
  return buildings;
}

/** Plans every tree of the world. */
export function planTrees(graph: LayoutGraph, seed: number): PlacedTree[] {
  const trees: PlacedTree[] = [];
  for (const block of graph.blocks) {
    if (block.isOuter) continue;
    const rng = new Rng(mixSeed(seed ^ 0x5eed, block.id * 2654435761));
    // The index is the tree's place in the world list, and the species hash
    // is salted with it: two trees of the same species never draw the same
    // shape.
    const firstIndex = trees.length;
    if (block.kind === BlockType.Forest) {
      trees.push(...placeForestTrees(block, rng, firstIndex));
    } else {
      trees.push(...placeBlockStreetTrees(block, rng, firstIndex));
    }
  }
  return trees;
}
