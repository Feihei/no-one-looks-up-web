import { describe, expect, it } from 'vitest';

import { BlockType, type LayoutGraph } from './layoutGraph';
import {
  CROSSARM_MOUNT,
  CROSSARM_YAW_JITTER,
  LAMP_ARM_LENGTH,
  LAMP_MOUNT,
  LAMP_CHANCE,
  LONG_LAMP_MOUNT,
  LONG_LAMP_PLATE,
  OVERHEAD_MIN_CLEARANCE,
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

  it('never puts a short bracket and a long one on the same pole', () => {
    // The long bracket is the one that reaches over the roadway, so a pole
    // that already carries the short bracket keeps it: two brackets on one
    // pole read as a repair, not a street.
    for (const village of [false, true]) {
      for (const slot of poleSlots(3, 0, 0, 300, village)) {
        expect(slot.longLamp && slot.lamp).toBe(false);
      }
    }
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

  it('reaches the short lamp heads out over the roadway', () => {
    expect(furniture.lamps.length).toBeGreaterThan(0);
    // The block's centre: a head hangs towards the street, so it is farther
    // from the centre than the pole it hangs from.
    const centre = { x: 200, z: 200 };
    for (const lamp of furniture.lamps) {
      expect(lamp.y).toBe(LAMP_MOUNT);
      const pole = furniture.poles.find((p) => p.x === lamp.poleX && p.z === lamp.poleZ);
      expect(pole).toBeDefined();
      const dx = lamp.x - lamp.poleX;
      const dz = lamp.z - lamp.poleZ;
      // The bracket is a fixed fixture, not a stretchable arm: it reaches the
      // same distance on every street.
      expect(Math.hypot(dx, dz)).toBeCloseTo(LAMP_ARM_LENGTH, 5);
      const before = Math.hypot(pole!.x - centre.x, pole!.z - centre.z);
      const after = Math.hypot(lamp.x - centre.x, lamp.z - centre.z);
      expect(after).toBeGreaterThan(before);
    }
  });

  it('lays the crossarms square across the street', () => {
    expect(furniture.poles.length).toBeGreaterThan(0);
    for (const pole of furniture.poles) {
      // The crossarm's own axis points across the street, so it is
      // perpendicular to the edge the pole stands on -- give or take the
      // per-pole yaw, so a row of poles does not read as stamped copies.
      const dx = Math.cos(pole.crossarmYaw);
      const dz = -Math.sin(pole.crossarmYaw);
      const edge = edgeDirection(pole);
      const across = Math.abs(dx * edge.ux + dz * edge.uz);
      expect(across).toBeLessThan(Math.sin(CROSSARM_YAW_JITTER) + 1e-6);
    }
  });

  it('meets the wire run on the crossarm', () => {
    // The top wire hangs at the crossarm's own height: the run lands on the
    // beam instead of floating above a bare pole.
    expect(Math.max(...WIRE_HEIGHTS)).toBeCloseTo(CROSSARM_MOUNT, 6);
  });

  it('hangs the long brackets over the roadway, clear of the camera', () => {
    expect(furniture.longLamps.length).toBeGreaterThan(0);
    for (const lamp of furniture.longLamps) {
      const pole = furniture.poles.find((p) => p.x === lamp.poleX && p.z === lamp.poleZ);
      expect(pole).toBeDefined();
      // A pole with the short bracket keeps it.
      expect(pole!.lamp).toBe(false);
      expect(lamp.y).toBe(LONG_LAMP_MOUNT);
      // The bracket's lowest point is its mount plate, and it stays well
      // above the camera's line.
      expect(lamp.y - LONG_LAMP_PLATE).toBeGreaterThanOrEqual(OVERHEAD_MIN_CLEARANCE);
      // It reaches further out over the road than the short bracket does.
      expect(Math.hypot(lamp.x - lamp.poleX, lamp.z - lamp.poleZ)).toBeGreaterThan(LAMP_ARM_LENGTH);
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
    expect(again.longLamps).toEqual(furniture.longLamps);
    expect(again.wires).toEqual(furniture.wires);
  });
});

/**
 * The direction of the block edge a pole stands closest to.
 *
 * The crossarm lies square across the street, so it is perpendicular to the
 * edge the pole line runs along.
 */
function edgeDirection(pole: { x: number; z: number }): { ux: number; uz: number } {
  const perimeter = squareWorld().blocks[0].perimeter;
  let best = { ux: 1, uz: 0 };
  let bestDistance = Infinity;
  for (let i = 0; i < perimeter.length; i++) {
    const a = perimeter[i];
    const b = perimeter[(i + 1) % perimeter.length];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const length = Math.hypot(dx, dz);
    const ux = dx / length;
    const uz = dz / length;
    const distance = Math.abs((pole.x - a.x) * uz - (pole.z - a.y) * ux);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { ux, uz };
    }
  }
  return best;
}
