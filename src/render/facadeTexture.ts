/**
 * Procedural facade textures.
 *
 * The Bevy build bakes the facade atlases offline (a whole PBR pipeline with
 * surface maps); the web build draws them at runtime on a canvas. The rhythm
 * is the same: one tile holds four bays by four floors, so the window
 * pattern repeats every fourth bay and the eye reads variation instead of a
 * wallpaper.
 *
 * The window geometry comes from the Rust build's per-style table: the window
 * width as a fraction of the bay, its vertical band inside the floor, the
 * number of panes and the share of blank bays.
 *
 * Which panes are lit, by what lamp and how brightly is decided in
 * `src/core/facade.ts` (`litPane`), once for both maps: the albedo and the
 * emissive tile are drawn in separate passes and have to agree pane by pane.
 */

import * as THREE from 'three';

import {
  GLASS_TINT,
  type FacadeStyle,
  WALL_TINT,
  litAlbedo,
  litPane,
} from '../core/facade';

/** Bays per texture tile. */
export const BAYS_PER_TILE = 4;
/** Floors per texture tile. */
export const FLOORS_PER_TILE = 4;

/** Texture wear variants per style: fresh, weathered, worn. */
export const WEAR_VARIANTS = 3;

const TILE_PX = 512;
const BAY_PX = TILE_PX / BAYS_PER_TILE;
const FLOOR_PX = TILE_PX / FLOORS_PER_TILE;

interface WindowSpec {
  /** Window width / bay width. */
  width: number;
  /** Window top, from the floor band's ceiling (the tile's v = 0). */
  top: number;
  /** Window bottom, from the floor band's ceiling. */
  bottom: number;
  /** Vertical panes. */
  panes: number;
  /** Fraction of bays with no window. */
  blank: number;
}

const WINDOWS: Record<FacadeStyle, WindowSpec> = {
  old_city: { width: 0.45, top: 0.25, bottom: 0.7, panes: 2, blank: 0.22 },
  urban_village: { width: 0.42, top: 0.28, bottom: 0.74, panes: 2, blank: 0.3 },
  apartment: { width: 0.66, top: 0.25, bottom: 0.75, panes: 3, blank: 0.1 },
  factory: { width: 0.88, top: 0.3, bottom: 0.735, panes: 9, blank: 0.04 },
};

/** The wall colour of each style, in sRGB. */
const WALL = WALL_TINT;

/** The dark glass of an unlit window, in sRGB. */
const GLASS = GLASS_TINT;

