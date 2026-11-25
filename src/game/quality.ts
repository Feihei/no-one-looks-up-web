/**
 * Quality tiers.
 *
 * The cloud march is the whole frame budget: its step count and its target
 * resolution decide the frame time on a phone. The tier picks both, and the
 * player can override it from the URL (`?quality=low`) when a device reports
 * itself wrong.
 */

/** The three tiers the web build ships. */
export type QualityTier = 'low' | 'medium' | 'high';

/** Everything a tier decides. */
export interface QualitySettings {
  /** March steps of the cloud ray march. */
  steps: number;
  /** Light samples per march step. */
  lightSteps: number;
  /** Resolution scale of the cloud march target. */
  marchScale: number;
  /** Device pixel ratio cap of the drawing buffer. */
  pixelRatio: number;
  /** Extra scale on the drawing buffer, below 1 for the low tier. */
  resolutionScale: number;
  /** The crossed leaf cards one leaf cluster is drawn with. */
  treeCards: number;
}

const TIERS: Record<QualityTier, QualitySettings> = {
  low: {
    steps: 20,
    lightSteps: 4,
    marchScale: 0.34,
    pixelRatio: 1,
    resolutionScale: 0.75,
    treeCards: 2,
  },
  medium: {
    steps: 32,
    lightSteps: 5,
    marchScale: 0.42,
    pixelRatio: 1.25,
    resolutionScale: 1,
    treeCards: 4,
  },
  high: {
    // 56 steps: below this the march's detail weight (detailWeight(dt) drops
    // as dt grows) damps the detail noise enough to erase the thin cloud
    // hugging rooflines, which is what turns the fog-washed wall slivers
    // over each roofline into hard straight seams against empty sky.
    steps: 56,
    lightSteps: 6,
    marchScale: 0.5,
    pixelRatio: 1.5,
    resolutionScale: 1,
    treeCards: 6,
  },
};

/** The settings of a tier. */
export function qualitySettings(tier: QualityTier): QualitySettings {
  return { ...TIERS[tier] };
}

/** Whether a tier name is a known one. */
export function isQualityTier(value: string): value is QualityTier {
  return value === 'low' || value === 'medium' || value === 'high';
}

/**
 * Picks a tier from what the device reports.
 *
 * A phone gets the low tier, a tablet the middle one, and a desktop the full
 * one. The core count is the useful signal: the cloud march is a serial
 * shader loop, so it scales with the GPU's width, not with the core count.
 */
export function detectQualityTier(): QualityTier {
  if (typeof navigator === 'undefined') return 'medium';
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const small = Math.min(window.innerWidth, window.innerHeight) < 820;
  if (small) {
    // A small screen is a phone: the low tier, unless it is a beefy one.
    return cores >= 8 && memory >= 6 ? 'medium' : 'low';
  }
  return cores >= 8 ? 'high' : 'medium';
}
