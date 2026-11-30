/**
 * Street furniture: the pole lines, their lamp brackets and the wire runs.
 *
 * The Bevy build hangs the street's whole overhead layer on these poles
 * (ADR-0006): the utility poles, the crossarms the wire run meets, the lamp
 * brackets with their emissive heads and the three-wire run along each line.
 * The web port takes the same pieces, because they are what a dusk street
 * actually looks like: a line of poles with crossarms and lit heads, and
 * wires crossing the sky.
 *
 * The pole line is a pure function of (seed, edge, side), so the overhead
 * layer can replay it instead of guessing where the poles are.
 */

import { type LayoutBlock, type LayoutGraph, BlockType } from './layoutGraph';
import { Rng, mixSeed } from './rng';

/** The pole's height (m). */
export const POLE_HEIGHT = 8.0;
/** The distance from the curb into the block side the pole stands at (m). */
export const POLE_STANDOFF = 0.45;
/** The pole spacing of an ordinary street (m). */
export const POLE_SPACING = 30.0;
/** The pole spacing of a village lane (m). */
export const VILLAGE_POLE_SPACING = 14.0;
/** The height of the lamp bracket's mount on the pole (m). */
export const LAMP_MOUNT = 7.5;
/** The emissive strength of a lit lamp head. */
export const LAMP_EMISSIVE = 4.0;
/** The distance a lamp head is drawn at (m). */
export const LAMP_GLOW_RANGE = 60.0;
/** The pole's diameter (m): a concrete pole of one thickness. */
export const POLE_DIAMETER = 0.28;

/**
 * The RNG salt of the overhead stream (the Rust build's 13000).
 *
 * The long bracket draws from its own stream, so the pole line -- the
 * approved positions of every pole, lamp and wire -- never shifts when the
 * overhead layer changes.
 */
const OVERHEAD_SALT = 13000;
/** The three wire heights above the ground (m). */
export const WIRE_HEIGHTS: readonly number[] = [5.6, 6.1, 6.6];
/** How much a wire sags in the middle of a span (m). */
export const WIRE_SAG = 0.9;
/** The yaw jitter of a pole's crossarm (rad). */
export const CROSSARM_YAW_JITTER = 0.17;
/** The share of poles that carry a lamp bracket. */
export const LAMP_CHANCE = 0.45;

/** The height of the crossarm beam on the pole (m): exactly at the top wire. */
export const CROSSARM_MOUNT = 6.6;
/** Half-length of the crossarm (m): 1.6 m end to end. */
export const CROSSARM_HALF = 0.8;

/**
 * How far the short lamp bracket reaches from the pole (m).
 *
 * The bracket is a fixed-size fixture, not a stretchable one: it hangs over
 * the curb, a little past the pole's own standoff. The long bracket (see
 * [`LONG_LAMP_REACH`]) is the one that reaches over the middle of the road.
 */
export const LAMP_ARM_LENGTH = 1.4;

/** The height of the long bracket's mount on the pole (m): above the crossarm. */
export const LONG_LAMP_MOUNT = 7.1;
/** How far the long bracket reaches from the pole axis, over the road (m). */
export const LONG_LAMP_REACH = 4.2;
/** The share of poles without a short bracket that get a long one. */
export const LONG_LAMP_CHANCE = 0.3;
/** How far the bracket's riser climbs off the pole before the arm levels off (m). */
export const LONG_LAMP_RISE = 0.55;
/** Riser length along the road (m). */
export const LONG_LAMP_RISER = 1.15;
/** Beam section height (m); the arm is 9 cm wide (half 0.045). */
export const LONG_LAMP_BEAM = 0.09;
/** How far the head housing hangs below the level run's underside (m). */
export const LONG_LAMP_HEAD_DROP = 0.36;
/** How far the glowing lens sits below the housing's underside (m). */
export const LONG_LAMP_LENS_GAP = 0.02;
/** Half height of the mount plate (m). */
export const LONG_LAMP_PLATE = 0.11;