/** A small deterministic hash, so the same style always looks the same. */
function hash2(x: number, y: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

function rgb(color: readonly [number, number, number], alpha = 1): string {
  const r = Math.round(Math.min(1, color[0]) * 255);
  const g = Math.round(Math.min(1, color[1]) * 255);
  const b = Math.round(Math.min(1, color[2]) * 255);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** A colour scaled by a brightness, clamped to what a canvas can hold. */
function scaled(color: readonly [number, number, number], level: number): [number, number, number] {
  return [Math.min(1, color[0] * level), Math.min(1, color[1] * level), Math.min(1, color[2] * level)];
}

/** The rectangle of one pane of a window, in texture pixels. */
function paneRect(
  spec: WindowSpec,
  bay: number,
  floor: number,
  pane: number,
): { x: number; y: number; w: number; h: number } {
  const w = BAY_PX * spec.width;
  const h = FLOOR_PX * (spec.bottom - spec.top);
  const paneW = w / spec.panes;
  return {
    x: bay * BAY_PX + (BAY_PX - w) * 0.5 + pane * paneW + 1,
    y: floor * FLOOR_PX + FLOOR_PX * spec.top + 1,
    w: paneW - 2,
    h: h - 2,
  };
}

/** Whether a bay of a floor has a window at all. */
function hasWindow(spec: WindowSpec, bay: number, floor: number): boolean {
  return hash2(bay * 4 + floor, floor * 7 + bay) >= spec.blank;
}

/**
 * A patch of bare plaster, in tile UVs, that no window opening reaches: the
 * corner margin between the tile edge and the first window's reveal, shrunk
 * to half its width for safety. Geometry that shares the facade material but
 * is not a wall — the gable's bargeboard band — samples this patch. The
 * emissive map is black there; any UV that crosses a lit pane glows through
 * the geometry however dark its vertex tint, which once dotted the rake
 * edges with warm specks. `paneRects` and `city.test.ts` hold the patch
 * clear of every opening.
 */
export function plasterPatch(style: FacadeStyle): { u: number; v: number; size: number } {
  const spec = WINDOWS[style];
  const reveal = 2; // the dark frame drawn around each opening
  const marginX = (BAY_PX * (1 - spec.width)) / 2 - reveal - 2;
  const marginY = Math.min(FLOOR_PX * spec.top, FLOOR_PX * (1 - spec.bottom)) - reveal - 2;
  const side = Math.max(Math.min(marginX, marginY) * 0.5, 2);
  return { u: (side * 0.5) / TILE_PX, v: 1 - side / TILE_PX, size: side / TILE_PX };
}

/**
 * Every window opening of a style, its reveal frame included, in tile UVs.
 * The canvas uploads flipped, so v runs from the canvas bottom up; a rect at
 * canvas rows [y, y + h] spans v ∈ [1 − (y + h)/TILE_PX, 1 − y/TILE_PX].
 */
export function paneRects(style: FacadeStyle): { u: number; v: number; w: number; h: number }[] {
  const spec = WINDOWS[style];
  const panes: { u: number; v: number; w: number; h: number }[] = [];
  for (let bay = 0; bay < BAYS_PER_TILE; bay++) {
    for (let floor = 0; floor < FLOORS_PER_TILE; floor++) {
      const w = BAY_PX * spec.width;
      const h = FLOOR_PX * (spec.bottom - spec.top);
      const x = bay * BAY_PX + (BAY_PX - w) * 0.5 - 2;
      const y = floor * FLOOR_PX + FLOOR_PX * spec.top - 2;
      panes.push({
        u: x / TILE_PX,
        v: 1 - (y + h + 4) / TILE_PX,
        w: (w + 4) / TILE_PX,
        h: (h + 4) / TILE_PX,
      });
    }
  }
  return panes;
}

/**
 * Draws one facade tile: the wall, the window bands and their panes.
 *
 * The tile is laid out with the floor band's ceiling at the top of the cell,
 * so the texture's v axis runs down the facade.
 *
 * `emissive` switches to the emissive pass: a black background with only the
 * lit panes painted, so the dusk walls stay silhouette-dark while the lit
 * windows glow on their own.
 *
 * `wear` (0-1) weathers the tile: the wall darkens, the grime deepens and the
 * lit fraction drops, so a block does not read as one sticker repeated.
 */
function drawTile(
  ctx: CanvasRenderingContext2D,
  style: FacadeStyle,
  emissive = false,
  wear = 0,
): void {
  const spec = WINDOWS[style];
  const wall = WALL[style];
  const dim = 1 - 0.12 * wear;

  ctx.fillStyle = emissive ? '#000000' : rgb([wall[0] * dim, wall[1] * dim, wall[2] * dim]);
  ctx.fillRect(0, 0, TILE_PX, TILE_PX);

  if (emissive) {
    for (let bay = 0; bay < BAYS_PER_TILE; bay++) {
      for (let floor = 0; floor < FLOORS_PER_TILE; floor++) {
        if (!hasWindow(spec, bay, floor)) continue;
        for (let pane = 0; pane < spec.panes; pane++) {
          const light = litPane(style, wear, bay, floor, pane);
          if (!light) continue;
          const { x, y, w, h } = paneRect(spec, bay, floor, pane);
          // The room is brighter towards its ceiling: a flat pane reads as
          // a sticker, a gradient as a volume behind the glass.
          const glow = ctx.createLinearGradient(0, y, 0, y + h);
          glow.addColorStop(0, rgb(scaled(light.lamp.color, light.level)));
          glow.addColorStop(1, rgb(scaled(light.lamp.color, light.level * 0.78)));
          ctx.fillStyle = glow;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
    return;
  }

  // A soft vertical grime gradient: the wall is darker at the ground. Worn
  // tiles soak the gradient deeper.
  const grimeAlpha = 1 + 0.8 * wear;
  const grime = ctx.createLinearGradient(0, 0, 0, TILE_PX);
  grime.addColorStop(0, `rgba(0,0,0,${(0.16 * grimeAlpha).toFixed(3)})`);
  grime.addColorStop(0.5, 'rgba(0,0,0,0.0)');
  grime.addColorStop(1, `rgba(0,0,0,${(0.18 * grimeAlpha).toFixed(3)})`);
  ctx.fillStyle = grime;
  ctx.fillRect(0, 0, TILE_PX, TILE_PX);

  for (let bay = 0; bay < BAYS_PER_TILE; bay++) {
    for (let floor = 0; floor < FLOORS_PER_TILE; floor++) {
      if (!hasWindow(spec, bay, floor)) continue;

      const w = BAY_PX * spec.width;
      const h = FLOOR_PX * (spec.bottom - spec.top);
      const wx = bay * BAY_PX + (BAY_PX - w) * 0.5;
      const wy = floor * FLOOR_PX + FLOOR_PX * spec.top;

      // The reveal: a darker frame around the opening.
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(wx - 2, wy - 2, w + 4, h + 4);

      ctx.fillStyle = rgb(GLASS);
      ctx.fillRect(wx, wy, w, h);

      // The panes, some of them lit -- the same ones the emissive map glows.
      const paneW = w / spec.panes;
      for (let p = 0; p < spec.panes; p++) {
        const light = litPane(style, wear, bay, floor, p);
        if (light) {
          const { x, y, w: pw, h: ph } = paneRect(spec, bay, floor, p);
          ctx.fillStyle = rgb(scaled(litAlbedo(light.lamp.color), light.level), 0.92);
          ctx.fillRect(x, y, pw, ph);
        }
        // The mullion between the panes.
        ctx.fillStyle = rgb(wall, 0.9);
        ctx.fillRect(wx + p * paneW, wy, 1.5, h);
      }
      // The sill.
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(wx - 1, wy + h, w + 2, 2);
    }
  }
}

/** The facade textures of a style: the albedo map and the lit-window emissive map. */
export interface FacadeMaps {
  map: THREE.Texture;
  emissiveMap: THREE.Texture;
}

/** Builds a canvas-backed texture with the tile drawn on it. */
function canvasTexture(style: FacadeStyle, emissive: boolean, wear: number): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = TILE_PX;
  canvas.height = TILE_PX;
  const ctx = canvas.getContext('2d');
  if (ctx) drawTile(ctx, style, emissive, wear);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** The facade textures of a style, ready to be used as map and emissiveMap. */
export function facadeTexture(style: FacadeStyle, wear = 0): FacadeMaps {
  return {
    map: canvasTexture(style, false, wear),
    emissiveMap: canvasTexture(style, true, wear),
  };
}
