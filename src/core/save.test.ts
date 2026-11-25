import { describe, expect, it } from 'vitest';

import { ExploredBitmap } from './explored';
import {
  SAVE_VERSION,
  captureSave,
  exploredBitmap,
  parseSave,
  serializeSave,
} from './save';
import { Season } from './season';

describe('save format', () => {
  it('round trips bit exactly', () => {
    const bitmap = new ExploredBitmap();
    for (const k of [
      { x: 20, z: 20 },
      { x: 0, z: 0 },
      { x: 39, z: 39 },
      { x: 22, z: 20 },
    ]) {
      bitmap.mark(k);
    }
    const original = captureSave(
      0x48454144,
      Season.Summer,
      bitmap,
      [1123.5, 987.25],
      1.2345,
    );
    const parsed = parseSave(serializeSave(original));
    expect(parsed).toEqual(original);
    expect(parsed.version).toEqual(SAVE_VERSION);

    const restored = exploredBitmap(parsed);
    expect(restored.length).toEqual(bitmap.length);
    for (const key of bitmap.sortedKeys()) {
      expect(restored.isExplored(key)).toBe(true);
    }
  });

  it('rejects a malformed payload', () => {
    expect(() => parseSave('{"seed":1}')).toThrow();
    expect(() => parseSave('{"version":1,"seed":1,"season":"Monsoon","explored":[],"playerPos":[0,0],"playerYaw":0}')).toThrow();
    expect(() => parseSave('not json')).toThrow();
  });

  it('keeps an unknown version detectable', () => {
    const json = JSON.stringify({
      version: 999,
      seed: 1,
      season: Season.Summer,
      explored: [],
      playerPos: [0, 0],
      playerYaw: 0,
    });
    const parsed = parseSave(json);
    expect(parsed.version).toEqual(999);
    expect(parsed.version).not.toEqual(SAVE_VERSION);
  });
});
