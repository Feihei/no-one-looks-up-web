/**
 * Season parameter table (ADR-0004 §6, R3.5).
 *
 * Pure data on purpose, like the Rust `src/world/season.rs`: a season
 * resolves to four numbers (leaf density, foliage colour, sway strength, sway
 * speed) and nothing here touches the renderer, so the table can be asserted
 * headless.
 *
 * The density is a geometry collapse, not an alpha cut. The web trees are
 * opaque meshes with no texture, so `leaf_density` collapses each foliage
 * vertex toward its own cluster centre; at 0 the clusters become points and
 * the bare branch skeleton carries the tree.
 */

/** A season chosen when the walk starts (fixed for the whole run). */
export const Season = {
  Spring: 'Spring',
  Summer: 'Summer',
  Autumn: 'Autumn',
  Winter: 'Winter',
} as const;
export type Season = (typeof Season)[keyof typeof Season];

/** All four, in calendar order. */
export const SEASONS: readonly Season[] = [
  Season.Spring,
  Season.Summer,
  Season.Autumn,
  Season.Winter,
];

/** The default season: summer. */
export const DEFAULT_SEASON: Season = Season.Summer;

/** The four numbers a season resolves to (ADR-0004 §6). */
export interface SeasonParams {
  /** 0 = bare branches, 1 = fully leafed. */
  leafDensity: number;
  /** Foliage hue, sRGB, as ADR-0004 §6 lists it. */
  leafColorSrgb: readonly [number, number, number];
  /** Peak vertex displacement (m) at the crown's outer edge. */
  swayStrength: number;
}

const TABLE: Record<Season, SeasonParams> = {
  [Season.Spring]: {
    leafDensity: 0.7,
    // Fresh new growth: yellow-green.
    leafColorSrgb: [0.6, 0.8, 0.3],
    swayStrength: 0.03,
  },
  [Season.Summer]: {
    leafDensity: 1.0,
    // Dense deep green.
    leafColorSrgb: [0.2, 0.5, 0.2],
    swayStrength: 0.03,
  },
  [Season.Autumn]: {
    leafDensity: 0.6,
    // Gold, falling.
    leafColorSrgb: [0.8, 0.5, 0.1],
    swayStrength: 0.04,
  },
  [Season.Winter]: {
    // 0 = no foliage at all; the branch skeleton carries the tree.
    leafDensity: 0.0,
    // Bare grey-brown.
    leafColorSrgb: [0.5, 0.45, 0.4],
    swayStrength: 0.05,
  },
};

/** The parameters ADR-0004 §6 specifies for this season. */
export function seasonParams(season: Season): SeasonParams {
  return TABLE[season];
}

/** Short name for menus and logs. */
export function seasonLabel(season: Season): string {
  return season;
}

/** The next season in calendar order, wrapping winter back to spring. */
export function nextSeason(season: Season): Season {
  const i = SEASONS.indexOf(season);
  return SEASONS[(i + 1) % SEASONS.length];
}

/** The previous season in calendar order, wrapping spring back to winter. */
export function prevSeason(season: Season): Season {
  const i = SEASONS.indexOf(season);
  return SEASONS[(i - 1 + SEASONS.length) % SEASONS.length];
}

/**
 * Luminance every foliage tint is normalised to, in **linear** space.
 *
 * The shipped silhouette is sRGB (0.030, 0.038, 0.032); the linear luminance
 * is ~0.0028, not 0.036. Using the sRGB numbers directly would make every
 * tree ~17x brighter and turn the silhouettes into lit foliage.
 */
export const SILHOUETTE_LUMINANCE = 0.0028;

/** The shipped silhouette base colour, sRGB. */
export const SILHOUETTE_BASE_COLOR_SRGB: readonly [number, number, number] = [0.03, 0.038, 0.032];

/** How fast the sway oscillates (rad/s of the sine phase). */
export const SWAY_SPEED = 1.1;

/** Spatial frequency of the sway (1/m). */
export const SWAY_PHASE_LEN = 0.9;

/** sRGB transfer function (the exact IEC 61966-2-1 curve). */
export function srgbToLinear(c: number): number {
  const v = Math.min(1, Math.max(0, c));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Foliage tint in **linear** space, normalised so its luminance is 1.0.
 *
 * This is a *multiplier*, not a colour: the material's base colour is already
 * the near-black silhouette and the renderer computes
 * `base = vertexColor * material.color`, so the tint swaps the crown's hue
 * while leaving its value where the design wants it — a shape against the
 * dusk sky, never a lit mid-green tree.
 */
export function foliageTint(params: SeasonParams): [number, number, number] {
  const [r, g, b] = params.leafColorSrgb;
  const linear: [number, number, number] = [
    srgbToLinear(r),
    srgbToLinear(g),
    srgbToLinear(b),
  ];
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  if (luminance <= 1e-6) {
    // A pure black season colour has no hue to preserve.
    return [1, 1, 1];
  }
  return [linear[0] / luminance, linear[1] / luminance, linear[2] / luminance];
}

/** The season's foliage colour at the shipped silhouette luminance. */
export function foliageLinear(params: SeasonParams): [number, number, number] {
  const tint = foliageTint(params);
  return [
    tint[0] * SILHOUETTE_LUMINANCE,
    tint[1] * SILHOUETTE_LUMINANCE,
    tint[2] * SILHOUETTE_LUMINANCE,
  ];
}

/** The `leafDensity` handed to the shader, clamped to the collapse's range. */
export function shaderDensity(params: SeasonParams): number {
  return Math.min(1, Math.max(0, params.leafDensity));
}

/** Sway amplitude in metres, clamped so a mistyped table cannot throw vertices. */
export function shaderSway(params: SeasonParams): number {
  return Math.min(0.25, Math.max(0, params.swayStrength));
}
