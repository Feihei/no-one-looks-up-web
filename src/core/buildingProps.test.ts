/**
 * The facade and rooftop props.
 *
 * The props are what turn a textured box into a building someone lives in, so
 * the rules they follow are pinned by relations: the wall props hang on the
 * facade plane, the roof props stand on the wall top, the condenser grid is
 * capped so one building cannot end up tiled with them, and the props of two
 * neighbouring houses never read as one repeated set.
 */

import { describe, expect, it } from 'vitest';

import { BlockType } from './layoutGraph';
import { roofProfile, roofRise } from './roof';
import {
  AC_DEPTH,
  APARTMENT_AC_CAP,
  AWNING_MOUNT,
  VILLAGE_AC_CAP,
  type PropBuilding,
  planBuildingProps,
} from './buildingProps';
import { facadeDims } from './facade';

/** A row of buildings of one kind, spread along a street. */
function row(kind: BlockType, count: number, width: number, depth: number, height: number): PropBuilding[] {
  const buildings: PropBuilding[] = [];
  for (let i = 0; i < count; i++) {
    buildings.push({
      kind,
      x: 12.5 + i * 6.3,
      z: 40.25 + i * 0.11,
      width,
      depth,
      height,
      yaw: 0,
    });
  }
  return buildings;
}

/** The wall top of a building: the walls are snapped to whole floors. */
function wallTop(building: PropBuilding): number {
  const dims = facadeDims(
    building.kind === BlockType.Apartment
      ? 'apartment'
      : building.kind === BlockType.Factory
        ? 'factory'
        : building.kind === BlockType.UrbanVillage
          ? 'urban_village'
          : 'old_city',
  );
  return Math.max(1, Math.round(building.height / dims.floor)) * dims.floor;
}

