/**
 * How a cloud deck changes the light a street stands in.
 *
 * The environment map is the sky's own radiance prefiltered into an IBL. It is
 * baked from the *clear* sky LUT, so without this module an overcast dusk would
 * still light the walls like a clear one: the street would not darken, and the
 * ambient would stay blue under a grey lid. The backlog item was exactly that.
 *
 * The model is deliberately small, because it only has to answer two questions
 * the eye asks of a street:
 *
 * 1. **How much less light arrives?** A cloud deck reflects part of the sky's
 *    light back to space and absorbs a little, so ground irradiance falls as
 *    cover rises. Overcast dusk is roughly half as bright as the clear dusk
 *    beside it, which is what `cloudTransmission` returns at full cover.
 * 2. **What colour is it?** A clear dusk is blue-violet from above and warm at
 *    the horizon; a cloud deck scatters that into a much greyer, more uniform
 *    dome. `overcastMix` says how far toward that grey lid the ambient has
 *    moved.
 *
 * Everything here is a function of the cover alone, no renderer state, so the
 * numbers can be asserted headless.
 */

/**
 * The share of the clear sky's irradiance that reaches the ground.
 *
 * At zero cover nothing is lost, so it is 1. Full cover leaves `1 - OVERCAST_LOSS`:
 * a real overcast dusk keeps about half of the clear dusk's sky light, the rest
 * having been reflected off the cloud tops.
 */
export const OVERCAST_LOSS = 0.55;

/** The transmission of a cloud deck of the given cover (0..1). */
export function cloudTransmission(cover: number): number {
  const c = Math.min(1, Math.max(0, cover));
  // Linear in cover, not exponential: what occludes the sky is the *fraction*
  // covered, and a deck at 50% of the sky blocks half of the light above it.
  return 1 - OVERCAST_LOSS * c;
}

/**
 * How grey the ambient becomes, 0 = the clear sky's own colour, 1 = flat grey.
 *
 * A cloud base scatters light through many bounces before it reaches the street,
 * so the further the cover goes the less the ambient carries the sky's blue.
 */
export function overcastMix(cover: number): number {
  const c = Math.min(1, Math.max(0, cover));
  // Not 1 at full cover: a dusk overcast is still lit from the horizon, which
  // is warm, so the ambient never becomes a neutral studio grey.
  return 0.7 * c;
}

/**
 * The luminance a cloud base adds back to the upper dome.
 *
 * This is not transmission: a lit cloud is a *source*, and the underside of a
 * dusk deck glows warmer than the blue sky it hides. Expressed as a fraction of
 * the clear sky's average radiance, so it feeds the same units.
 *
 * More cloud means more glowing underside, so this rises with cover — but with
 * a diminishing slope, because a solid deck hides the low sun that is doing
 * the lighting and its bases flatten out instead of glowing harder.
 */
export function cloudGlow(cover: number): number {
  const c = Math.min(1, Math.max(0, cover));
  return 0.22 * c * (1 - 0.45 * c);
}

/** Rec. 709 luminance. */
export function luminance(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/**
 * The radiance a LUT texel contributes to the environment map under a cloud deck.
 *
 * @param radiance The clear-sky radiance in that direction.
 * @param average  The sky's average radiance, `cloudGlow`'s unit.
 * @param cover    Cloud cover, 0..1.
 */
export function environmentRadiance(
  radiance: readonly [number, number, number],
  average: readonly [number, number, number],
  cover: number,
): [number, number, number] {
  const transmission = cloudTransmission(cover);
  const mix = overcastMix(cover);
  const grey = luminance(radiance);
  const glow = cloudGlow(cover) * luminance(average);

  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    // The sky light that gets through, pulled toward grey, plus the cloud
    // base's own glow (which is grey: a deck scatters the whole visible sky,
    // not one direction of it).
    const passed = radiance[i] * (1 - mix) + grey * mix;
    out[i] = passed * transmission + glow;
  }
  return out;
}