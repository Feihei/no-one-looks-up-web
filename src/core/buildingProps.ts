/**
 * The facade and rooftop props of one building.
 *
 * Port of the Rust `src/world/props.rs` `place_building_props` (R3.11 step
 * 11.4): the clutter that turns a textured box into a building someone lives
 * in. ADR-0001 fixes the camera at 22.55-60 degrees of elevation, so the wall
 * strip that reads is the upper one, and the roofline is the highest-value
 * strip in the city -- the prop tables are weighted by exactly that.
 *
 * | Style | What hangs on it |
 * |---|---|
 * | 老城 | 雨棚 awning, 空调外机 AC unit, 落水管 downspout, 烟囱 chimney |
 * | 旧公寓 | 阳台 balcony, 空调外机 grid, 落水管, 水箱 water tank, 楼梯间 stair bulkhead |
 * | 旧厂房 | 烟囱 a tall stack, 屋面通风口 roof vents between the teeth |
 * | 城中村 | 雨棚 (more of them), 空调外机, 落水管, 烟囱, 外挂楼梯 external stair |
 *
 * # The props are position-keyed, never stream-keyed
 *
 * The Rust build seeds a generator from the building's exact position bits,
 * so a building's props never move when the placement, wear or facade-variant
 * streams change. This port does the same: the props of a building are a pure
 * function of where that building stands.
 *
 * # The frame
 *
 * Every prop is placed in the building's own frame:
 *
 * - `along`: along the facade, from the building's centre,
 * - `across`: across the facade -- **positive is into the block, negative is
 *   out over the street**; the facade plane itself is at `-depth / 2`,
 * - `base`: the height above the ground the prop hangs at.
 *
 * The wall-mounted props (雨棚, 阳台, 外挂楼梯) are baked with their body on
 * the street side, so the render can drop them into the frame without
 * mirroring anything.
 */

import { BlockType } from './layoutGraph';
import { facadeDims, type FacadeStyle } from './facade';
import { SAWTOOTH_PITCH } from './roof';
import { Rng } from './rng';
import { STAIR_HALF } from './stair';

/** What a facade or rooftop prop is. */
export type BuildingPropKind =
  /** 雨棚: a tilted canvas over a shopfront bay. */
  | 'awning'
  /** 空调外机: a wall-mounted condenser box. */
  | 'ac_unit'
  /** 落水管: a vertical drainpipe hugging the facade. */
  | 'downspout'
  /** 阳台: a slab and railing on an apartment facade. */
  | 'balcony'
  /** 外挂楼梯: one storey of a steel stair zigzagging up the facade. */
  | 'external_stair'
  /** 水箱: a roof water tank. */
  | 'water_tank'
  /** 楼梯间: a rooftop stair bulkhead. */
  | 'stair_box'
  /** 烟囱: a kitchen stove pipe or a factory stack. */
  | 'chimney'
  /** 屋面通风口: a small vent between the sawtooth teeth. */
  | 'roof_vent';

/** One prop on a building. */
export interface BuildingProp {
  readonly kind: BuildingPropKind;
  /** Along the facade, from the building's centre (m). */
  readonly along: number;
  /** Across the facade: positive into the block, negative over the street (m). */
  readonly across: number;
  /** The height above the ground the prop sits at (m). */
  readonly base: number;
  /** The prop's size (m): along, up, deep. */
  readonly size: readonly [number, number, number];
  /** 0 = the standard finish, 1 = rusted (or the second awning canvas). */
  readonly variant: number;
}

/** The building a prop plan is made for. */
export interface PropBuilding {
  readonly kind: BlockType;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  /** The building's facing, as an angle in the XZ plane. */
  readonly yaw: number;
}

/** Height of the 雨棚 wall mount above the ground (m). */
export const AWNING_MOUNT = 2.5;
/** How far the AC condenser sticks out of the wall (m). */
export const AC_DEPTH = 0.3;
/** Cap on AC condensers per apartment, so the per-bay roll cannot run away. */
export const APARTMENT_AC_CAP = 14;
/** Cap on AC condensers per 城中村 house. */
export const VILLAGE_AC_CAP = 6;

/** The half width of an 外挂楼梯 and the shape of one of its storeys: `src/core/stair.ts`. */
export { STAIR_HALF } from './stair';

/** How many 城中村 houses of two storeys or more carry an external stair. */
export const STAIR_CHANCE = 0.2;
/** How many of those stand mid-frontage instead of against a party wall. */
export const STAIR_CENTRE_CHANCE = 0.4;
/** How many of those run on up to the roof deck instead of stopping at a door. */
export const STAIR_TO_ROOF_CHANCE = 0.55;

