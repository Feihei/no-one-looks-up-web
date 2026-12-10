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
  LAMP_COLORS,
  LAMP_MIX,
  LIT_ALBEDO_TINT,
  LIT_TINT,
  WALL_TINT,
  type FacadeStyle,
  lampOf,
  litPane,
  srgbToLinear,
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

  it('gives every style a range of colour temperatures', () => {
    // One colour for every window reads as a texture. Each style draws from
    // the whole palette, and the draw is a rule and not an accident: the
    // weights are a distribution over every lamp.
    for (const style of STYLES) {
      const mix = LAMP_MIX[style];
      expect(mix).toHaveLength(LAMP_COLORS.length);
      expect(mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      // Rolling through the style's mix meets every lamp it allows: a weight
      // that never wins is a lamp the style does not really have.
      const met = new Set<number>();
      for (let i = 0; i < 1000; i++) met.add(LAMP_COLORS.indexOf(lampOf(style, (i + 0.5) / 1000)));
      for (let lamp = 0; lamp < mix.length; lamp++) {
        if (mix[lamp] > 0) expect(met.has(lamp)).toBe(true);
      }
      expect(met.size).toBeGreaterThanOrEqual(3);
    }
  });

  it('lights homes warm and workshops cool', () => {
    const warm = (style: FacadeStyle): number =>
      LAMP_MIX[style]
        .filter((_, i) => LAMP_COLORS[i].kelvin > 0 && LAMP_COLORS[i].kelvin <= 3200)
        .reduce((a, b) => a + b, 0);
    const cool = (style: FacadeStyle): number =>
      LAMP_MIX[style].filter((_, i) => LAMP_COLORS[i].kelvin >= 4500).reduce((a, b) => a + b, 0);
    for (const style of ['old_city', 'urban_village', 'apartment'] as const) {
      expect(warm(style)).toBeGreaterThan(cool(style));
    }
    expect(cool('factory')).toBeGreaterThan(warm('factory'));
  });

  it('keeps temperature and brightness apart', () => {
    // Every lamp's brightest channel is 1, so a pane's colour never decides
    // how bright it is: a cool room is not a dim room.
    for (const lamp of LAMP_COLORS) {
      expect(Math.max(...lamp.color)).toBeCloseTo(1, 6);
      for (const channel of lamp.color) {
        expect(channel).toBeGreaterThan(0);
        expect(channel).toBeLessThanOrEqual(1);
      }
    }
    // A warmer lamp is a redder lamp: the palette is ordered by temperature.
    const redness = LAMP_COLORS.filter((l) => l.kelvin > 0).map((l) => l.color[0] / l.color[2]);
    for (let i = 1; i < redness.length; i++) {
      expect(redness[i]).toBeLessThan(redness[i - 1]);
    }
  });

  it('reads sRGB colours as the linear reflectances the shader gets', () => {
    // A mid grey in sRGB is a much darker reflectance than it looks, which is
    // why the roof could out-shine its own wall while the numbers said else.
    expect(srgbToLinear([0.5, 0.5, 0.5])[0]).toBeCloseTo(0.214, 3);
    const wall = srgbToLinear(WALL_TINT.old_city);
    for (let i = 0; i < 3; i++) expect(wall[i]).toBeLessThan(WALL_TINT.old_city[i]);
    expect(srgbToLinear([0, 0, 0])).toEqual([0, 0, 0]);
    expect(srgbToLinear([1, 1, 1]).every((c) => Math.abs(c - 1) < 1e-9)).toBe(true);
  });

  it('lights a window with one lamp and more than one pane', () => {
    // One window is one room: its panes share the lamp, and a window whose
    // panes all switch off together is a texture.
    for (const style of STYLES) {
      const lit = (pane: number, bay: number, floor: number): [number, number] | null => {
        const light = litPane(style, 0, bay, floor, pane);
        return light ? [LAMP_COLORS.indexOf(light.lamp), light.level] : null;
      };
      let shared = 0;
      let split = 0;
      for (let bay = 0; bay < 16; bay++) {
        for (let floor = 0; floor < 8; floor++) {
          const a = lit(0, bay, floor);
          const b = lit(1, bay, floor);
          if (a && b) {
            // Two panes of one room: the same lamp, and nearly the same light.
            expect(b[0]).toBe(a[0]);
            expect(Math.abs(b[1] - a[1])).toBeLessThan(0.12);
            shared++;
          }
          // A room can show its light through one pane and not the other.
          if ((a === null) !== (b === null)) split++;
        }
      }
      expect(shared).toBeGreaterThan(4);
      expect(split).toBeGreaterThan(4);
      // Most lit windows are whole: a few panes are dark, not most of them.
      expect(shared).toBeGreaterThan(split);
    }
  });

  it('dims the windows as the building wears', () => {
    // A worn building has fewer rooms lit, never more.
    for (const style of STYLES) {
      const count = (wear: number): number => {
        let lit = 0;
        for (let bay = 0; bay < 24; bay++) {
          for (let floor = 0; floor < 12; floor++) {
            if (litPane(style, wear, bay, floor, 0)) lit++;
          }
        }
        return lit;
      };
      expect(count(1)).toBeLessThan(count(0));
      expect(count(0)).toBeGreaterThan(0);
      expect(count(1)).toBeGreaterThan(0);
    }
  });

  it('varies how bright a lit pane glows', () => {
    // Every lit pane stays inside one dusk band: bright enough to out-shine
    // the wall, never blown out.
    for (const style of STYLES) {
      const levels = new Set<number>();
      for (let bay = 0; bay < 24; bay++) {
        for (let floor = 0; floor < 12; floor++) {
          const light = litPane(style, 0, bay, floor, 0);
          if (!light) continue;
          // A screen is the dimmest light in a room; the rest keep a floor.
          if (light.lamp.kelvin !== 0) expect(light.level).toBeGreaterThan(0.3);
          expect(light.level).toBeGreaterThan(0.2);
          expect(light.level).toBeLessThanOrEqual(1);
          levels.add(Math.round(light.level * 20));
        }
      }
      expect(levels.size).toBeGreaterThanOrEqual(4);
    }
  });
});
