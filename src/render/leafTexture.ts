/**
 * The leaf texture: the atlas of sprigs, uploaded from the baked masks.
 *
 * The art itself is baked in `src/core/leafMask` (pure data), so nothing here
 * touches a canvas. This module only wraps the mask and its mip chain into the
 * `THREE.DataTexture` the material samples.
 *
 * The mip chain is hand-built (see `atlasMips`): its fractional alpha is what
 * makes distant crowns translucent under alpha-to-coverage. Each level starts
 * as a plain average of the coverage mask, then is thickened with distance so a
 * far crown reads as a silhouette instead of a pale screen door.
 *
 * The material writes coverage through alpha-to-coverage (not blending), so
 * the crown stays a cheap alpha-tested mesh and the sky shows through the gaps
 * between the leaves. The art is coverage only and tinted by the material, so
 * one atlas serves every season.
 */

import * as THREE from 'three';

import { atlasMips } from '../core/leafMask';

let cached: THREE.Texture | null = null;

/** One mask level as the RGBA bytes a `DataTexture` mip wants. */
function levelData(
  alpha: Uint8Array,
): Uint8Array {
  const texels = alpha.length;
  const data = new Uint8Array(texels * 4);
  for (let index = 0; index < texels; index++) {
    // White RGB, coverage in alpha: the material's colour tints the leaf.
    data[index * 4] = 255;
    data[index * 4 + 1] = 255;
    data[index * 4 + 2] = 255;
    data[index * 4 + 3] = alpha[index];
  }
  return data;
}

/** The leaf atlas, baked once and shared by every tree. */
export function leafAtlas(): THREE.Texture {
  if (cached) return cached;
  const levels = atlasMips();
  const base = levels[0];
  const texture = new THREE.DataTexture(
    levelData(base.alpha),
    base.width,
    base.height,
    THREE.RGBAFormat,
  );
  texture.colorSpace = THREE.SRGBColorSpace;
  // Every level after the base is supplied by hand: `mipmaps[0]` is level 0.
  texture.mipmaps = levels.map((level) => ({
    data: levelData(level.alpha),
    width: level.width,
    height: level.height,
  }));
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // Leaves are seen from below, so a card is sampled at a glancing angle: the
  // footprint is stretched far more across the card than along it. Without
  // anisotropy the sampler picks a mip for the stretched axis, and the whole
  // leaflet blurs to fractional alpha — a pale grey rim around every leaf
  // against the bright dusk sky. Anisotropic taps keep the alpha crisp at that
  // angle. GL clamps the request to the driver's maximum.
  texture.anisotropy = 16;
  // The mask's first row is the cell's top edge; do not flip it.
  texture.flipY = false;
  texture.needsUpdate = true;
  cached = texture;
  return texture;
}
