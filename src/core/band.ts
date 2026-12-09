/**
 * Scenery band: the ring of cells between the ring road and the map edge
 * (port of the Rust `src/world/band.rs`).
 *
 * The outermost cell ring is not a block: it owns no street, no facade and no
 * collision prism of its own, because a 50 m band cannot absorb the perturbed
 * blocks next to it. What it *does* own is the view. Standing on the ring
 * road, the band is what the walker faces across the street — and an empty
 * band is a flat dark plane running to the map edge.
 *
 * So the band is dressed, not built:
 *
 * - a **row of building masses** along the band's inner edge on all four
 *   sides, their facades hugging the line the collision ring already seals.
 *   That is the one honest thing about this row: the wall the walker stops at
 *   and the wall the walker sees are the same wall;
 * - **trees in the alleys** the row leaves between shops, and a small **grove
 *   in each map corner** — the corner of the band that neither row reaches.
 *
 * The masses are ordinary buildings rather than a separate silhouette system:
 * same facade style, same roofs, so the ring reads as the same city
 * continuing instead of a painted backdrop.
 */

import { CELL_SIZE, OUTER_BAND_CELLS, STREET_WIDTH, WORLD_SIZE } from './constants';
import { type FacadeStyle, facadeDims, facadeVariant, snapToBay } from './facade';
import { BlockType } from './layoutGraph';
import { mixSeed, Rng } from './rng';
import type { RingCut } from './ring';

/**
 * Inner edge of the band (m): the ring road's **outer curb**.
 *
 * The ring's centerline is the band cell line and the road is
 * `STREET_WIDTH` wide about it, so the band starts half a road outside that
 * line. The collision ring uses the same number, which is what makes the wall
 * the walker stops at the wall they see.
 */
export const BAND_INNER = OUTER_BAND_CELLS * CELL_SIZE - STREET_WIDTH * 0.5;

/** Facade setback behind `BAND_INNER` (m). */
const SETBACK: [number, number] = [0.4, 1.6];

/** Frontage along the row (m), before the bay snap. */
const FRONTAGE: [number, number] = [5.0, 13.0];

/** Depth away from the street (m). */
const DEPTH: [number, number] = [7.0, 14.0];

/** Share of row slots left as an alley instead of a building. */
const ALLEY_CHANCE = 0.13;

/** Width (m) of the alleys the row leaves. */
const ALLEY_WIDTH: [number, number] = [2.5, 5.0];
const ALLEY_DEPTH = 9.0;

/** Gap kept from the neighbouring row's corner (m). */
const CORNER = BAND_INNER + 1.0;

/** Pocket squares per side of the ring. */
const SQUARES_PER_SIDE: [number, number] = [2, 4];

/** Pocket-square frontage along the ring (m). */
const SQUARE_WIDTH: [number, number] = [22, 36];

/** How far the band front steps back at a pocket square (m). */
const SQUARE_DEPTH: [number, number] = [10, 18];

/** Keep squares clear of the corner groves (m). */
const SQUARE_CORNER_MARGIN = 34.0;

/**
 * How far past `BAND_INNER` the band steps forward over a cut ring edge (m).
 *
 * A cut removes the street, so the band has to reach across the whole corridor
 * the street ran through and meet the block curb on the far side. The far curb
 * sits at `0.5 * CELL_SIZE + streetWidth / 2`, i.e. 53-55 m for our widths, so
 * reaching 9.6 m past `BAND_INNER` (46 m) lands at 55.6 m and overlaps every
 * block curb, leaving no seam.
 */
export const CUT_REACH = 9.6;

/**
 * A pocket square: the band front steps back so the ring road opens into a
 * small walkable forecourt instead of running as a straight 8 m corridor.
 */
export interface BandSquare {
  /** Side index in `SIDES` order. */
  side: number;
  /** Along-range on that side (m). */
  from: number;
  to: number;
  /** How far the front line steps back behind `BAND_INNER` (m). */
  depth: number;
}

