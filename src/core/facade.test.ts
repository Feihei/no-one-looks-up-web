/**
 * The facade palette's relations.
 *
 * The dusk look is a *hierarchy*: the sky is the brightest thing, the lit
 * windows sit just under it, the walls are a dark mass, and the unlit glass
 * is a hole. The palette's numbers are free to move as long as that order
 * holds, so the assertions here are all relations between the colours
 * rather than fixed values.
 */

import { describe, expect, it } from 'vitest';

import {
  GLASS_TINT,
  LIT_ALBEDO_TINT,
  LIT_TINT,
  WALL_TINT,
  type FacadeStyle,
} from './facade';

const STYLES: FacadeStyle[] = ['old_city', 'apartment', 'factory', 'urban_village'];

/** The luminance of a colour, with the usual sRGB weights. */
function luminance(color: readonly [number, number, number]): number {
  return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

describe('facade palette', () => {
  it('keeps the glass darker than every wall', () => {
    // An unlit window is a hole in the facade. If the glass were brighter
    // than the wall it would read as a lit one, and the building would be
    // covered in windows that look on.
    for (const style of STYLES) {
      expect(luminance(GLASS_TINT)).toBeLessThan(luminance(WALL_TINT[style]));
    }
  });

  it('keeps every wall darker than the lit window', () => {
    // The windows carry the brightness of a dusk facade; the wall around
    // them is a dark mass. A wall that out-shines the window it carries
    // turns the building back into a lit surface.
    for (const style of STYLES) {
      expect(luminance(WALL_TINT[style])).toBeLessThan(luminance(LIT_TINT));
      expect(luminance(WALL_TINT[style])).toBeLessThan(luminance(LIT_ALBEDO_TINT));
    }
  });

  it('keeps the four walls inside one dusk band', () => {
    // The styles read apart by hue, not by value: a block that is twice as
    // bright as its neighbour reads as a different material, not a different
    // style, and the skyline loses its even band.
    const values = STYLES.map((style) => luminance(WALL_TINT[style]));
    const darkest = Math.min(...values);
    const brightest = Math.max(...values);
    expect(brightest / darkest).toBeLessThan(2);
  });

  it('keeps the walls off the lit pane albedo', () => {
    // The lit pane's albedo is dimmed on purpose (the emissive map carries
    // the glow), so it is the *floor* of a lit window's brightness. A wall
    // that reached it would have no contrast left against the window.
    for (const style of STYLES) {
      expect(luminance(WALL_TINT[style])).toBeLessThan(luminance(LIT_ALBEDO_TINT));
    }
  });
});
