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

/** The share of a lit pane's colour that its albedo keeps. */
const LIT_ALBEDO_SHARE = 0.34;

/** One lamp behind a window: a colour temperature and the sRGB it reads as. */
export interface LampColor {
  /**
   * The nominal colour temperature in kelvin, or 0 for the blue flicker of
   * a television set.
   */
  readonly kelvin: number;
  /** The colour, in sRGB, with its brightest channel at 1. */
  readonly color: readonly [number, number, number];
}

/**
 * The lamps a lit window can be hiding, from the tungsten bulb to the
 * television.
 *
 * One colour for every window is the one thing that gives a procedural
 * facade away: a street where every room is lit the same yellow reads as a
 * texture, because real rooms are lit by whatever their occupant bought --
 * tungsten, a fluorescent tube, a white LED, a screen. Each colour is
 * normalised to its brightest channel, so the temperature and the brightness
 * are two independent draws.
 */
export const LAMP_COLORS: readonly LampColor[] = [
  { kelvin: 2700, color: [1.0, 0.72, 0.38] },
  { kelvin: 3200, color: [1.0, 0.8, 0.55] },
  { kelvin: 4500, color: [1.0, 0.91, 0.8] },
  { kelvin: 6500, color: [0.9, 0.94, 1.0] },
  { kelvin: 0, color: [0.55, 0.74, 1.0] },
];

/** The index of the television in `LAMP_COLORS`. */
export const TV_LAMP = 4;

/**
 * How often each lamp lights a window of a style, in the order of
 * `LAMP_COLORS`.
 *
 * Homes are mostly tungsten-warm, and the newer the building the more cool
 * white creeps in; a workshop is lit by tubes and mercury lamps, so the
 * factory is the one style whose windows are mostly cool.
 */
export const LAMP_MIX: Record<FacadeStyle, readonly number[]> = {
  old_city: [0.52, 0.22, 0.15, 0.09, 0.02],
  urban_village: [0.42, 0.2, 0.21, 0.11, 0.06],
  apartment: [0.36, 0.22, 0.22, 0.15, 0.05],
  factory: [0.12, 0.1, 0.42, 0.36, 0],
};

/**
 * The lamp behind a lit window of a style, drawn by a roll in [0, 1).
 *
 * The roll is the style's own, so the same roll lights a shophouse warm and
 * a workshop cool.
 */
export function lampOf(style: FacadeStyle, roll: number): LampColor {
  const mix = LAMP_MIX[style];
  let threshold = 0;
  for (let i = 0; i < mix.length; i++) {
    threshold += mix[i];
    if (roll < threshold) return LAMP_COLORS[i];
  }
  return LAMP_COLORS[LAMP_COLORS.length - 1];
}

/**
 * The albedo of a lit pane: its lamp's colour, dimmed to the lit pane's
 * floor. The emissive map carries the glow; the albedo keeps the pane from
 * reading as a hole.
 */
export function litAlbedo(color: readonly [number, number, number]): [number, number, number] {
  return [color[0] * LIT_ALBEDO_SHARE, color[1] * LIT_ALBEDO_SHARE, color[2] * LIT_ALBEDO_SHARE];
}

/** How much of the light behind a window reaches the street. */
export interface PaneLight {
  /** The lamp in the room. */
  readonly lamp: LampColor;
  /**
   * How bright the pane glows, from 0 to 1: a bare bulb, a lamp behind a
   * curtain and a screen across the room do not read the same.
   */
  readonly level: number;
}

/** The share of a style's windows that are lit from inside, before wear. */
export const LIT_SHARE: Record<FacadeStyle, number> = {
  old_city: 0.42,
  urban_village: 0.46,
  apartment: 0.34,
  factory: 0.16,
};

/**
 * The share of a lit room's panes that are really lit.
 *
 * Below 1 on purpose: a wardrobe, a curtain or a partition leaves one pane
 * of a window dark while the room behind it is on, and a window whose panes
 * all switch together is one of the tells of a lit-window texture.
 */
export const LIT_PANE_SHARE = 0.84;

/** The share of lit rooms behind a curtain. */
const CURTAIN_SHARE = 0.2;

/** A small deterministic hash, so the same window is always lit the same. */
function paneHash(x: number, y: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/**
 * What lights one pane of a window, or null when the pane is dark.
 *
 * The window is addressed by its cell in the texture tile -- bay, floor and
 * pane -- and nothing else, so the albedo and the emissive maps, which are
 * drawn separately, agree on every pane. They used to decide lit-ness on
 * their own, and on a worn tile the albedo lit more panes than the emissive
 * did: windows that read as lit without glowing.
 *
 * One window is one room: its panes share a lamp and a brightness, and only
 * some of them show it.
 */
export function litPane(
  style: FacadeStyle,
  wear: number,
  bay: number,
  floor: number,
  pane: number,
): PaneLight | null {
  // The room is on or off: one draw for the whole window.
  if (paneHash(bay * 13 + floor * 5, floor * 11 + 3) >= LIT_SHARE[style] * (1 - 0.35 * wear)) return null;
  // Some of its panes face a dark corner of the room.
  if (paneHash(bay * 31 + floor, pane * 17 + 5) >= LIT_PANE_SHARE) return null;
  const lamp = lampOf(style, paneHash(bay * 7 + floor, floor * 3 + 11));
  const room = 0.74 + 0.26 * paneHash(bay + floor * 2, floor * 5 + 1);
  const paneLevel = 0.9 + 0.1 * paneHash(bay * 3, pane + floor);
  const curtain = paneHash(bay * 17 + floor * 3, floor * 7 + 13) < CURTAIN_SHARE ? 0.55 : 1;
  // A screen is the dimmest light in a room, and the only blue one: at full
  // brightness a row of them turned the facades into a wall of blue tiles.
  const screen = lamp.kelvin === 0 ? 0.55 : 1;
  return { lamp, level: room * paneLevel * curtain * screen };
}

/**
 * An sRGB colour as the linear reflectance the renderer multiplies with.
 *
 * The palette above is written in sRGB, because that is what a colour
 * picked by eye is; a vertex colour is handed to the shader as it stands,
 * which means linear. Comparing the two without this conversion is how the
 * roofs once ended up three times brighter than their own walls while the
 * test that was meant to catch it passed.
 */
export function srgbToLinear(color: readonly [number, number, number]): [number, number, number] {
  const channel = (c: number): number =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return [channel(color[0]), channel(color[1]), channel(color[2])];
}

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
