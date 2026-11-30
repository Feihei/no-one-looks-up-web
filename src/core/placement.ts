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
import { BlockType, type LayoutBlock, type LayoutGraph, type Vec2Like } from './layoutGraph';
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

/** Plans every building of the world. */
export function planBuildings(graph: LayoutGraph, seed: number): PlacedBuilding[] {
  const buildings: PlacedBuilding[] = [];
  const incidents = incidentSegments(graph);
  for (const block of graph.blocks) {
    if (block.isOuter) continue;
    const rng = new Rng(mixSeed(seed, block.id * 2654435761));
    buildings.push(...placeBlockBuildings(block, rng, incidents));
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