/** The facade style of a block type, or null for the walkable ones. */
function styleOf(kind: BlockType): FacadeStyle | null {
  switch (kind) {
    case BlockType.OldCity:
      return 'old_city';
    case BlockType.Apartment:
      return 'apartment';
    case BlockType.Factory:
      return 'factory';
    case BlockType.UrbanVillage:
      return 'urban_village';
    default:
      return null;
  }
}

/**
 * The generator of one building's props, keyed on its position.
 *
 * The position bits are the seed and nothing else, so the props of a
 * building do not move when another stage of the generation changes.
 */
function propRng(x: number, z: number): Rng {
  const mixed =
    (Math.imul(Math.round(x * 1000), 0x9e3779b1) ^ Math.imul(Math.round(z * 1000), 0xc2b2ae3d)) >>> 0;
  return new Rng(mixed);
}

/**
 * The wear of one building, in [0, 1].
 *
 * The Rust build draws it from the placement stream; this port hashes the
 * position instead, so the prop plan stays a pure function of where the
 * building stands.
 */
function wearOf(x: number, z: number): number {
  let h = (Math.imul(Math.round(x * 7.31) | 0, 0x9e3779b1) ^ Math.imul(Math.round(z * 7.31) | 0, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2545f491) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** The centre of bay `b` of `bays` across a facade of length `l`. */
function bayU(b: number, bays: number, l: number): number {
  const step = l / bays;
  return -l * 0.5 + (b + 0.5) * step;
}

/**
 * A random spot on the roof deck that keeps the prop inside the footprint.
 *
 * The props stay inside the 0.45 * length band the placement test allows, so
 * a terrace of same-style apartments does not end up with one prop per house
 * in a line.
 */
function roofSpot(
  rng: Rng,
  l: number,
  d: number,
  size: readonly [number, number, number],
): { along: number; across: number } {
  const uMax = Math.min(Math.max((l - size[0]) * 0.5 - 0.25, 0), l * 0.45);
  const vMax = Math.min(Math.max((d - size[2]) * 0.5 - 0.25, 0), d * 0.45);
  return { along: rng.range(-uMax, uMax), across: rng.range(-vMax, vMax) };
}

/**
 * The props of one building.
 *
 * The draw order is the Rust build's, because the stream is per building: the
 * order decides which props a building gets, and a later change would
 * reshuffle every building's facade.
 */
export function planBuildingProps(building: PropBuilding): BuildingProp[] {
  const style = styleOf(building.kind);
  if (!style) return [];

  const rng = propRng(building.x, building.z);
  const props: BuildingProp[] = [];
  // The walls are snapped to whole floors, and the props hang off the walls:
  // an unsnapped height would leave the balcony floating below the roofline.
  const dims = facadeDims(style);
  const floors = Math.max(1, Math.round(building.height / dims.floor));
  const h = floors * dims.floor;
  const l = building.width;
  const d = building.depth;
  // The facade plane, in the across axis: negative is over the street.
  const face = -d * 0.5;
  // 锈蚀外挂件: heavily worn buildings get rusty fixtures far more often than
  // fresh ones.
  const rustChance = wearOf(building.x, building.z) > 0.6 ? 0.65 : 0.2;

  const push = (prop: BuildingProp): void => {
    props.push(prop);
  };

  switch (style) {
    case 'old_city': {
      // 雨棚: one canvas per shopfront bay, roughly half the bays.
      const bays = Math.max(1, Math.round(l / 2.0));
      for (let b = 0; b < bays; b++) {
        if (rng.f32() >= 0.45) continue;
        const canvas = rng.f32() < 0.5 ? 1 : 0;
        push({
          kind: 'awning',
          along: bayU(b, bays, l),
          across: face,
          base: AWNING_MOUNT,
          size: [1, 1, 1],
          variant: canvas,
        });
      }
      // 空调外机: two-storey houses get a pair under the upper window line;
      // single-storey ones get one above the door.
      if (h >= 6.0) {
        for (const u of [-l * 0.25, l * 0.25]) {
          if (rng.f32() < 0.5) {
            const variant = rng.f32() < rustChance ? 1 : 0;
            push({
              kind: 'ac_unit',
              along: u,
              across: face - AC_DEPTH * 0.5,
              base: 3.3,
              size: [0.75, 0.55, AC_DEPTH],
              variant,
            });
          }
        }
      } else if (rng.f32() < 0.25) {
        const variant = rng.f32() < rustChance ? 1 : 0;
        push({
          kind: 'ac_unit',
          along: 0,
          across: face - AC_DEPTH * 0.5,
          base: 1.9,
          size: [0.75, 0.55, AC_DEPTH],
          variant,
        });
      }
      // 落水管: one per building, at a facade end.
      if (rng.f32() < 0.35) {
        const side = rng.f32() < 0.5 ? 1 : -1;
        const variant = rng.f32() < rustChance ? 1 : 0;
        push({
          kind: 'downspout',
          along: side * (l * 0.5 - 0.15),
          across: face,
          base: 0,
          size: [0.18, h, 0.18],
          variant,
        });
      }
      // 烟囱: a kitchen stove pipe through the gable.
      if (rng.f32() < 0.3) {
        push({
          kind: 'chimney',
          along: rng.range(-l * 0.3, l * 0.3),
          across: 0,
          base: h - 0.3,
          size: [0.36, 1.8, 0.36],
          variant: 0,
        });
      }
      break;
    }
    case 'apartment': {
      const bays = Math.max(1, Math.round(l / 3.3));
      // 阳台: every other bay, most floors above the ground one.
      for (let b = 0; b < bays; b += 2) {
        for (let floor = 1; floor < floors; floor++) {
          if (rng.f32() < 0.6) {
            push({
              kind: 'balcony',
              along: bayU(b, bays, l),
              across: face,
              base: floor * 3.0,
              size: [1, 1, 1],
              variant: 0,
            });
          }
        }
      }
      // 空调外机 grid: one roll per (bay, floor), capped.
      let hung = 0;
      for (let floor = 0; floor < floors; floor++) {
        for (let b = 0; b < bays; b++) {
          if (hung >= APARTMENT_AC_CAP) break;
          if (rng.f32() < 0.18) {
            const variant = rng.f32() < rustChance ? 1 : 0;
            push({
              kind: 'ac_unit',
              along: bayU(b, bays, l),
              across: face - AC_DEPTH * 0.5,
              base: floor * 3.0 + 0.3,
              size: [0.75, 0.55, AC_DEPTH],
              variant,
            });
            hung++;
          }
        }
      }
      // 落水管: a full-height pipe at a facade end.
      if (rng.f32() < 0.5) {
        const side = rng.f32() < 0.5 ? 1 : -1;
        const variant = rng.f32() < rustChance ? 1 : 0;
        push({
          kind: 'downspout',
          along: side * (l * 0.5 - 0.15),
          across: face,
          base: 0,
          size: [0.18, h, 0.18],
          variant,
        });
      }
      // 水箱: a flat parapet roof, so the tanks stand on the deck.
      if (rng.f32() < 0.5) {
        const size: [number, number, number] = [
          rng.range(1.3, 2.2),
          rng.range(1.4, 2.6),
          rng.range(1.3, 2.2),
        ];
        const spot = roofSpot(rng, l, d, size);
        push({ kind: 'water_tank', ...spot, base: h, size, variant: 0 });
        if (rng.f32() < 0.3) {
          const size: [number, number, number] = [
            rng.range(1.2, 2.0),
            rng.range(1.2, 2.4),
            rng.range(1.2, 2.0),
          ];
          const spot = roofSpot(rng, l, d, size);
          push({ kind: 'water_tank', ...spot, base: h, size, variant: 0 });
        }
      }
      // 楼梯间: a rooftop stair bulkhead poking above the parapet.
      if (rng.f32() < 0.55) {
        const size: [number, number, number] = [
          rng.range(2.6, 3.8),
          rng.range(2.2, 2.9),
          rng.range(2.2, 3.2),
        ];
        const spot = roofSpot(rng, l, d, size);
        push({ kind: 'stair_box', ...spot, base: h, size, variant: 0 });
      }
      break;
    }
    case 'factory': {
      // 烟囱: one tall stack through the sawtooth, most sheds.
      if (rng.f32() < 0.8) {
        push({
          kind: 'chimney',
          along: rng.f32() < 0.5 ? -l * 0.3 : l * 0.3,
          across: 0,
          base: h + 1.0,
          size: [1.1, 7.0, 1.1],
          variant: 0,
        });
      }
      // 屋面通风口: small vents standing in the valleys between the teeth.
      // The tooth rises from its low edge, so the low edges are the tooth
      // boundaries -- a vent anywhere else would stand inside a slope.
      const valleys = roofValleys(l, SAWTOOTH_PITCH);
      const vents = 2 + Math.floor(rng.f32() * 3);
      for (let i = 0; i < vents; i++) {
        const t = (i + 0.5) / vents;
        const raw = (t - 0.5) * l * 0.8;
        let along = valleys[0];
        for (const valley of valleys) {
          if (Math.abs(valley - raw) < Math.abs(along - raw)) along = valley;
        }
        push({
          kind: 'roof_vent',
          along,
          across: 0,
          base: h,
          size: [0.5, 0.9, 0.5],
          variant: 0,
        });
      }
      break;
    }
    case 'urban_village': {
      // 城中村 facades carry MORE than the old city, not less: every
      // self-built house along a 2-3.5 m lane shows its rent economy.
      const bays = Math.max(1, Math.round(l / 2.0));
      // 雨棚: almost every bay that faces the lane gets a canvas.
      for (let b = 0; b < bays; b++) {
        if (rng.f32() >= 0.65) continue;
        const canvas = rng.f32() < 0.5 ? 1 : 0;
        push({
          kind: 'awning',
          along: bayU(b, bays, l),
          across: face,
          base: AWNING_MOUNT,
          size: [1, 1, 1],
          variant: canvas,
        });
      }
      // 空调外机: one roll per (bay, floor) with a per-building cap.
      let hung = 0;
      for (let floor = 0; floor < floors; floor++) {
        for (let b = 0; b < bays; b++) {
          if (hung >= VILLAGE_AC_CAP) break;
          if (rng.f32() < 0.3) {
            const variant = rng.f32() < rustChance ? 1 : 0;
            push({
              kind: 'ac_unit',
              along: bayU(b, bays, l),
              across: face - AC_DEPTH * 0.5,
              base: floor * 3.0 + 0.3,
              size: [0.75, 0.55, AC_DEPTH],
              variant,
            });
            hung++;
          }
        }
      }
      // 落水管: one per house at a facade end, more often than the old city.
      if (rng.f32() < 0.5) {
        const side = rng.f32() < 0.5 ? 1 : -1;
        const variant = rng.f32() < rustChance ? 1 : 0;
        push({
          kind: 'downspout',
          along: side * (l * 0.5 - 0.15),
          across: face,
          base: 0,
          size: [0.18, h, 0.18],
          variant,
        });
      }
      // 烟囱: a kitchen stove pipe through the parapet.
      if (rng.f32() < 0.35) {
        push({
          kind: 'chimney',
          along: rng.range(-l * 0.3, l * 0.3),
          across: 0,
          base: h - 0.2,
          size: [0.36, 1.5, 0.36],
          variant: 0,
        });
      }
      // 外挂楼梯: a steel stair zigzagging up the facade. Not every house
      // has one, and the ones that do do not all look the same: it hugs a
      // party wall or sits mid-frontage, and it runs on up to the roof deck
      // or stops at the top floor's door.
      //
      // The first roll is the one that decides: nearly half the houses used
      // to carry a stair, every one of them at a facade end and every one of
      // them all the way to the roof, so a lane read as a row of identical
      // stair towers.
      if (floors >= 2 && rng.f32() < STAIR_CHANCE) {
        const side = rng.f32() < 0.5 ? 1 : -1;
        const variant = rng.f32() < rustChance ? 1 : 0;
        const centre = l >= 4.2 && rng.f32() < STAIR_CENTRE_CHANCE;
        const u = centre ? 0 : side * (l * 0.5 - STAIR_HALF - 0.1);
        const flights = rng.f32() < STAIR_TO_ROOF_CHANCE
          ? floors
          : 1 + Math.floor(rng.f32() * (floors - 1));
        const top = flights * dims.floor;
        for (let floor = 0; floor < flights; floor++) {
          push({
            kind: 'external_stair',
            along: u,
            across: face,
            base: floor * dims.floor,
            // The width of the stair and the height its frame reaches: the
            // ground storey's columns are built up to the top of the whole
            // stair, which a single storey cannot know on its own. The last
            // entry says whether no storey sits above this one.
            size: [STAIR_HALF * 2, top, floor === flights - 1 ? 1 : 0],
            variant,
          });
        }
        // Nothing else hangs where the stair lands: an awning or a
        // condenser inside the stair cage is a prop drawn through a prop.
        const half = STAIR_HALF + 0.1;
        for (let i = props.length - 1; i >= 0; i--) {
          const prop = props[i];
          if (prop.kind !== 'awning' && prop.kind !== 'ac_unit') continue;
          if (Math.abs(prop.along - u) < half + prop.size[0] * 0.5) props.splice(i, 1);
        }
      }
      break;
    }
  }
  return props;
}

/**
 * The sawtooth tooth boundaries of a frontage (m, from the frontage's centre).
 *
 * The vents stand in the valleys: the tooth rises from its low edge, so the
 * low edges are the boundaries between the teeth.
 */
export function roofValleys(frontage: number, pitch: number): number[] {
  const count = Math.max(1, Math.round(frontage / pitch));
  const width = frontage / count;
  const valleys: number[] = [];
  for (let i = 0; i <= count; i++) {
    valleys.push(-frontage * 0.5 + i * width);
  }
  return valleys;
}
