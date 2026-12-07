/**
 * Facade style table (extract of the Rust `src/world/facade.rs`).
 *
 * The style decides the bay pitch and the floor height — the two numbers the
 * facade shader divides by, so they decide both the window rhythm and the
 * texel density. The bay also drives `snapToBay`: a facade that ends mid-bay
 * cuts a window in half at the corner, which is the one artifact this
 * approach cannot hide.
 */

import { BlockType } from './layoutGraph';

/** Facade style of a block type. */
export type FacadeStyle = 'old_city' | 'apartment' | 'factory' | 'urban_village';

/** Number of baked facade variants per style. */
export const VARIANT_COUNT = 2;

/** Bay pitch and floor height, in metres. */
export interface FacadeDims {
  /** Width of one structural bay. */
  bay: number;
  /** Height of one floor. */
  floor: number;
}

const STYLE_OF_BLOCK: Partial<Record<BlockType, FacadeStyle>> = {
  [BlockType.OldCity]: 'old_city',
  [BlockType.Apartment]: 'apartment',
  [BlockType.Factory]: 'factory',
  [BlockType.UrbanVillage]: 'urban_village',
};

/**
 * The wall colour of each style, in sRGB.
 *
 * It lives here, not in the texture module, because the roof tints are
 * measured against it: a roof as bright as its wall would merge the two and
 * the building would lose its top (`src/core/roof.ts`).
 *
 * # The walls are dusk-dark on purpose
 *
 * These are *reflectances*, and the dusk sky is the only light that reaches
 * them, so the number decides how much of the building survives as a shape
 * against the sky. The first pass used mid-brown values (0.34 / 0.25 / 0.18
 * for the old city), which is what a wall looks like in daylight: under the
 * golden-hour key the facades came out as a lit brown wash and the skyline
 * stopped reading as a silhouette.
 *
 * The palette now keeps about 57% of the reflectance it had, so the
 * buildings stay a dark mass and the *lit windows* carry the brightness --
 * that is the whole point of the dusk look. The tints also lost some of their
 * saturation: the wall's own colour multiplied with the warm key light gave
 * a double-saturated brown, and a neutral-ish wall lets the light alone
 * decide the hue.
 */
export const WALL_TINT: Record<FacadeStyle, [number, number, number]> = {
  old_city: [0.25, 0.19, 0.145],
  urban_village: [0.28, 0.25, 0.21],
  apartment: [0.2, 0.2, 0.225],
  factory: [0.17, 0.14, 0.135],
};

/**
 * The dark glass of an unlit window, in sRGB.
 *
 * It has to stay well below the wall: an unlit window is a hole in the
 * facade, and if the glass were brighter than the wall it would read as a
 * lit one.
 */
export const GLASS_TINT: [number, number, number] = [0.04, 0.05, 0.08];

/** The warm light of a lit window, in sRGB. */
export const LIT_TINT: [number, number, number] = [0.95, 0.72, 0.38];

/**
 * The albedo of a lit pane, a dimmed `LIT_TINT`: the pane's glow is carried
 * by the emissive map, so the albedo only keeps the pane from reading as a
 * hole.
 */
export const LIT_ALBEDO_TINT: [number, number, number] = [0.32, 0.25, 0.15];

const DIMS: Record<FacadeStyle, FacadeDims> = {
  // 2.0 m bays: a 0.9 m casement with a 1.1 m pier, the rhythm of a shophouse
  // row. 4-6 m modules snap to 4.0 or 6.0 m (2 or 3 bays).
  old_city: { bay: 2.0, floor: 3.0 },
  // 3.3 m bays: a 2.2 m three-pane window, the standard 1980s slab.
  apartment: { bay: 3.3, floor: 3.0 },
  // 6 m bays: one structural bay of a sawtooth shed.
  factory: { bay: 6.0, floor: 6.0 },
  // Same rhythm as the old city: self-built houses sit on the same 2.0 m bay /
  // 3.0 m floor grid, only their wall pattern differs.
  urban_village: { bay: 2.0, floor: 3.0 },
};

/** The facade style of a block type, or null for walkable blocks. */
export function facadeStyleOf(kind: BlockType): FacadeStyle | null {
  return STYLE_OF_BLOCK[kind] ?? null;
}

/** The bay pitch and floor height of a style. */
export function facadeDims(style: FacadeStyle): FacadeDims {
  return DIMS[style];
}

/** Snaps a length to a whole number of bays. */
export function snapToBay(value: number, bay: number): number {
  return Math.max(1, Math.round(value / bay)) * bay;
}

/**
 * The facade variant of a building, derived from its position.
 *
 * 0.37 m of quantisation, so tiny float differences within one building's own
 * footprint cannot flip the variant.
 */
export function facadeVariant(x: number, z: number): number {
  const qx = Math.floor(x * 2.7);
  const qz = Math.floor(z * 2.7);
  const mixed = (Math.imul(qx, 0x9e3779b1) ^ Math.imul(qz, 0x85ebca77)) >>> 0;
  return (mixed >>> 13) % VARIANT_COUNT;
}
