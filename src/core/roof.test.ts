/**
 * The roof profiles.
 *
 * The roofs are the highest-value strip of geometry in the city (ADR-0001:
 * the skyline is made of trees and building tops, watched from the shoulders
 * up), so their shape is pinned by relations, not by numbers: a style's roof
 * is the shape the design calls for, the rise stays inside the silhouette
 * budget, the teeth tile the frontage exactly, and no roof is ever brighter
 * than its own wall.
 */

import { describe, expect, it } from 'vitest';

import { WALL_TINT, type FacadeStyle } from './facade';
import {
  BARGE_WIDTH,
  GABLE_EAVE,
  GABLE_END_OVERHANG,
  PARAPET_WALL,
  deckTint,
  luminance,
  parapetTint,
  roofProfile,
  roofRise,
  roofTeeth,
  roofTint,
} from './roof';
import { srgbToLinear } from './facade';

const STYLES: FacadeStyle[] = ['old_city', 'apartment', 'factory', 'urban_village'];

describe('the roof profiles', () => {
  it('gives every style the roof the design calls for', () => {
    // The old city is a low pitched roof, the factory a sawtooth, the two
    // self-built styles a parapet around a flat deck.
    expect(roofProfile('old_city').kind).toBe('gable');
    expect(roofProfile('factory').kind).toBe('sawtooth');
    expect(roofProfile('apartment').kind).toBe('parapet');
    expect(roofProfile('urban_village').kind).toBe('parapet');
  });

  it('jitters the rise so a street of identical houses does not share one ridge', () => {
    for (const style of STYLES) {
      const profile = roofProfile(style);
      const low = roofRise(profile, 0);
      const high = roofRise(profile, 1);
      // The two variants sit either side of the nominal rise.
      expect(low).toBeLessThan(profile.rise);
      expect(high).toBeGreaterThan(profile.rise);
      // ... and they are a fixed ratio apart, so the jitter is a rule and not
      // a per-style accident.
      expect(high / low).toBeCloseTo(1.15 / 0.9, 6);
    }
  });

  it('keeps every rise inside the silhouette budget', () => {
    // Tall enough to cut the sky, short enough that a roof is not a second
    // building.
    for (const style of STYLES) {
      const profile = roofProfile(style);
      for (const variant of [0, 1]) {
        const rise = roofRise(profile, variant);
        expect(rise).toBeGreaterThanOrEqual(0.4);
        expect(rise).toBeLessThanOrEqual(2.6);
      }
    }
  });

  it('tiles the sawtooth frontage exactly', () => {
    const profile = roofProfile('factory');
    for (const frontage of [26, 42, 47.5, 54]) {
      const { count, width } = roofTeeth(profile, frontage);
      expect(count).toBeGreaterThanOrEqual(1);
      // The teeth cover the frontage edge to edge: a fixed pitch would leave
      // a gap at one end that reads as a missing tooth from the street.
      expect(width * count).toBeCloseTo(frontage, 4);
      // ... and the width stays near the pitch.
      expect(Math.abs(width - profile.pitch)).toBeLessThan(1.5);
    }
    // A short frontage still gets one tooth, never zero.
    expect(roofTeeth(profile, 3).count).toBe(1);
    // The other kinds have no teeth at all.
    expect(roofTeeth(roofProfile('old_city'), 40).count).toBe(0);
  });

  it('overhangs the eaves on both sides of a gable', () => {
    // The overhang is a share of the depth, so it scales with the building.
    expect(GABLE_EAVE).toBeGreaterThan(0);
    expect(GABLE_EAVE).toBeLessThan(0.2);
    // The parapet ring keeps an absolute thickness: a baked ring would scale
    // with the building and end up metres thick on a 40 m slab.
    expect(PARAPET_WALL).toBeGreaterThan(0);
    expect(PARAPET_WALL).toBeLessThan(0.5);
  });

  it('keeps every roof darker than its own wall', () => {
    // A roof as bright as its wall merges the two and the building loses its
    // top: at dusk the roofline is the silhouette.
    //
    // Both tints are compared as the linear reflectances the shader
    // multiplies with. The walls are written in sRGB and the roofs in
    // linear, and comparing the two as they are written let a roof three
    // times brighter than its wall pass this test.
    for (const style of STYLES) {
      expect(luminance(roofTint(style))).toBeLessThan(luminance(srgbToLinear(WALL_TINT[style])));
      expect(luminance(deckTint(style))).toBeLessThanOrEqual(luminance(roofTint(style)));
      expect(luminance(parapetTint(style))).toBeLessThanOrEqual(luminance(srgbToLinear(WALL_TINT[style])));
    }
  });

  it('keeps the roof surfaces in one dusk band', () => {
    // The four styles' roofs follow their walls (the factory walls are by far
    // the darkest), but they stay one family: not an order of magnitude apart.
    const values = STYLES.map((style) => luminance(roofTint(style)));
    expect(Math.max(...values) / Math.min(...values)).toBeLessThan(5);
    // The gable's trim stays an absolute size on every house.
    expect(GABLE_END_OVERHANG).toBeGreaterThan(0);
    expect(GABLE_END_OVERHANG).toBeLessThan(0.3);
    expect(BARGE_WIDTH).toBeGreaterThan(0.05);
    expect(BARGE_WIDTH).toBeLessThan(0.35);
  });

  it('gives the four roofs different colours', () => {
    // The roofs read apart by hue even though they all stay dark.
    const tints = STYLES.map((style) => roofTint(style));
    for (let i = 0; i < tints.length; i++) {
      for (let j = i + 1; j < tints.length; j++) {
        expect(tints[i]).not.toEqual(tints[j]);
      }
    }
  });
});
