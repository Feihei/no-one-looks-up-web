import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SEASON,
  SEASONS,
  Season,
  SILHOUETTE_BASE_COLOR_SRGB,
  SILHOUETTE_LUMINANCE,
  foliageLinear,
  foliageTint,
  nextSeason,
  prevSeason,
  seasonParams,
  shaderDensity,
  shaderSway,
  srgbToLinear,
} from './season';

describe('season table', () => {
  it('matches ADR-0004 §6', () => {
    const expected: [Season, number, [number, number, number], number][] = [
      [Season.Spring, 0.7, [0.6, 0.8, 0.3], 0.03],
      [Season.Summer, 1.0, [0.2, 0.5, 0.2], 0.03],
      [Season.Autumn, 0.6, [0.8, 0.5, 0.1], 0.04],
      [Season.Winter, 0.0, [0.5, 0.45, 0.4], 0.05],
    ];
    for (const [season, density, color, sway] of expected) {
      const params = seasonParams(season);
      expect(params.leafDensity).toEqual(density);
      expect(params.leafColorSrgb).toEqual(color);
      expect(params.swayStrength).toEqual(sway);
    }
  });

  it('makes winter the only bare season', () => {
    for (const season of SEASONS) {
      const density = seasonParams(season).leafDensity;
      if (season === Season.Winter) {
        expect(density).toEqual(0);
      } else {
        expect(density).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps every season inside the silhouette budget', () => {
    for (const season of SEASONS) {
      const c = foliageLinear(seasonParams(season));
      const luminance = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      expect(Math.abs(luminance - SILHOUETTE_LUMINANCE)).toBeLessThan(1e-5);
      expect(Math.min(c[0], c[1], c[2])).toBeGreaterThanOrEqual(0);
    }
    const [r, g, b] = SILHOUETTE_BASE_COLOR_SRGB;
    const shipped = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
    expect(Math.abs(shipped - SILHOUETTE_LUMINANCE)).toBeLessThan(1e-4);
  });

  it('makes the foliage tint a hue preserving multiplier', () => {
    for (const season of SEASONS) {
      const tint = foliageTint(seasonParams(season));
      const luminance = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
      expect(Math.abs(luminance - 1.0)).toBeLessThan(1e-4);
    }
  });

  it('keeps the four seasons visually distinct', () => {
    for (let i = 0; i + 1 < SEASONS.length; i++) {
      const a = foliageLinear(seasonParams(SEASONS[i]));
      const b = foliageLinear(seasonParams(SEASONS[i + 1]));
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      expect(d).toBeGreaterThan(1e-3);
    }
  });

  it('clamps the shader parameters', () => {
    const wild = { leafDensity: 3, leafColorSrgb: [2, -1, 0.5] as const, swayStrength: 9 };
    expect(shaderDensity(wild)).toEqual(1);
    expect(shaderSway(wild)).toBeLessThanOrEqual(0.25);
    expect(shaderDensity({ ...wild, leafDensity: -2 })).toEqual(0);
    for (const season of SEASONS) {
      const p = seasonParams(season);
      expect(shaderDensity(p)).toEqual(p.leafDensity);
      expect(shaderSway(p)).toEqual(p.swayStrength);
    }
  });

  it('cycles through all four seasons in both directions', () => {
    let season: Season = Season.Spring;
    const seen: Season[] = [season];
    for (let i = 0; i < 3; i++) {
      season = nextSeason(season);
      seen.push(season);
    }
    expect(seen).toEqual([...SEASONS]);
    expect(nextSeason(Season.Winter)).toEqual(Season.Spring);
    expect(prevSeason(Season.Spring)).toEqual(Season.Winter);
    expect(prevSeason(Season.Summer)).toEqual(Season.Spring);
  });

  it('defaults to summer', () => {
    expect(DEFAULT_SEASON).toEqual(Season.Summer);
  });
});