describe('the building props', () => {
  it('is a pure function of where the building stands', () => {
    const building = row(BlockType.OldCity, 1, 6, 5, 6)[0];
    expect(planBuildingProps(building)).toEqual(planBuildingProps(building));

    // ... and two neighbours do not end up with the same set.
    const [first, second] = row(BlockType.OldCity, 2, 6, 5, 6);
    expect(planBuildingProps(first)).not.toEqual(planBuildingProps(second));
  });

  it('hangs the wall props on the facade plane', () => {
    for (const building of row(BlockType.OldCity, 12, 6, 5, 6)) {
      for (const prop of planBuildingProps(building)) {
        if (prop.kind !== 'awning' && prop.kind !== 'downspout') continue;
        // The facade plane is at -depth / 2: the street side of the block.
        expect(prop.across).toBeCloseTo(-building.depth * 0.5, 6);
      }
    }
  });

  it('hangs the condensers just off the wall', () => {
    for (const building of row(BlockType.Apartment, 8, 30, 13, 18)) {
      for (const prop of planBuildingProps(building)) {
        if (prop.kind !== 'ac_unit') continue;
        // The box sticks out by its own depth, and not one millimetre more:
        // a condenser hanging in the air reads as a mistake.
        expect(prop.across).toBeCloseTo(-building.depth * 0.5 - AC_DEPTH * 0.5, 6);
        expect(prop.size[2]).toBeCloseTo(AC_DEPTH, 6);
      }
    }
  });

  it('stands the roof props on the wall top', () => {
    for (const building of row(BlockType.Apartment, 8, 30, 13, 18)) {
      const top = wallTop(building);
      for (const prop of planBuildingProps(building)) {
        if (prop.kind !== 'water_tank' && prop.kind !== 'stair_box') continue;
        expect(prop.base).toBeCloseTo(top, 6);
        // And they stay inside the deck.
        expect(Math.abs(prop.along)).toBeLessThanOrEqual(building.width * 0.45);
        expect(Math.abs(prop.across)).toBeLessThanOrEqual(building.depth * 0.45);
      }
    }
  });

  it('caps the condenser grid', () => {
    // A twelve-bay, six-floor slab would tile its whole wall with boxes at a
    // 0.18 roll, so the grid is capped.
    const apartments = row(BlockType.Apartment, 8, 40, 13, 18);
    for (const building of apartments) {
      const condensers = planBuildingProps(building).filter((p) => p.kind === 'ac_unit').length;
      expect(condensers).toBeLessThanOrEqual(APARTMENT_AC_CAP);
    }
    for (const building of row(BlockType.UrbanVillage, 8, 7, 8, 9)) {
      const condensers = planBuildingProps(building).filter((p) => p.kind === 'ac_unit').length;
      expect(condensers).toBeLessThanOrEqual(VILLAGE_AC_CAP);
    }
  });

  it('gives the stair to some houses and never to a single-storey one', () => {
    // Nearly half the houses used to carry a stair, so a lane read as a row
    // of stair towers. It is a fixture some houses have, not a feature of
    // the style -- and a one-storey house has nothing for it to climb to.
    const houses = row(BlockType.UrbanVillage, 90, 7, 8, 9);
    const withStair = houses.filter((b) => planBuildingProps(b).some((p) => p.kind === 'external_stair'));
    const share = withStair.length / houses.length;
    expect(share).toBeGreaterThan(0.08);
    expect(share).toBeLessThan(0.35);
    for (const house of row(BlockType.UrbanVillage, 30, 7, 8, 3)) {
      expect(planBuildingProps(house).some((p) => p.kind === 'external_stair')).toBe(false);
    }
  });

  it('varies the stair from house to house', () => {
    // Position, and how far it climbs: a row of stairs that all hug the same
    // party wall and all run to the roof is one stair repeated.
    const stairs = row(BlockType.UrbanVillage, 90, 7, 8, 12)
      .map((b) => ({ b, flights: planBuildingProps(b).filter((p) => p.kind === 'external_stair') }))
      .filter((s) => s.flights.length > 0);
    const floors = 4;
    const heights = new Set(stairs.map((s) => s.flights.length));
    // Some run on to the roof deck, some stop at a door below it.
    expect(heights.has(floors)).toBe(true);
    expect([...heights].some((h) => h < floors)).toBe(true);
    // Some stand against a party wall, some in the middle of the frontage.
    const fromEnd = stairs.map((s) => Math.abs(s.b.width * 0.5) - Math.abs(s.flights[0].along));
    expect(fromEnd.some((d) => d < 0.6)).toBe(true);
    expect(fromEnd.some((d) => d > 1.5)).toBe(true);

    for (const { b, flights } of stairs) {
      // Every stair starts on the ground and its storeys stack without a gap.
      const bases = flights.map((f) => f.base).sort((x, y) => x - y);
      expect(bases[0]).toBeCloseTo(0, 6);
      for (let i = 1; i < bases.length; i++) {
        expect(bases[i] - bases[i - 1]).toBeCloseTo(3.0, 6);
      }
      expect(bases.length).toBeLessThanOrEqual(floors);
      // One stair, one line: every storey stands over the same spot.
      for (const flight of flights) expect(flight.along).toBeCloseTo(flights[0].along, 6);

      // Nothing else hangs inside the stair cage.
      for (const prop of planBuildingProps(b)) {
        if (prop.kind !== 'awning' && prop.kind !== 'ac_unit') continue;
        expect(Math.abs(prop.along - flights[0].along)).toBeGreaterThan(0.5 + prop.size[0] * 0.5);
      }
    }
  });

  it('puts the awnings and balconies only where they belong', () => {
    // The apartment hangs balconies, the old city and the village hang
    // awnings, and the factory hangs neither.
    const apartments = row(BlockType.Apartment, 8, 30, 13, 18).flatMap(planBuildingProps);
    expect(apartments.filter((p) => p.kind === 'balcony').length).toBeGreaterThan(0);
    expect(apartments.filter((p) => p.kind === 'awning').length).toBe(0);

    const factory = row(BlockType.Factory, 4, 50, 50, 24).flatMap(planBuildingProps);
    expect(factory.filter((p) => p.kind === 'awning' || p.kind === 'balcony').length).toBe(0);
    // The factory's stack is the tall one.
    for (const prop of factory.filter((p) => p.kind === 'chimney')) {
      expect(prop.size[1]).toBeGreaterThan(5);
    }
  });

  it('hangs the awnings at the shopfront height', () => {
    for (const building of row(BlockType.OldCity, 12, 6, 5, 6)) {
      for (const prop of planBuildingProps(building)) {
        if (prop.kind !== 'awning') continue;
        expect(prop.base).toBeCloseTo(AWNING_MOUNT, 6);
      }
    }
  });

  it('stands the factory plant on the deck, clear of itself', () => {
    // The factory's roof is flat in this build, so the plant is what makes
    // the skyline: a cooling tower or two, a steel rack, the stack and the
    // vents, all on the wall top and inside the curb.
    const buildings = row(BlockType.Factory, 12, 50, 50, 24);
    let racks = 0;
    for (const building of buildings) {
      const plant = planBuildingProps(building).filter(
        (p) =>
          p.kind === 'cooling_tower' ||
          p.kind === 'roof_frame' ||
          p.kind === 'roof_vent' ||
          p.kind === 'chimney',
      );
      const top = wallTop(building);
      expect(plant.length).toBeGreaterThan(0);
      for (const prop of plant) {
        expect(prop.base).toBeCloseTo(top, 6);
        // The deck's usable edge is the inner face of the 0.25 m curb.
        expect(Math.abs(prop.along) + prop.size[0] * 0.5).toBeLessThanOrEqual(building.width * 0.5 - 0.25 + 1e-9);
        expect(Math.abs(prop.across) + prop.size[2] * 0.5).toBeLessThanOrEqual(
          building.depth * 0.5 - 0.25 + 1e-9,
        );
      }
      // A shed is a plant room, not a tank: at least one cooling tower.
      expect(plant.filter((p) => p.kind === 'cooling_tower').length).toBeGreaterThanOrEqual(1);
      if (plant.some((p) => p.kind === 'roof_frame')) racks++;
      // No piece is drawn through another: bounding circles stay apart.
      for (let i = 0; i < plant.length; i++) {
        for (let j = i + 1; j < plant.length; j++) {
          const a = plant[i];
          const b = plant[j];
          const ra = 0.5 * Math.hypot(a.size[0], a.size[2]);
          const rb = 0.5 * Math.hypot(b.size[0], b.size[2]);
          expect(Math.hypot(a.along - b.along, a.across - b.across)).toBeGreaterThan(ra + rb);
        }
      }
    }
    // The rack is a fixture most sheds have, not every one of them.
    expect(racks).toBeGreaterThan(0);
    expect(racks).toBeLessThan(buildings.length);
  });

  it('keeps the props over their own building', () => {
    // Nothing may drift into the street: the street is the negative space
    // between the blocks, and a prop standing in it is a pole in the walker's
    // way. The awning is the one exception -- it hangs over the pavement on
    // purpose, a metre out.
    for (const building of row(BlockType.UrbanVillage, 12, 7, 8, 9)) {
      for (const prop of planBuildingProps(building)) {
        const reach = prop.kind === 'awning' ? 1.0 : 0.4;
        expect(prop.across).toBeGreaterThan(-building.depth * 0.5 - reach);
        expect(Math.abs(prop.along)).toBeLessThanOrEqual(building.width * 0.5 + 0.2);
      }
    }
  });

  it('raises the TV antenna above the tallest ridge, clear of the stove pipe', () => {
    const houses = row(BlockType.OldCity, 40, 6, 5, 6);
    let masts = 0;
    for (const building of houses) {
      const top = wallTop(building);
      const props = planBuildingProps(building);
      for (const prop of props) {
        if (prop.kind !== 'tv_antenna') continue;
        masts++;
        // The mast clears the tallest gable variant, so it always reads
        // above the roofline instead of drowning in the slope.
        expect(prop.base + prop.size[1]).toBeGreaterThan(top + roofRise(roofProfile('old_city'), 1));
        // It stands on the ridge itself.
        expect(prop.across).toBe(0);
        // The stove pipe keeps its own stretch of ridge.
        for (const pipe of props) {
          if (pipe.kind !== 'chimney') continue;
          expect(Math.abs(pipe.along - prop.along)).toBeGreaterThanOrEqual(1.2);
        }
      }
    }
    // A fixture some houses have, not a feature of the style.
    expect(masts).toBeGreaterThan(0);
    expect(masts).toBeLessThan(houses.length);
  });

  it('puts the rooftop clutter on the deck, clear of what is already there', () => {
    // The village deck carries an antenna and a solar heater; the apartment
    // deck carries solar heaters beside its tanks and bulkhead. All of them
    // hug the parapet on the facade side, where the street can read them.
    for (const [, buildings] of [
      [BlockType.UrbanVillage, row(BlockType.UrbanVillage, 40, 7, 8, 9)],
      [BlockType.Apartment, row(BlockType.Apartment, 12, 30, 13, 18)],
    ] as const) {
      let heaters = 0;
      for (const building of buildings) {
        const top = wallTop(building);
        const face = -building.depth * 0.5;
        const props = planBuildingProps(building);
        const deck = props.filter(
          (p) => p.kind === 'tv_antenna' || p.kind === 'solar_heater' || p.kind === 'water_tank' || p.kind === 'stair_box',
        );
        for (const prop of deck) {
          if (prop.kind !== 'tv_antenna' && prop.kind !== 'solar_heater') continue;
          heaters++;
          // On the deck, by the parapet on the facade side, inside the
          // footprint.
          expect(prop.base).toBeCloseTo(top, 6);
          expect(prop.across).toBeGreaterThan(face);
          expect(prop.across).toBeLessThan(0);
          expect(Math.abs(prop.along)).toBeLessThanOrEqual(building.width * 0.45);
        }
        // No new piece is drawn through another: the antenna and the heater
        // keep clear of every deck prop by bounding circles. (The tank and
        // the bulkhead never met this rule between themselves; pinning them
        // now is a separate change.)
        for (let i = 0; i < deck.length; i++) {
          for (let j = i + 1; j < deck.length; j++) {
            const a = deck[i];
            const b = deck[j];
            if (a.kind !== 'tv_antenna' && a.kind !== 'solar_heater' && b.kind !== 'tv_antenna' && b.kind !== 'solar_heater') continue;
            const ra = 0.5 * Math.hypot(a.size[0], a.size[2]);
            const rb = 0.5 * Math.hypot(b.size[0], b.size[2]);
            expect(Math.hypot(a.along - b.along, a.across - b.across)).toBeGreaterThan(ra + rb);
          }
        }
      }
      expect(heaters).toBeGreaterThan(0);
      expect(heaters).toBeLessThan(buildings.length * 2);
    }
  });
});
