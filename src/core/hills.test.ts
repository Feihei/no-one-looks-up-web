/**
 * The distant hill bands.
 *
 * Same rule as the rest of the world: assert relations, not numbers. The
 * profile has to close at the seam, stay above the horizon, and read as three
 * separate ranges stacked near-to-far, whatever the exact ridge happens to be.
 */

import { describe, expect, it } from 'vitest';

import { HILL_LAYERS, HILL_TEXELS, bakeHillRidge, hillRidge } from './hills';

describe('the distant hills', () => {
  it('stacks three ranges inside the sky dome, near to far', () => {
    for (let i = 0; i < HILL_LAYERS.length; i++) {
      const layer = HILL_LAYERS[i];
      // The Bevy build caps the bands at 900 m minus 40 m of clearance: an
      // opaque band at the sky dome would be clipped or would cut the dome.
      expect(layer.radius).toBeLessThan(900 - 40);
      if (i > 0) {
        const previous = HILL_LAYERS[i - 1];
        // Close enough to overlap on screen, far enough to read apart.
        expect(layer.radius).toBeGreaterThan(previous.radius + 40);
        expect(layer.peak).toBeGreaterThan(previous.peak);
      }
    }
  });

  it('closes the ridge at the seam so no bearing shows a crack', () => {
    for (let layer = 0; layer < HILL_LAYERS.length; layer++) {
      expect(Math.abs(hillRidge(layer, 0) - hillRidge(layer, Math.PI * 2))).toBeLessThan(1e-4);
    }
  });

  it('keeps every ridge above the horizon and below its peak', () => {
    for (let layer = 0; layer < HILL_LAYERS.length; layer++) {
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < 4096; i++) {
        const h = hillRidge(layer, (i / 4096) * Math.PI * 2);
        min = Math.min(min, h);
        max = Math.max(max, h);
      }
      expect(min).toBeGreaterThanOrEqual(0.34);
      expect(max).toBeLessThanOrEqual(1.0);
      // A flat band would read as a painted stripe, not a range.
      expect(max - min).toBeGreaterThan(0.2);
    }
  });

  it('makes each farther range paler than the one in front', () => {
    let previous = -Infinity;
    for (const layer of HILL_LAYERS) {
      const [r, g, b] = layer.tint;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect(luma).toBeGreaterThan(previous);
      previous = luma;
    }
  });

  it('bakes one opaque texel column per bearing', () => {
    const data = bakeHillRidge();
    expect(data).toHaveLength(HILL_TEXELS * 4);
    for (let i = 0; i < HILL_TEXELS; i++) {
      const theta = ((i + 0.5) / HILL_TEXELS) * Math.PI * 2;
      for (let layer = 0; layer < HILL_LAYERS.length; layer++) {
        const baked = data[i * 4 + layer] / 255;
        // Within one byte of the profile it encodes.
        expect(Math.abs(baked - hillRidge(layer, theta))).toBeLessThanOrEqual(1 / 255);
      }
      expect(data[i * 4 + 3]).toBe(255);
    }
  });
});
