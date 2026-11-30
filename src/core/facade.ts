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
 */
export const WALL_TINT: Record<FacadeStyle, [number, number, number]> = {
  old_city: [0.34, 0.25, 0.18],
  urban_village: [0.38, 0.33, 0.26],
  apartment: [0.27, 0.27, 0.31],
  factory: [0.23, 0.18, 0.17],
};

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
