import { describe, expect, it } from 'vitest';

import {
  OVERCAST_LOSS,
  cloudGlow,
  cloudTransmission,
  environmentRadiance,
  luminance,
  overcastMix,
} from './environment';

/** A clear dusk: warm at the horizon, blue overhead. */
const HORIZON: [number, number, number] = [0.9, 0.55, 0.3];
const ZENITH: [number, number, number] = [0.15, 0.25, 0.5];
const AVERAGE: [number, number, number] = [0.4, 0.4, 0.42];

describe('cloud transmission', () => {
  it('passes all the clear sky light when there is no cover', () => {
    expect(cloudTransmission(0)).toBe(1);
  });

  it('keeps a real share of the light at full cover, not almost none', () => {
    // An overcast dusk is dimmer than a clear one; it is not night. A model
    // that drops the ground irradiance to near zero would make every overcast
    // street read as a night scene.
    const full = cloudTransmission(1);
    expect(full).toBeCloseTo(1 - OVERCAST_LOSS, 6);
    expect(full).toBeGreaterThan(0.35);
    expect(full).toBeLessThan(0.75);
  });

  it('falls monotonically as the cover rises', () => {
    let previous = cloudTransmission(0);
    for (let cover = 0.05; cover <= 1.0001; cover += 0.05) {
      const now = cloudTransmission(cover);
      expect(now).toBeLessThan(previous);
      previous = now;
    }
  });

  it('clamps cover outside 0..1 instead of going negative', () => {
    expect(cloudTransmission(-2)).toBe(1);
    expect(cloudTransmission(5)).toBeCloseTo(1 - OVERCAST_LOSS, 6);
  });
});

describe('overcast mix', () => {
  it("leaves the clear sky's own colour alone at zero cover", () => {
    expect(overcastMix(0)).toBe(0);
  });

  it('greys the ambient as the cover rises, but never to a studio grey', () => {
    let previous = overcastMix(0);
    for (let cover = 0.1; cover <= 1.0001; cover += 0.1) {
      const now = overcastMix(cover);
      expect(now).toBeGreaterThan(previous);
      previous = now;
    }
    // A dusk overcast is still lit from a warm horizon.
    expect(overcastMix(1)).toBeLessThan(1);
  });
});

describe('cloud glow', () => {
  it('is zero with a clear sky and positive under a deck', () => {
    expect(cloudGlow(0)).toBe(0);
    expect(cloudGlow(0.5)).toBeGreaterThan(0);
  });

  it('rises with cover, but with a diminishing slope as the deck solidifies', () => {
    expect(cloudGlow(0.9)).toBeGreaterThan(cloudGlow(0.4));
    // A solid deck hides the low sun that lights the bases, so the last slice
    // of cover adds less glow than an early one.
    const early = cloudGlow(0.3) - cloudGlow(0.1);
    const late = cloudGlow(1.0) - cloudGlow(0.8);
    expect(late).toBeLessThan(early);
  });
});

describe('environment radiance', () => {
  it('reproduces the clear sky exactly when there is no cover', () => {
    const out = environmentRadiance(ZENITH, AVERAGE, 0);
    for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(ZENITH[i], 6);
  });

  it('dims every direction as the cover rises', () => {
    const clear = environmentRadiance(ZENITH, AVERAGE, 0);
    const overcast = environmentRadiance(ZENITH, AVERAGE, 1);
    const clearLum = luminance(clear);
    const overcastLum = luminance(overcast);
    expect(overcastLum).toBeLessThan(clearLum);
  });

  it("flattens the sky's blue-violet into a greyer dome", () => {
    // The point of the overcast mix: the clear sky's blue excess must shrink,
    // or the street keeps a blue ambient under a grey lid.
    const clear = environmentRadiance(ZENITH, AVERAGE, 0);
    const overcast = environmentRadiance(ZENITH, AVERAGE, 1);
    const blueness = (rgb: [number, number, number]): number =>
      rgb[2] - (rgb[0] + rgb[1]) / 2;
    expect(blueness(overcast)).toBeLessThan(blueness(clear));
  });

  it('keeps the horizon warmer than the zenith under a deck', () => {
    // A uniform grey lid would lose the dusk entirely; the warm horizon has to
    // survive so an overcast street still reads as dusk and not as noon fog.
    const horizon = environmentRadiance(HORIZON, AVERAGE, 1);
    const zenith = environmentRadiance(ZENITH, AVERAGE, 1);
    const warmth = (rgb: [number, number, number]): number => rgb[0] - rgb[2];
    expect(warmth(horizon)).toBeGreaterThan(warmth(zenith));
  });

  it('never produces a negative channel', () => {
    for (const cover of [0, 0.3, 0.7, 1]) {
      const out = environmentRadiance(ZENITH, AVERAGE, cover);
      for (const channel of out) expect(channel).toBeGreaterThanOrEqual(0);
    }
  });

  it('lets a lit cloud base brighten a direction the clear sky left dark', () => {
    // A cloud deck is not only an occluder: the underside of the deck is a
    // source. A near-black patch of clear sky under a deck must come back
    // brighter than it was, or overcast dusk would look like night.
    const dark: [number, number, number] = [0.001, 0.001, 0.001];
    const out = environmentRadiance(dark, AVERAGE, 1);
    expect(luminance(out)).toBeGreaterThan(luminance(dark));
  });
});