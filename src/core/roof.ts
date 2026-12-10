/**
 * Roof profiles: the shape that sits on top of a building.
 *
 * Port of the Rust `src/world/roof.rs` (R3.11 step 11.3). One profile per
 * facade style:
 *
 * | Style | Roof | Why |
 * |---|---|---|
 * | 老城 | 双坡 gable | ADR-0001: "低矮坡屋顶"; a ridge along the street keeps the skyline a clean band and the gable ends face the side streets |
 * | 旧公寓 | 女儿墙 parapet ring | the 1980s slab's flat top with a low wall is its whole identity from below |
 * | 旧厂房 | 锯齿 sawtooth | ADR-0001: "高耸体量"; teeth repeating along the frontage cut the silhouette into the zigzag that reads as a factory |
 * | 城中村 | 女儿墙 parapet ring | the self-built flat deck behind a low lean-over wall |
 *
 * # The roofs are dark, on purpose
 *
 * A roof as bright as its wall would merge the two and the building would
 * lose its top, so every style's roof tint stays below its own wall tint
 * (`roof_tint_is_darker_than_its_wall` pins that).
 *
 * The Rust build carries the roof tint as an absolute colour per style; this
 * build keeps its own dark dusk base and borrows only the Rust *hue* (each
 * style's tint normalised to its brightest channel), so the four roofs read
 * apart at dusk without any of them turning into a lit surface.
 *
 * # Roofs are unit-shaped, not built per building
 *
 * Like the Rust build, one gable and one sawtooth tooth serve the whole city
 * and are scaled per instance. The one place that bites is the parapet, whose
 * wall thickness must stay ~0.25 m absolute -- a baked ring would scale with
 * the building and end up metres thick on a 40 m slab -- so the parapet is
 * four thin walls instead of a baked ring.
 */

import { type FacadeStyle, GLASS_TINT, WALL_TINT, srgbToLinear } from './facade';

/** How a style's roof is built. */
export type RoofKind = 'gable' | 'parapet' | 'sawtooth';

/** The roof of one style. */
export interface RoofProfile {
  readonly kind: RoofKind;
  /** Rise above the wall top (m), before the per-variant jitter. */
  readonly rise: number;
  /** Sawtooth pitch along the frontage (m); unused by the other kinds. */
  readonly pitch: number;
}

/** The gable's eave overhang, as a fraction of the depth, on each side. */
export const GABLE_EAVE = 0.06;

/**
 * How far the slopes run past the gable wall at each end (m).
 *
 * The bargeboard hangs on the outside of the gable wall, so the roof has to
 * reach past the wall for it. It is an absolute length on purpose: a share
 * of the frontage would be a metre deep on a long shophouse.
 */
export const GABLE_END_OVERHANG = 0.12;

/** The width of the bargeboard band along the roof's edge on a gable end (m). */
export const BARGE_WIDTH = 0.2;

/** The width of the ridge cap along the ridge (m). */
export const RIDGE_CAP = 0.3;

/** The parapet ring's wall thickness (m). */
export const PARAPET_WALL = 0.25;

/** Sawtooth pitch along the frontage (m). A 42-48 m factory gets 7-8 teeth. */
export const SAWTOOTH_PITCH = 6.0;

const PROFILES: Record<FacadeStyle, RoofProfile> = {
  // A 1.1 m rise on a 4-6 m shophouse is the classic 双坡 proportion.
  old_city: { kind: 'gable', rise: 1.1, pitch: 0 },
  apartment: { kind: 'parapet', rise: 0.9, pitch: 0 },
  // 2.2 m teeth over a 24 m shed: tall enough to cut the skyline from
  // across a 10 m street at the 22.55 degree minimum pitch.
  factory: { kind: 'sawtooth', rise: 2.2, pitch: SAWTOOTH_PITCH },
  // A 0.55 m parapet is the low wall a resident can lean over to rig a wire
  // across the lane.
  urban_village: { kind: 'parapet', rise: 0.55, pitch: 0 },
};

/** The roof profile of a facade style. */
export function roofProfile(style: FacadeStyle): RoofProfile {
  return PROFILES[style];
}

