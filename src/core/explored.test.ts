import { describe, expect, it } from 'vitest';

import { ExploredBitmap, chunkKey } from './explored';
import { GRID_CELLS } from './constants';

describe('explored bitmap', () => {
  it('tracks new keys once', () => {
    const bitmap = new ExploredBitmap();
    expect(bitmap.mark({ x: 3, z: 4 })).toBe(true);
    expect(bitmap.mark({ x: 3, z: 4 })).toBe(false);
    expect(bitmap.isExplored({ x: 3, z: 4 })).toBe(true);
    expect(bitmap.length).toEqual(1);
    expect(bitmap.fraction).toBeGreaterThan(0);
    expect(bitmap.isComplete).toBe(false);
  });

  it('requires every chunk for completion', () => {
    const bitmap = new ExploredBitmap();
    const total = GRID_CELLS * GRID_CELLS;
    for (let i = 0; i < total; i++) {
      bitmap.mark({ x: i % GRID_CELLS, z: Math.floor(i / GRID_CELLS) });
    }
    expect(bitmap.isComplete).toBe(true);
    expect(Math.abs(bitmap.fraction - 1.0)).toBeLessThan(1e-6);
  });

  it('round trips through sorted keys', () => {
    const bitmap = new ExploredBitmap();
    for (const k of [
      { x: 7, z: 2 },
      { x: 0, z: 0 },
      { x: 39, z: 39 },
      { x: 7, z: 2 },
    ]) {
      bitmap.mark(k);
    }
    const restored = ExploredBitmap.restore(bitmap.sortedKeys());
    expect(restored.length).toEqual(bitmap.length);
    for (const key of bitmap.sortedKeys()) {
      expect(restored.isExplored(key)).toBe(true);
    }
    expect(bitmap.sortedKeys()).toEqual([
      { x: 0, z: 0 },
      { x: 7, z: 2 },
      { x: 39, z: 39 },
    ]);
  });

  it('maps a world position to its chunk', () => {
    expect(chunkKey(0, 0)).toEqual({ x: 0, z: 0 });
    expect(chunkKey(49.9, 50)).toEqual({ x: 0, z: 1 });
    expect(chunkKey(-1, -51)).toEqual({ x: -1, z: -2 });
  });
});
