/**
 * Exploration tracking (port of the Rust `src/world/explored.rs`).
 *
 * A chunk counts as explored once the player has had it inside the active
 * window — standing in it is not required, matching the original's "walked
 * past" semantics. The set is a plain set of chunk keys so the save can
 * serialize it directly and regeneration stays bit-exact: the same walk always
 * marks the same keys.
 */

import { GRID_CELLS } from './constants';

/** A chunk key: the cell coordinates the player has seen. */
export interface ChunkKey {
  x: number;
  z: number;
}

/** Chunk key covering a world position. */
export function chunkKey(x: number, z: number): ChunkKey {
  return { x: Math.floor(x / 50), z: Math.floor(z / 50) };
}

function keyOf(key: ChunkKey): string {
  return `${key.x},${key.z}`;
}

/** Chunk keys the player has seen, at 50 m chunk granularity. */
export class ExploredBitmap {
  private readonly explored = new Set<string>();

  /** Marks one chunk explored. Returns true when it was new. */
  mark(key: ChunkKey): boolean {
    const k = keyOf(key);
    if (this.explored.has(k)) return false;
    this.explored.add(k);
    return true;
  }

  /** True if the chunk has been explored. */
  isExplored(key: ChunkKey): boolean {
    return this.explored.has(keyOf(key));
  }

  /** Number of explored chunks. */
  get length(): number {
    return this.explored.size;
  }

  /** True when nothing is explored yet. */
  get isEmpty(): boolean {
    return this.explored.size === 0;
  }

  /** Total number of chunks in the world: the exploration denominator. */
  get total(): number {
    return GRID_CELLS * GRID_CELLS;
  }

  /** Fraction of the world explored (0.0-1.0). */
  get fraction(): number {
    return this.explored.size / this.total;
  }

  /** True once every chunk has been visited (completion gate). */
  get isComplete(): boolean {
    return this.explored.size >= this.total;
  }

  /** Explored keys, sorted, for deterministic serialization. */
  sortedKeys(): ChunkKey[] {
    const keys = [...this.explored].map((k) => {
      const [x, z] = k.split(',').map(Number);
      return { x, z };
    });
    keys.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.z - b.z));
    return keys;
  }

  /** Restores a previously saved bitmap; keys are trusted input. */
  static restore(keys: readonly ChunkKey[]): ExploredBitmap {
    const bitmap = new ExploredBitmap();
    for (const key of keys) bitmap.mark(key);
    return bitmap;
  }

  /** Replaces the bitmap's contents with the given keys. */
  load(keys: readonly ChunkKey[]): void {
    this.explored.clear();
    for (const key of keys) this.mark(key);
  }
}
