/**
 * Procedural roof textures.
 *
 * The roofs used to be one flat colour per style. At a roof's own scale that
 * reads as a sheet of paper: a slope has no rows, ridges or joints to tell
 * the eye how big it is, so it lights evenly and a 1 m shophouse roof looks
 * the same as a 40 m shed. Each roof surface now gets a texture whose pattern
 * is laid out in **metres**, and the city's roof UVs are written in metres
 * too (`src/render/city.ts`), so a tile row is 25 cm on every roof.
 *
 * The textures are drawn near white on purpose. The roof's colour is the
 * vertex tint, a linear reflectance of about 0.03; the map only modulates it,
 * and a map drawn at a mid grey would multiply that by another 0.2.
 *
 * Both textures are drawn on a canvas in the browser, like the facades.
 */

import * as THREE from 'three';

/** The width of a texture tile in metres, so the UVs can be laid out in metres. */
export const ROOF_TILE_METERS = 2;

/** The texture tile's side, in pixels. */
const TILE_PX = 256;

/** The rows of a tile roof per metre: a 25 cm gauge. */
const ROWS_PER_TILE = 8;

/** A small deterministic hash. */
function hash(x: number, y: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** A grey as a CSS colour. */
function grey(value: number, alpha = 1): string {
  const v = Math.round(Math.min(1, Math.max(0, value)) * 255);
  return `rgba(${v},${v},${v},${alpha})`;
}

function canvas(): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const element = document.createElement('canvas');
  element.width = TILE_PX;
  element.height = TILE_PX;
  return [element, element.getContext('2d')];
}

function texture(element: HTMLCanvasElement): THREE.Texture {
  const map = new THREE.CanvasTexture(element);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;
  return map;
}

/**
 * The 瓦 roof: rows of barrel tiles running parallel to the eave.
 *
 * In texture space the rows are horizontal bands (constant v), so the roof
 * UVs put the eave-to-ridge direction on v. Each row is a band of tiles with
 * a soft shadow under its lower edge, each tile is rounded by a gradient
 * across it, and the joints stagger from row to row.
 */
function drawTileRoof(ctx: CanvasRenderingContext2D): void {
  const rowPx = TILE_PX / ROWS_PER_TILE;
  const tilesPerRow = 8;
  const tilePx = TILE_PX / tilesPerRow;

  ctx.fillStyle = grey(0.93);
  ctx.fillRect(0, 0, TILE_PX, TILE_PX);

  for (let row = 0; row < ROWS_PER_TILE; row++) {
    const y = row * rowPx;
    const rowTone = 0.9 + 0.08 * hash(row, 3);
    // The joints stagger by half a tile on alternate rows.
    const stagger = row % 2 === 0 ? 0 : tilePx * 0.5;
    for (let tile = -1; tile <= tilesPerRow; tile++) {
      const x = tile * tilePx + stagger;
      const tone = rowTone * (0.93 + 0.11 * hash(row, tile + 9));
      // The barrel: dark at the joints, light along the crown.
      const barrel = ctx.createLinearGradient(x, 0, x + tilePx, 0);
      barrel.addColorStop(0, grey(tone * 0.74));
      barrel.addColorStop(0.45, grey(tone));
      barrel.addColorStop(1, grey(tone * 0.76));
      ctx.fillStyle = barrel;
      // Each row overlaps the one below it, so it is drawn a little tall.
      ctx.fillRect(x, y, tilePx + 0.5, rowPx + 1);
    }
    // The shadow the row throws on the one below, and its lit upper edge.
    const shadow = ctx.createLinearGradient(0, y + rowPx - 7, 0, y + rowPx + 1);
    shadow.addColorStop(0, 'rgba(0,0,0,0)');
    shadow.addColorStop(1, 'rgba(0,0,0,0.42)');
    ctx.fillStyle = shadow;
    ctx.fillRect(0, y + rowPx - 7, TILE_PX, 8);
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(0, y, TILE_PX, 1.5);
  }

  drawStreaks(ctx, 5, 0.1);
}

/**
 * The standing-seam metal roof of the sawtooth shed.
 *
 * The seams run down the slope, so they are lines of constant u: the roof
 * UVs put the eave-to-ridge direction on v. Each seam is a fold -- a lit
 * edge and the shadow beside it -- and the pans between them carry the rust
 * streaks the rain leaves.
 */
function drawSeamRoof(ctx: CanvasRenderingContext2D): void {
  const seams = 4;
  const seamPx = TILE_PX / seams;

  ctx.fillStyle = grey(0.92);
  ctx.fillRect(0, 0, TILE_PX, TILE_PX);

  // A faint banding across the pans: sheet metal is never one flat tone.
  for (let y = 0; y < TILE_PX; y += 4) {
    ctx.fillStyle = grey(0.92, 0.25 + 0.12 * hash(y, 1));
    ctx.fillRect(0, y, TILE_PX, 4);
  }

  for (let seam = 0; seam < seams; seam++) {
    const x = seam * seamPx;
    // The fold's shadowed side, then its lit crest.
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x, 0, 3, TILE_PX);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(x + 3, 0, 2, TILE_PX);
  }

  drawStreaks(ctx, 7, 0.14);
}

/** A few soft vertical weathering streaks, running down the slope. */
function drawStreaks(ctx: CanvasRenderingContext2D, count: number, alpha: number): void {
  for (let i = 0; i < count; i++) {
    const x = hash(i, 21) * TILE_PX;
    const top = hash(i, 22) * TILE_PX * 0.6;
    const length = TILE_PX * (0.3 + 0.5 * hash(i, 23));
    const streak = ctx.createLinearGradient(0, top, 0, top + length);
    streak.addColorStop(0, `rgba(0,0,0,${alpha})`);
    streak.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = streak;
    ctx.fillRect(x, top, 2 + hash(i, 24) * 5, length);
  }
}

let tileMap: THREE.Texture | null = null;
let seamMap: THREE.Texture | null = null;

/** The texture of a tiled slope, built once. */
export function roofTileTexture(): THREE.Texture {
  if (!tileMap) {
    const [element, ctx] = canvas();
    if (ctx) drawTileRoof(ctx);
    tileMap = texture(element);
  }
  return tileMap;
}

/** The texture of a seamed metal slope, built once. */
export function roofSeamTexture(): THREE.Texture {
  if (!seamMap) {
    const [element, ctx] = canvas();
    if (ctx) drawSeamRoof(ctx);
    seamMap = texture(element);
  }
  return seamMap;
}
