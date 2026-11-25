/**
 * Save format (port of the Rust `src/plugins/save_data.rs`).
 *
 * A save is *tiny* on purpose: the layout regenerates from the seed in well
 * under a second, so the file only carries what regeneration cannot reproduce
 * — the exploration bitmap and the player's pose.
 *
 * The web build keeps the Rust's field layout but writes JSON, and the seeds
 * it accepts are the web's own 32-bit seeds: the two builds regenerate
 * different worlds from the same number, so the formats are deliberately not
 * interchangeable. See `docs/adr-0001-web-build.md`.
 */

import { ExploredBitmap } from './explored';
import { type Season, Season as SeasonEnum } from './season';

/** Current save format version. */
export const SAVE_VERSION = 1;

/** Slot 0 is the autosave, slots 1-99 are the user's manual saves. */
export const AUTOSAVE_SLOT = 0;
export const USER_SLOT_COUNT = 99;

/** One saved game, exactly what the loader restores from. */
export interface SaveData {
  /** Format version, bumped on any breaking change. */
  version: number;
  /** World seed: regenerates the layout bit-exactly. */
  seed: number;
  /** Chosen season (fixed for the whole run). */
  season: Season;
  /** Explored chunk keys, sorted for a stable diff-friendly file. */
  explored: [number, number][];
  /** Player eye position (world XZ). */
  playerPos: [number, number];
  /** Body facing (radians). */
  playerYaw: number;
}

/** Captures the current game state. */
export function captureSave(
  seed: number,
  season: Season,
  bitmap: ExploredBitmap,
  playerPos: [number, number],
  playerYaw: number,
): SaveData {
  return {
    version: SAVE_VERSION,
    seed,
    season,
    explored: bitmap.sortedKeys().map((k) => [k.x, k.z]),
    playerPos: [playerPos[0], playerPos[1]],
    playerYaw,
  };
}

/** Restores the exploration bitmap from a save. */
export function exploredBitmap(data: SaveData): ExploredBitmap {
  return ExploredBitmap.restore(data.explored.map(([x, z]) => ({ x, z })));
}

/** Serializes a save to JSON. */
export function serializeSave(data: SaveData): string {
  return JSON.stringify(data, null, 2);
}

/** Parses a save from JSON, throwing when the payload is malformed. */
export function parseSave(json: string): SaveData {
  const raw = JSON.parse(json) as Partial<SaveData>;
  if (typeof raw.version !== 'number') throw new Error('save: missing version');
  if (typeof raw.seed !== 'number') throw new Error('save: missing seed');
  if (!Object.values(SeasonEnum).includes(raw.season as Season)) {
    throw new Error(`save: unknown season ${String(raw.season)}`);
  }
  if (!Array.isArray(raw.explored)) throw new Error('save: missing explored');
  if (!Array.isArray(raw.playerPos) || raw.playerPos.length !== 2) {
    throw new Error('save: missing player position');
  }
  if (typeof raw.playerYaw !== 'number') throw new Error('save: missing player yaw');
  return {
    version: raw.version,
    seed: raw.seed,
    season: raw.season as Season,
    explored: raw.explored.map((k) => [k[0], k[1]]),
    playerPos: [raw.playerPos[0], raw.playerPos[1]],
    playerYaw: raw.playerYaw,
  };
}