/**
 * Plan the ring's pocket squares.
 *
 * Each side is split into 2-4 slots and gets one square per slot, jittered
 * inside the slot: the squares never touch the corner groves and never touch
 * each other, so the band still seals every corner.
 */
export function planBandSquares(seed: number): BandSquare[] {
  const squares: BandSquare[] = [];
  for (let side = 0; side < SIDES.length; side++) {
    const rng = bandRng(seed, 9200 + side);
    const count = rng.rangeInt(SQUARES_PER_SIDE[0], SQUARES_PER_SIDE[1]);
    const start = CORNER + SQUARE_CORNER_MARGIN;
    const end = WORLD_SIZE - CORNER - SQUARE_CORNER_MARGIN;
    const slot = (end - start) / count;
    for (let i = 0; i < count; i++) {
      const width = Math.min(
        rng.range(SQUARE_WIDTH[0], SQUARE_WIDTH[1]),
        slot - 20,
      );
      const depth = rng.range(SQUARE_DEPTH[0], SQUARE_DEPTH[1]);
      const center =
        start + slot * (i + 0.5) + rng.range(-0.3, 0.3) * (slot - width);
      squares.push({
        side,
        from: center - width * 0.5,
        to: center + width * 0.5,
        depth,
      });
    }
  }
  return squares;
}

/** Whether a world point lies in (or near) the corridor a cut edge left behind. */
export function cutCovers(
  x: number,
  z: number,
  cuts: readonly RingCut[],
  margin = 0,
): boolean {
  for (const cut of cuts) {
    let along: number;
    let across: number;
    switch (cut.side) {
      case 0:
        along = x;
        across = z;
        break;
      case 1:
        along = x;
        across = WORLD_SIZE - z;
        break;
      case 2:
        along = z;
        across = x;
        break;
      default:
        along = z;
        across = WORLD_SIZE - x;
        break;
    }
    if (along < cut.from - margin || along > cut.to + margin) continue;
    if (
      across < BAND_INNER - margin ||
      across > BAND_INNER + CUT_REACH + margin
    ) {
      continue;
    }
    return true;
  }
  return false;
}

/** One world-space rectangle of the sealed band. */
export interface BandSolidRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/**
 * The band as a set of axis-aligned rectangles for collision.
 *
 * Each side is a strip from the map edge to the front line, split at the
 * pocket squares: a square's strip stops `depth` short of `BAND_INNER`, which
 * is exactly the walkable notch the player can step into. The strips cover the
 * full side including the corners, so the ring stays sealed.
 */
export function bandSolidRects(
  squares: readonly BandSquare[],
  cuts: readonly RingCut[] = [],
): BandSolidRect[] {
  const rects: BandSolidRect[] = [];
  const push = (side: number, from: number, to: number, depth: number) => {
    if (to - from <= 0) return;
    const front = BAND_INNER - depth;
    switch (side) {
      case 0:
        rects.push({ x0: from, x1: to, z0: 0, z1: front });
        break;
      case 1:
        rects.push({ x0: from, x1: to, z0: WORLD_SIZE - front, z1: WORLD_SIZE });
        break;
      case 2:
        rects.push({ x0: 0, x1: front, z0: from, z1: to });
        break;
      default:
        rects.push({ x0: WORLD_SIZE - front, x1: WORLD_SIZE, z0: from, z1: to });
        break;
    }
  };
  for (let side = 0; side < SIDES.length; side++) {
    const own = squares
      .filter((square) => square.side === side)
      .sort((a, b) => a.from - b.from);
    let cursor = 0;
    for (const square of own) {
      push(side, cursor, square.from, 0);
      push(side, square.from, square.to, square.depth);
      cursor = square.to;
    }
    push(side, cursor, WORLD_SIZE, 0);
  }
  // A cut edge takes the street with it, so the band seals the corridor the
  // street ran through: from the band line across to the block curb.
  for (const cut of cuts) {
    const front = BAND_INNER + CUT_REACH;
    switch (cut.side) {
      case 0:
        rects.push({ x0: cut.from, x1: cut.to, z0: BAND_INNER, z1: front });
        break;
      case 1:
        rects.push({
          x0: cut.from,
          x1: cut.to,
          z0: WORLD_SIZE - front,
          z1: WORLD_SIZE - BAND_INNER,
        });
        break;
      case 2:
        rects.push({ x0: BAND_INNER, x1: front, z0: cut.from, z1: cut.to });
        break;
      default:
        rects.push({
          x0: WORLD_SIZE - front,
          x1: WORLD_SIZE - BAND_INNER,
          z0: cut.from,
          z1: cut.to,
        });
        break;
    }
  }
  return rects;
}

