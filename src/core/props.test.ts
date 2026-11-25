import { describe, expect, it } from 'vitest';

import { BlockType, type LayoutGraph } from './layoutGraph';
import {
  LAMP_MOUNT,
  LAMP_CHANCE,
  POLE_SPACING,
  VILLAGE_POLE_SPACING,
  WIRE_HEIGHTS,
  planStreetFurniture,
  poleSlots,
} from './props';

/** A world with one square block, so the curb lines are known. */
function squareWorld(): LayoutGraph {
  return {
    bounds: { x: 800, y: 800 },
    nodes: [],
    edges: [],
    blocks: [
      {
        id: 0,
        kind: BlockType.OldCity,
        cells: [],
        streetWidth: 8,
        isOuter: false,
        polygon: [
          { x: 100, y: 100 },
          { x: 300, y: 100 },
          { x: 300, y: 300 },
          { x: 100, y: 300 },
        ],
        perimeter: [
          { x: 100, y: 100 },
          { x: 300, y: 100 },
          { x: 300, y: 300 },
          { x: 100, y: 300 },
        ],
        edgeInsets: [4, 4, 4, 4],
        children: [],
      },
    ],
  };
}

describe('pole slots', () => {
  it('spaces the poles along the edge', () => {
    const slots = poleSlots(7, 0, 0, 120, false);
    // 120 m at 30 m spacing is four poles; the count never drops below two.
    expect(slots.length).toBe(4);
    expect(poleSlots(7, 0, 0, 20, false).length).toBe(2);
  });

  it('densifies the village line', () => {
    const village = poleSlots(7, 0, 0, 120, true);
    const ordinary = poleSlots(7, 0, 0, 120, false);
    expect(village.length).toBeGreaterThan(ordinary.length);
    expect(Math.round(120 / VILLAGE_POLE_SPACING)).toBe(village.length);
    expect(Math.round(120 / POLE_SPACING)).toBe(ordinary.length);
  });

  it('is deterministic per seed and edge', () => {
    expect(poleSlots(11, 3, 0, 90, false)).toEqual(poleSlots(11, 3, 0, 90, false));
    expect(poleSlots(11, 3, 0, 90, false)).not.toEqual(poleSlots(11, 4, 0, 90, false));
  });

  it('hangs a lamp on some poles only', () => {
    const slots = poleSlots(11, 0, 0, 600, false);
    const lamps = slots.filter((s) => s.lamp).length;
    expect(lamps).toBeGreaterThan(0);
    // The share is 45%; a line of twenty poles is nowhere near exact.
    expect(lamps / slots.length).toBeGreaterThan(LAMP_CHANCE - 0.25);
    expect(lamps / slots.length).toBeLessThan(LAMP_CHANCE + 0.25);
  });
});

describe('street furniture', () => {
  const furniture = planStreetFurniture(squareWorld(), 5);

  it('stands the poles on the block side of the curb', () => {
    expect(furniture.poles.length).toBeGreaterThan(0);
    for (const pole of furniture.poles) {
      // The block spans 100..300, so every pole is inside it, on the side of
      // the curb that belongs to the block.
      expect(pole.x).toBeGreaterThan(100);
      expect(pole.x).toBeLessThan(300);
      expect(pole.z).toBeGreaterThan(100);
      expect(pole.z).toBeLessThan(300);
    }
  });

  it('hangs the lamp heads over the roadway', () => {
    expect(furniture.lamps.length).toBeGreaterThan(0);
    for (const lamp of furniture.lamps) {
      expect(lamp.y).toBe(LAMP_MOUNT);
      // The head is farther from the block than its pole: it reaches out
      // over the street.
      const pole = furniture.poles.find((p) => p.x === lamp.poleX && p.z === lamp.poleZ);
      expect(pole).toBeDefined();
      const dx = lamp.x - lamp.poleX;
      const dz = lamp.z - lamp.poleZ;
      expect(Math.hypot(dx, dz)).toBeCloseTo(lamp.armLength, 5);
      expect(lamp.armLength).toBeGreaterThan(4);
    }
  });

  it('strings the wire runs between the poles of a line', () => {
    // Every span carries one wire per height.
    const spans = furniture.wires.length / WIRE_HEIGHTS.length;
    expect(Number.isInteger(spans)).toBe(true);
    expect(spans).toBe(furniture.poles.length - 4);
    for (const wire of furniture.wires) {
      expect(WIRE_HEIGHTS).toContain(wire.height);
    }
  });

  it('is deterministic per seed', () => {
    const again = planStreetFurniture(squareWorld(), 5);
    expect(again.poles).toEqual(furniture.poles);
    expect(again.lamps).toEqual(furniture.lamps);
    expect(again.wires).toEqual(furniture.wires);
  });
});
