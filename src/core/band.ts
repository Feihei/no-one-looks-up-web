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

/** Plans the whole band: the four rows and the four corner groves. */
export function planBand(seed: number): BandContent {
  const buildings: BandBuilding[] = [];
  const trees: BandTree[] = [];

  SIDES.forEach((side, index) => {
    planRow(side, bandRng(seed, 9000 + index), buildings, trees);
  });
  for (let corner = 0; corner < 4; corner++) {
    planCornerGrove(corner, bandRng(seed, 9100 + corner), trees);
  }

  return { buildings, trees };
}

/** One side's row: shops of mixed height with alleys between them. */
function planRow(
  side: Side,
  rng: Rng,
  buildings: BandBuilding[],
  trees: BandTree[],
): void {
  const end = WORLD_SIZE - CORNER;
  const yaw = sideYaw(side);
  let along = CORNER;

  while (along < end) {
    // The alley roll is spent whether or not a building follows, so the stream
    // does not depend on where the row happens to be cut.
    const alley = rng.f32() < ALLEY_CHANCE;
    if (alley) {
      const width = rng.range(ALLEY_WIDTH[0], ALLEY_WIDTH[1]);
      const count = rng.rangeInt(1, 2);
      for (let i = 0; i < count; i++) {
        const at = along + rng.range(0, width);
        const depth = rng.range(1.2, ALLEY_DEPTH);
        const scale = rng.range(0.8, 1.2);
        const position = sideAt(side, at, depth);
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
    const position = sideAt(side, along + frontage * 0.5, setback + depth * 0.5);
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