/** Trees in each corner grove (a 3 x 3 jittered grid). */
const GROVE_TREES = 9;

/** Trunk height and canopy radius of a band tree (m), before the scale draw. */
const TREE_HEIGHT = 5.5;
const TREE_RADIUS = 2.2;

/** One placed band mass. */
export interface BandBuilding {
  style: FacadeStyle;
  /** Center of the footprint, in world XZ. */
  x: number;
  z: number;
  /** Extent along the row. */
  width: number;
  /** Extent away from the street. */
  depth: number;
  height: number;
  /** Direction of the facade, as an angle in the XZ plane. */
  yaw: number;
  /** Weathering draw, 0..1. */
  wear: number;
  /** Baked facade variant. */
  variant: number;
}

/** One placed band tree. */
export interface BandTree {
  x: number;
  z: number;
  height: number;
  radius: number;
}

/** Everything the band contributes to the world. */
export interface BandContent {
  buildings: BandBuilding[];
  trees: BandTree[];
  squares: BandSquare[];
  cuts: RingCut[];
}

/** One side of the band. */
interface Side {
  /** Boundary point at `along == 0`. */
  base: { x: number; z: number };
  /** Unit direction the row runs in. */
  axis: { x: number; z: number };
  /** Unit direction out of the street, into the band. */
  out: { x: number; z: number };
}

/** The four sides of the band, in a fixed order (the streams are per side). */
const SIDES: Side[] = [
  // North: the row runs west-to-east, the band is to the north (-Z).
  { base: { x: 0, z: BAND_INNER }, axis: { x: 1, z: 0 }, out: { x: 0, z: -1 } },
  { base: { x: 0, z: WORLD_SIZE - BAND_INNER }, axis: { x: 1, z: 0 }, out: { x: 0, z: 1 } },
  { base: { x: BAND_INNER, z: 0 }, axis: { x: 0, z: 1 }, out: { x: -1, z: 0 } },
  { base: { x: WORLD_SIZE - BAND_INNER, z: 0 }, axis: { x: 0, z: 1 }, out: { x: 1, z: 0 } },
];

/** A point `along` the row and `depth` into the band. */
function sideAt(side: Side, along: number, depth: number): { x: number; z: number } {
  return {
    x: side.base.x + side.axis.x * along + side.out.x * depth,
    z: side.base.z + side.axis.z * along + side.out.z * depth,
  };
}

/** Yaw that puts a building's frontage along the row. */
function sideYaw(side: Side): number {
  return Math.atan2(-side.axis.z, side.axis.x);
}

/**
 * Style mix along the row: mostly shophouses, a few slabs, the odd shed.
 *
 * Weighted further towards shophouses than the city itself: the row is seen
 * from 3-5 m across the ring road, and a 24 m slab at that distance is a
 * cliff rather than a skyline.
 */
function rollStyle(rng: Rng): BlockType {
  const roll = rng.f32();
  if (roll < 0.72) return BlockType.OldCity;
  if (roll < 0.88) return BlockType.Apartment;
  return BlockType.Factory;
}

/**
 * Height range (m) per style.
 *
 * Taller than the corresponding block table: these masses are seen from 1-2 m
 * away at eye height, and a 3-6 m shophouse row would put the roofline under
 * the walker's chin.
 */