/**
 * Lowest world height any overhead element may reach (m).
 *
 * The camera walks at eye height 1.65 m, so 3.5 m leaves air above the eye:
 * enough that a bracket reads as *overhead* rather than as a beam across the
 * face.
 */
export const OVERHEAD_MIN_CLEARANCE = 3.5;

/** The underside of the long bracket's level run, above the mount (m). */
export const LONG_LAMP_RUN_UNDER = LONG_LAMP_RISE - LONG_LAMP_BEAM;
/** The bottom of the long bracket's head housing, above the mount (m). */
export const LONG_LAMP_HOUSING_BOTTOM = LONG_LAMP_RUN_UNDER - LONG_LAMP_HEAD_DROP;
/** The lowest point of the long bracket's glowing lens, above the mount (m). */
export const LONG_LAMP_LENS_BOTTOM = LONG_LAMP_HOUSING_BOTTOM - LONG_LAMP_LENS_GAP;

/** One pole slot on an edge side's curb line. */
export interface PoleSlot {
  /** Offset from the edge midpoint along the edge (m). */
  along: number;
  /** Whether this pole carries the short lamp bracket. */
  lamp: boolean;
  /** Yaw jitter of the pole-top crossarm (rad). */
  crossarmJitter: number;
  /** Whether this pole carries the long bracket over the roadway. */
  longLamp: boolean;
}

/**
 * The pole line of one edge side, as a pure function.
 *
 * Same three draws per pole, in the same order, as the Rust build: the
 * along-edge jitter, the lamp roll, the crossarm jitter. The long bracket's
 * roll comes from its own stream, so adding or changing the overhead layer
 * cannot move a single pole.
 */
export function poleSlots(
  seed: number,
  edgeIndex: number,
  side: number,
  edgeLength: number,
  village: boolean,
): PoleSlot[] {
  const rng = new Rng(mixSeed(seed, edgeIndex * 0x9e3779b1 + side * 0x85ebca77));
  const overhead = new Rng(
    mixSeed(seed, edgeIndex * 0x9e3779b1 + side * 0x85ebca77 + OVERHEAD_SALT * 0x2545f491),
  );
  const spacing = village ? VILLAGE_POLE_SPACING : POLE_SPACING;
  const count = Math.max(2, Math.round(edgeLength / spacing));
  const slots: PoleSlot[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const along = (t - 0.5) * edgeLength + rng.range(-2.5, 2.5);
    const lamp = rng.f32() < LAMP_CHANCE;
    const crossarmJitter = rng.range(-CROSSARM_YAW_JITTER, CROSSARM_YAW_JITTER);
    // The long bracket is drawn for every pole, whether or not it is placed:
    // a street of poles without short brackets is where the long ones go.
    const longRoll = overhead.f32();
    slots.push({
      along,
      lamp,
      crossarmJitter,
      longLamp: !lamp && longRoll < LONG_LAMP_CHANCE,
    });
  }
  return slots;
}

/** A pole standing on a curb line. */
export interface PlacedPole {
  x: number;
  z: number;
  /** The direction the lamp bracket reaches: out over the road. */
  yaw: number;
  /** The direction the pole-top crossarm lies: square across the street. */
  crossarmYaw: number;
  /** Whether this pole carries a lamp bracket. */
  lamp: boolean;
  /** Whether this pole carries the long bracket over the roadway. */
  longLamp: boolean;
  /** The distance from the curb to the pole line (m). */
  inset: number;
}

/** A lamp head hanging over the road. */
export interface PlacedLamp {
  /** The pole the bracket hangs from. */
  poleX: number;
  poleZ: number;
  /** The head's position over the road. */
  x: number;
  z: number;
  /** The height of the head above the ground (m). */
  y: number;
  /** The length of the bracket (m). */
  armLength: number;
}

/** A wire span between two poles of the same line. */
export interface WireSpan {
  /** The first pole's position. */
  from: { x: number; z: number };
  /** The second pole's position. */
  to: { x: number; z: number };
  /** The height of the wire above the ground at the poles (m). */
  height: number;
}

