/**
 * The leaf texture: a small atlas of sprigs, drawn on a canvas.
 *
 * The Bevy build ships glTF trees whose leaves are alpha-masked cards. The web
 * build grows its own skeletons, so it needs its own leaf art: a 2x2 atlas of
 * sprigs, each one a clump of small pointed leaves with a ragged edge. The
 * material cuts the transparent pixels away (alpha test, not blending), so
 * the crown stays a cheap alpha-tested mesh and the sky shows through the
 * gaps between the leaves.
 *
 * The art is drawn in white and tinted by the material, so one atlas serves
 * every season.
 */

import * as THREE from 'three';

/** The size of one sprig cell, in pixels. */
const CELL = 128;

/** The atlas is 2x2 sprigs. */
const ATLAS = CELL * 2;

/** A small deterministic PRNG, so the atlas is the same every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Draws one pointed leaf, its tip at `len` along the local y axis. */
function drawLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  width: number,
  angle: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(width * 0.5, len * 0.35, 0, len);
  ctx.quadraticCurveTo(-width * 0.5, len * 0.35, 0, 0);
  ctx.fill();
  ctx.restore();
}

/** Draws one sprig: a clump of leaves filling the cell. */
function drawSprig(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  random: () => number,
): void {
  const cx = ox + CELL * 0.5;
  const cy = oy + CELL * 0.5;

  // A solid core keeps the middle of the mass from being see-through.
  ctx.beginPath();
  ctx.arc(cx, cy, CELL * 0.24, 0, Math.PI * 2);
  ctx.fill();

  // Short, overlapping leaves around the core: the outline is what the eye
  // reads, so it has to be ragged, and the inside has to be solid.
  const leaves = 46;
  for (let i = 0; i < leaves; i++) {
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * CELL * 0.38;
    const len = CELL * (0.1 + random() * 0.09);
    const width = len * (0.55 + random() * 0.25);
    drawLeaf(
      ctx,
      cx + Math.cos(angle) * distance,
      cy + Math.sin(angle) * distance,
      len,
      width,
      angle + Math.PI * 0.5 + (random() - 0.5) * 1.6,
    );
  }
}

let cached: THREE.Texture | null = null;

/** The leaf atlas, drawn once and shared by every tree. */
export function leafAtlas(): THREE.Texture {
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  canvas.height = ATLAS;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas for the leaf atlas');
  ctx.clearRect(0, 0, ATLAS, ATLAS);
  ctx.fillStyle = '#ffffff';
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * CELL;
    const oy = Math.floor(cell / 2) * CELL;
    drawSprig(ctx, ox, oy, mulberry32(0x1eaf0000 + cell));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // No mipmaps: the atlas cells would bleed into each other as the crown
  // shrinks on screen.
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cached = texture;
  return texture;
}