function heightRange(kind: BlockType): [number, number] {
  switch (kind) {
    case BlockType.Apartment:
      return [12.0, 21.0];
    case BlockType.Factory:
      return [9.0, 15.0];
    default:
      return [6.0, 12.0];
  }
}

/** Per-side stream. */
function bandRng(seed: number, salt: number): Rng {
  return new Rng(mixSeed(seed ^ 0xba4d0000, salt));
}

/** Plans the whole band: the four rows, the corner groves and the cut fills. */
export function planBand(seed: number, cuts: readonly RingCut[] = []): BandContent {
  const buildings: BandBuilding[] = [];
  const trees: BandTree[] = [];
  const squares = planBandSquares(seed);

  SIDES.forEach((side, index) => {
    planRow(
      side,
      index,
      squares,
      cuts,
      bandRng(seed, 9000 + index),
      buildings,
      trees,
    );
  });
  for (let corner = 0; corner < 4; corner++) {
    planCornerGrove(corner, bandRng(seed, 9100 + corner), trees);
  }

  return { buildings, trees, squares, cuts: [...cuts] };
}

/** One side's row: shops of mixed height with alleys between them. */
function planRow(
  side: Side,
  sideIndex: number,
  squares: readonly BandSquare[],
  cuts: readonly RingCut[],
  rng: Rng,
  buildings: BandBuilding[],
  trees: BandTree[],
): void {
  const end = WORLD_SIZE - CORNER;
  const own = squares
    .filter((square) => square.side === sideIndex)
    .sort((a, b) => a.from - b.from);
  let cursor = CORNER;
  // Build the row's spans across [CORNER, end]: a pocket square steps the
  // front back, a cut pushes it forward over the corridor its removed ring
  // edge left. `planRingCuts` keeps cuts off the squares, so the spans are
  // disjoint.
  interface Span {
    from: number;
    to: number;
    front: number;
    alleys: boolean;
    square?: BandSquare;
  }
  const spans: Span[] = [];
  for (const cut of cuts) {
    if (cut.side !== sideIndex) continue;
    spans.push({ from: cut.from, to: cut.to, front: -CUT_REACH, alleys: false });
  }
  for (const square of own) {
    spans.push({
      from: square.from,
      to: square.to,
      front: square.depth,
      alleys: true,
      square,
    });
  }
  spans.sort((a, b) => a.from - b.from);

  for (const span of spans) {
    const from = Math.max(span.from, CORNER, cursor);
    const to = Math.min(span.to, end);
    if (to <= from) continue;
    if (from > cursor) {
      planRowSegment(side, cursor, from, 0, rng, buildings, trees, true);
    }
    planRowSegment(side, from, to, span.front, rng, buildings, trees, span.alleys);
    // Plaza trees stand in the notch: at eye height they are what reads as
    // "the street opened up", since the walk band never shows the ground.
    if (span.square) {
      const treeCount = rng.rangeInt(1, 2);
      for (let i = 0; i < treeCount; i++) {
        const at = rng.range(span.square.from + 3, span.square.to - 3);
        const depth = rng.range(3, Math.max(4, span.square.depth - 3));
        const scale = rng.range(1.0, 1.35);
        const position = sideAt(side, at, depth);
        trees.push({
          x: position.x,
          z: position.z,
          height: TREE_HEIGHT * scale,
          radius: TREE_RADIUS * scale,
        });
      }
    }
    cursor = to;
  }
  if (cursor < end) planRowSegment(side, cursor, end, 0, rng, buildings, trees, true);
}

/**
 * One stretch of a row at a fixed front line: `front` is how far the facades
 * stand back behind `BAND_INNER` (0 on a street stretch, the square depth on a
 * pocket square, and negative over a cut ring edge, where the row steps
 * forward and closes the corridor).
 */
