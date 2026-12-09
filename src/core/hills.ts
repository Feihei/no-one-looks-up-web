/**
 * The distant hills on the horizon.
 *
 * Port of the Bevy build's `src/plugins/hills.rs`. The walk is enclosed by a
 * 0.8 km city, so the skyline above the outer rooftops would otherwise be bare
 * sky. Three concentric ridge bands -- 640, 740 and 840 m out -- give the eye a
 * "there is landscape beyond the city" cue for a handful of triangles.
 *
 * The bands are painted shapes, not lit geometry:
 *
 * - **Opaque, not transparent.** The layers overlap in screen space, and
 *   transparent sorting is per-entity rather than per-pixel, so blended rings
 *   can put a pale far hill in front of a dark near one. Opaque bands are
 *   depth-tested in any order, so the layering is guaranteed; "fading with
 *   distance" is carried by each layer's own tint instead of by alpha.
 * - **Near darkest, far palest.** The stack reads as depth haze rather than
 *   three equally dark cutouts.
 * - **Ridges are periodic.** Only integer harmonics of the bearing are used, so
 *   the profile closes on itself exactly at the seam (`ridge(0) == ridge(2π)`);
 *   otherwise the ring's first and last vertices would differ and leave a crack
 *   at one bearing.
 *
 * The web build paints them in the resolve pass instead of adding ring meshes:
 * since a band follows the camera, its bearing relative to the eye is fixed,
 * so the ridge can be looked up from the view ray alone. That keeps them behind
 * the scene's silhouette (they only fill sky pixels), in front of the clouds
 * (which are hundreds of kilometres out at these elevations), and free of any
 * per-frame follow logic.
 */

/** One silhouette layer. */
export interface HillLayer {
  /** Distance from the camera, in meters. Must stay inside the sky dome. */
  radius: number;
  /** Height of the highest ridge, in meters. */
  peak: number;
  /**
   * Unlit silhouette tint, in linear radiance.
   *
   * The Bevy build paints these a cool blue-grey. At this dusk the clouds'
   * shaded sides are a warm mauve-grey instead -- the ambient light the shadow
   * sees is the reddened sky, not a blue one -- so the bands borrow that family
   * and the far range sits in the same shadow as the cloud it is seen against.
   * Depth is still carried by brightness: nearest darkest, farthest palest.
   */
  tint: readonly [number, number, number];
}

/**
 * Three layers, near to far.
 *
 * The peaks are 42, 60 and 80 m at 640, 740 and 840 m, which is roughly 3.8°,
 * 4.6° and 5.4° above the horizon: tall enough to clear the outer rooftops,
 * short enough to stay a *distant* range.
 */
export const HILL_LAYERS: readonly HillLayer[] = [
  { radius: 640, peak: 42, tint: [0.042, 0.0286, 0.0302] },
  { radius: 740, peak: 60, tint: [0.05, 0.034, 0.036] },
  { radius: 840, peak: 80, tint: [0.058, 0.0394, 0.0418] },
];

/** Harmonic amplitudes of the ridge line; each octave halves the last. */
const HARMONIC_AMPLITUDES = [0.55, 0.275, 0.1375, 0.06875];

/** Integer harmonics: the profile only closes if every frequency is an integer. */
const HARMONIC_FREQUENCIES = [2, 4, 8, 16];

/**
 * Fixed phases per layer and octave.
 *
 * The Bevy build draws these from `StdRng`; any deterministic set is equivalent
 * for the silhouette, and hard-coding them keeps the web build's ridge a pure
 * function with no generator state to thread.
 */
const HARMONIC_PHASES: readonly (readonly number[])[] = [
  [0.31, 2.14, 4.72, 1.19],
  [1.73, 5.21, 0.63, 3.92],
  [4.08, 1.02, 3.34, 5.81],
];

/** The sum of the harmonics spans about ±1.08; normalise against that. */
const HARMONIC_NORM = 1.08;

/** Texels across one full turn of the baked ridge. */
export const HILL_TEXELS = 1024;

/**
 * Ridge profile in `0.35..=1.0`, periodic in `theta` (radians).
 *
 * Valleys stay clearly above the horizon so the foot of every band is always
 * hidden by the ground or the outer rooftops.
 */
export function hillRidge(layer: number, theta: number): number {
  const phases = HARMONIC_PHASES[layer];
  let sum = 0;
  for (let i = 0; i < HARMONIC_AMPLITUDES.length; i++) {
    sum +=
      HARMONIC_AMPLITUDES[i] *
      Math.sin(HARMONIC_FREQUENCIES[i] * theta + phases[i]);
  }
  const normalised = Math.min(1, Math.max(-1, sum / HARMONIC_NORM));
  return 0.35 + 0.65 * (normalised * 0.5 + 0.5);
}

/**
 * Bakes the three layers into one RGBA row: R/G/B hold each layer's ridge
 * profile (0.35..1.0 scaled to a byte), A is opaque.
 *
 * The shader multiplies each channel by that layer's peak-to-radius ratio to
 * get the sine of the elevation where the ridge crosses, and a ray below that
 * elevation is inside the band.
 */
export function bakeHillRidge(texels: number = HILL_TEXELS): Uint8Array {
  const data = new Uint8Array(texels * 4);
  for (let i = 0; i < texels; i++) {
    const theta = ((i + 0.5) / texels) * Math.PI * 2;
    for (let layer = 0; layer < HILL_LAYERS.length; layer++) {
      data[i * 4 + layer] = Math.round(hillRidge(layer, theta) * 255);
    }
    data[i * 4 + 3] = 255;
  }
  return data;
}