/**
 * The rise of one building, jittered by its facade variant.
 *
 * A street of identical shophouses must not end on one shared ridge height,
 * so the two variants sit either side of the nominal rise.
 */
export function roofRise(profile: RoofProfile, variant: number): number {
  return variant === 0 ? profile.rise * 0.9 : profile.rise * 1.15;
}

/**
 * The sawtooth teeth along a frontage, tiling it exactly.
 *
 * The count is the nearest whole number of pitches and the width absorbs the
 * remainder, so the teeth always cover the frontage edge to edge -- a fixed
 * pitch would leave a gap at one end that reads as a missing tooth from the
 * street.
 */
export function roofTeeth(
  profile: RoofProfile,
  frontage: number,
): { count: number; width: number } {
  if (profile.pitch <= 0) return { count: 0, width: 0 };
  const count = Math.max(1, Math.round(frontage / profile.pitch));
  return { count, width: frontage / count };
}

/**
 * The roofs are **linear reflectances**, like every vertex colour.
 *
 * They are written as a share of the style's own wall, converted to linear
 * first. The roofs used to carry one shared base of 0.165, picked beside the
 * walls' sRGB 0.25 -- which is really a reflectance of 0.05, so every roof was
 * three times brighter than its own wall. Since a slope also faces the whole
 * sky, the roofs came out as bright as the sky itself (measured: 1.05 of the
 * sky's luminance) and read as white sheets lying on a silhouette.
 */
const ROOF_HUE: Record<FacadeStyle, [number, number, number]> = {
  old_city: [1.0, 0.867, 0.733],
  apartment: [0.955, 0.955, 1.0],
  factory: [0.917, 0.917, 1.0],
  urban_village: [1.0, 0.933, 0.867],
};

/**
 * How bright each style's roof is against its own wall.
 *
 * Every value is below 1: a roof as bright as its wall merges the two and the
 * building loses its top. The apartment slab keeps the lightest roof and the
 * factory shed the darkest.
 */
const ROOF_LEVEL: Record<FacadeStyle, number> = {
  old_city: 0.8,
  apartment: 0.9,
  factory: 0.7,
  urban_village: 0.8,
};

/** The roof tint of a style, before the per-building tint is applied. */
export function roofTint(style: FacadeStyle): [number, number, number] {
  const wall = srgbToLinear(WALL_TINT[style]);
  const hue = ROOF_HUE[style];
  const level = ROOF_LEVEL[style];
  return [wall[0] * level * hue[0], wall[1] * level * hue[1], wall[2] * level * hue[2]];
}
/**
 * The tint of a flat deck inside a parapet ring.
 *
 * The deck is the one roof surface a walker never sees from below, and the
 * ring around it is wall: the deck stays a shade darker than the slopes, so
 * the ring keeps a floor to stand on when the view does reach down onto it.
 */
export function deckTint(style: FacadeStyle): [number, number, number] {
  const roof = roofTint(style);
  return [roof[0] * 0.8, roof[1] * 0.8, roof[2] * 0.8];
}

/**
 * The tint of a parapet ring: the facade wall carried up past the roofline,
 * a little darker than the wall for the weather it takes.
 *
 * A ring painted in the roof tint draws a dark band across the top of every
 * building, which is not what a 女儿墙 is: it is the same plaster as the
 * wall, continuing.
 */
export function parapetTint(style: FacadeStyle): [number, number, number] {
  const wall = srgbToLinear(WALL_TINT[style]);
  return [wall[0] * 0.8, wall[1] * 0.8, wall[2] * 0.8];
}

/**
 * The tint of the sawtooth's glazed face: a dark glass, like an unlit window.
 */
export function skylightTint(): [number, number, number] {
  const glass = srgbToLinear(GLASS_TINT);
  return [glass[0] * 2.2, glass[1] * 2.2, glass[2] * 2.2];
}

/** The luminance of a colour, with the usual sRGB weights. */
export function luminance(color: readonly [number, number, number]): number {
  return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

/** The wall tint of a style, for the roof-versus-wall comparison. */
export { WALL_TINT };