/** A long bracket reaching over the middle of the roadway. */
export interface PlacedLongLamp {
  /** The pole the bracket hangs from. */
  poleX: number;
  poleZ: number;
  /** The head's position over the road. */
  x: number;
  z: number;
  /** The height of the bracket's mount above the ground (m). */
  y: number;
}

/** Everything the street's overhead layer consists of. */
export interface StreetFurniture {
  poles: PlacedPole[];
  lamps: PlacedLamp[];
  longLamps: PlacedLongLamp[];
  wires: WireSpan[];
}

/** Whether a block's curb carries the denser village pole line. */
function isVillage(block: LayoutBlock): boolean {
  return block.kind === BlockType.UrbanVillage;
}

/** The half width of the street in front of a block edge (m). */
function insetOf(block: LayoutBlock, edgeIndex: number): number {
  return block.edgeInsets[edgeIndex] ?? block.streetWidth * 0.5;
}

/**
 * Plans the pole lines, their lamps and the wire runs of the whole world.
 *
 * Every block owns the curb on its side of the street, so the pole line of a
 * street is walked twice — once per side — exactly as the Bevy build does.
 */
export function planStreetFurniture(graph: LayoutGraph, seed: number): StreetFurniture {
  const poles: PlacedPole[] = [];
  const lamps: PlacedLamp[] = [];
  const longLamps: PlacedLongLamp[] = [];
  const wires: WireSpan[] = [];

  for (const block of graph.blocks) {
    if (block.isOuter) continue;
    const village = isVillage(block);
    const perimeter = block.perimeter;
    const count = perimeter.length;

    for (let i = 0; i < count; i++) {
      const a = perimeter[i];
      const b = perimeter[(i + 1) % count];
      const dx = b.x - a.x;
      const dz = b.y - a.y;
      const edgeLength = Math.hypot(dx, dz);
      if (edgeLength < 1) continue;

      const ux = dx / edgeLength;
      const uz = dz / edgeLength;
      // The inward normal: the block side of the curb.
      const nx = -uz;
      const nz = ux;
      const inset = insetOf(block, i);

      const midX = (a.x + b.x) * 0.5;
      const midZ = (a.y + b.y) * 0.5;
      const slots = poleSlots(seed, block.id * 64 + i, 0, edgeLength, village);

      let previous: PlacedPole | null = null;
      for (const slot of slots) {
        const across = inset + POLE_STANDOFF;
        const pole: PlacedPole = {
          x: midX + ux * slot.along + nx * across,
          z: midZ + uz * slot.along + nz * across,
          // The bracket reaches out over the road, opposite the inward normal.
          yaw: Math.atan2(-nz, -nx),
          // The crossarm lies square across the street, with a small yaw of its
          // own so a row of poles does not read as stamped copies.
          crossarmYaw: Math.atan2(-nz, nx) + slot.crossarmJitter,
          lamp: slot.lamp,
          longLamp: slot.longLamp,
          inset,
        };
        poles.push(pole);

        if (slot.lamp) {
          // The short bracket reaches a fixed 1.4 m out over the curb: it is a
          // fixture, not a stretchable arm.
          lamps.push({
            poleX: pole.x,
            poleZ: pole.z,
            x: pole.x - nx * LAMP_ARM_LENGTH,
            z: pole.z - nz * LAMP_ARM_LENGTH,
            y: LAMP_MOUNT,
            armLength: LAMP_ARM_LENGTH,
          });
        }

        if (slot.longLamp) {
          // The long bracket climbs off the pole and reaches over the middle
          // of the roadway, well above the camera's line.
          longLamps.push({
            poleX: pole.x,
            poleZ: pole.z,
            x: pole.x - nx * LONG_LAMP_REACH,
            z: pole.z - nz * LONG_LAMP_REACH,
            y: LONG_LAMP_MOUNT,
          });
        }

        // The three-wire run: the span between two poles of the same line.
        if (previous) {
          for (const height of WIRE_HEIGHTS) {
            wires.push({ from: previous, to: pole, height });
          }
        }
        previous = pole;
      }
    }
  }

  return { poles, lamps, longLamps, wires };
}