function planRowSegment(
  side: Side,
  start: number,
  end: number,
  front: number,
  rng: Rng,
  buildings: BandBuilding[],
  trees: BandTree[],
  allowAlleys: boolean,
): void {
  const yaw = sideYaw(side);
  let along = start;

  while (along < end) {
    // The alley roll is spent whether or not a building follows, so the stream
    // does not depend on where the row happens to be cut. A cut stretch never
    // leaves an alley: it has to close the corridor, not open one.
    const roll = rng.f32() < ALLEY_CHANCE;
    const alley = allowAlleys && roll;
    if (alley) {
      const width = rng.range(ALLEY_WIDTH[0], ALLEY_WIDTH[1]);
      const count = rng.rangeInt(1, 2);
      for (let i = 0; i < count; i++) {
        const at = along + rng.range(0, width);
        const depth = rng.range(1.2, ALLEY_DEPTH);
        const scale = rng.range(0.8, 1.2);
        const position = sideAt(side, at, front + depth);
        trees.push({
          x: position.x,
          z: position.z,
          height: TREE_HEIGHT * scale,
          radius: TREE_RADIUS * scale,
        });
      }
      along += width + rng.range(0, 0.4);
      continue;
    }

    // Draw the whole building before deciding whether it fits: the row is a
    // single stream, and a skip must not shift what comes after it.
    const kind = rollStyle(rng);
    const dims = facadeDims(styleOf(kind));
    const frontage = snapToBay(rng.range(FRONTAGE[0], FRONTAGE[1]), dims.bay);
    const depth = rng.range(DEPTH[0], DEPTH[1]);
    const setback = rng.range(SETBACK[0], SETBACK[1]);
    const [heightMin, heightMax] = heightRange(kind);
    const height = rng.range(heightMin, heightMax);
    const wear = rng.range(0, 1);

    if (along + frontage > end) break;
    const position = sideAt(side, along + frontage * 0.5, front + setback + depth * 0.5);
    along += frontage + rng.range(0, 0.5);

    // Height snaps to whole floors: the facade shader counts floors down from
    // the roofline.
    const floors = Math.max(1, Math.round(height / dims.floor));
    buildings.push({
      style: styleOf(kind),
      x: position.x,
      z: position.z,
      width: frontage,
      depth,
      height: floors * dims.floor,
      yaw,
      wear,
      variant: facadeVariant(position.x, position.z),
    });
  }
}

/**
 * The band corner neither row reaches: a 50 x 50 m patch of empty band.
 *
 * From the ring road's corner it is the notch between the two rows, so it
 * gets a grove instead of a bare plane running to the map edge.
 */
function planCornerGrove(corner: number, rng: Rng, trees: BandTree[]): void {
  const near = BAND_INNER * 0.36;
  const far = BAND_INNER * 0.92;
  const origins: [number, number][] = [
    [0, 0],
    [WORLD_SIZE, 0],
    [0, WORLD_SIZE],
    [WORLD_SIZE, WORLD_SIZE],
  ];
  const [x0, z0] = origins[corner];
  const signX = x0 > 0 ? -1 : 1;
  const signZ = z0 > 0 ? -1 : 1;
  const cells = Math.round(Math.sqrt(GROVE_TREES));
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const jitter = 0.32;
      const fx = clamp01((col + 0.5) / cells + rng.range(-jitter, jitter));
      const fz = clamp01((row + 0.5) / cells + rng.range(-jitter, jitter));
      const across = near + (far - near) * fx;
      const along = near + (far - near) * fz;
      const scale = rng.range(0.8, 1.2);
      trees.push({
        x: x0 + signX * across,
        z: z0 + signZ * along,
        height: TREE_HEIGHT * 1.15 * scale,
        radius: TREE_RADIUS * 1.15 * scale,
      });
    }
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** The facade style of a block kind. */
function styleOf(kind: BlockType): FacadeStyle {
  switch (kind) {
    case BlockType.Apartment:
      return 'apartment';
    case BlockType.Factory:
      return 'factory';
    default:
      return 'old_city';
  }
}
