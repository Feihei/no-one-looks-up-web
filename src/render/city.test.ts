/**
 * The winding of the city geometry, and the shape of the roofs.
 *
 * A wall is only drawn on the side its normal points at: the front-face
 * culling keeps that side and drops the other. A block whose side walls are
 * wound the wrong way round is therefore culled from the outside — the street
 * looks straight through it to the wall behind, the building reads as a flat
 * card and the silhouette loses half the block's depth.
 *
 * The roofs are pinned separately: the skyline is the strip the camera
 * watches (ADR-0001), so the gable's ridge has to run along the facade, the
 * gable has to be a closed shell, the sawtooth teeth have to tile the
 * frontage, and the parapet has to stay a thin ring around a deck.
 *
 * The invariants these tests hold:
 * - the winding of a triangle and the normal it is shaded with agree,
 * - the normal of a face is the face's own normal, and
 * - every side wall is drawn on its own side of the block.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { BlockType } from '../core/layoutGraph';
import { type PlacedBuilding } from '../core/placement';
import { PARAPET_WALL, roofProfile, roofRise, roofTeeth } from '../core/roof';
import { Season, seasonParams } from '../core/season';
import { buildBuildingPropsGeometry } from './buildingProps';
import { buildCityGeometry, type CityPlan } from './city';

/** One building of every style, at a few angles. */
const BUILDINGS: PlacedBuilding[] = [
  { kind: BlockType.OldCity, blockId: 0, x: 0, z: 0, width: 6, depth: 5, height: 9, yaw: 0 },
  { kind: BlockType.Apartment, blockId: 1, x: 20, z: 10, width: 30, depth: 13, height: 18, yaw: 0.7 },
  { kind: BlockType.Factory, blockId: 2, x: -40, z: 30, width: 50, depth: 50, height: 24, yaw: 1.3 },
  { kind: BlockType.UrbanVillage, blockId: 3, x: 12, z: -25, width: 7, depth: 8, height: 10, yaw: -2.1 },
];

/** A plan with the given buildings and nothing else. */
function plan(buildings: PlacedBuilding[]): CityPlan {
  return {
    buildings,
    band: { buildings: [], trees: [], squares: [], cuts: [] },
    season: seasonParams(Season.Summer),
  };
}

/** One triangle of a geometry: the corners and the normals they carry. */
interface Triangle {
  corners: THREE.Vector3[];
  /** The normal the triangle's winding gives it. */
  winding: THREE.Vector3;
  /** The normal the triangle is shaded with. */
  shading: THREE.Vector3;
}

/** The triangles of a geometry, in the order they were pushed. */
function triangles(geometry: THREE.BufferGeometry): Triangle[] {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const index = geometry.index;
  if (!index) throw new Error('the city geometry has to be indexed');
  const out: Triangle[] = [];
  for (let i = 0; i + 2 < index.count; i += 3) {
    const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const corners = ids.map((id) => new THREE.Vector3().fromBufferAttribute(position, id));
    const winding = new THREE.Vector3()
      .subVectors(corners[1], corners[0])
      .cross(new THREE.Vector3().subVectors(corners[2], corners[0]))
      .normalize();
    const shading = new THREE.Vector3();
    for (const k of [0, 1, 2]) {
      shading.add(new THREE.Vector3().fromBufferAttribute(normal, ids[k]));
    }
    out.push({ corners, winding, shading: shading.normalize() });
  }
  return out;
}

/** The centre of a triangle. */
function centre(triangle: Triangle): THREE.Vector3 {
  const sum = new THREE.Vector3();
  for (const corner of triangle.corners) sum.add(corner);
  return sum.divideScalar(triangle.corners.length);
}

/**
 * Whether a geometry is a closed shell.
 *
 * A closed shell has no open edge: every directed edge has exactly one
 * partner running the other way. One missing face is a hole you look the sky
 * through -- the gable's soffit was missing once, and from under the overhang
 * the only thing between the walker and the sky was a back face the
 * rasteriser culls.
 */
function isClosedShell(geometry: THREE.BufferGeometry): boolean {
  const position = geometry.attributes.position;
  const index = geometry.index;
  if (!index) return false;
  const key = (v: THREE.Vector3): string =>
    `${Math.round(v.x * 1024)},${Math.round(v.y * 1024)},${Math.round(v.z * 1024)}`;
  const edges = new Map<string, number>();
  for (let i = 0; i + 2 < index.count; i += 3) {
    const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const points = ids.map((id) => new THREE.Vector3().fromBufferAttribute(position, id));
    for (let k = 0; k < 3; k++) {
      const edge = `${key(points[k])}|${key(points[(k + 1) % 3])}`;
      edges.set(edge, (edges.get(edge) ?? 0) + 1);
    }
  }
  for (const [edge, count] of edges) {
    if (count !== 1) return false;
    const [a, b] = edge.split('|');
    if ((edges.get(`${b}|${a}`) ?? 0) !== 1) return false;
  }
  return true;
}

/** One building of one style, square to the axes. */
function oneBuilding(kind: BlockType, width: number, depth: number, height: number): PlacedBuilding {
  return { kind, blockId: 0, x: 0, z: 0, width, depth, height, yaw: 0 };
}

describe('the city geometry', () => {
  it('keeps every wall on the side its normal points at', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    const buffers = [...city.facades.map((f) => f.geometry), city.roofs];
    for (const geometry of buffers) {
      const list = triangles(geometry);
      expect(list.length).toBeGreaterThan(0);
      // A wall wound against its normal is culled from the outside: the block
      // loses the face and the street sees through it.
      const inverted = list.filter((t) => t.winding.dot(t.shading) <= 0);
      expect(inverted).toHaveLength(0);
    }
  });

  it('gives every face the normal of the face it is on', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    for (const geometry of [...city.facades.map((f) => f.geometry), city.roofs]) {
      for (const triangle of triangles(geometry)) {
        // The normal of a face is perpendicular to the face's own plane; a
        // normal that belongs to another face of the same box lights the wall
        // as if it were turned sideways.
        const edge = new THREE.Vector3().subVectors(triangle.corners[1], triangle.corners[0]);
        const other = new THREE.Vector3().subVectors(triangle.corners[2], triangle.corners[0]);
        const planeNormal = new THREE.Vector3().crossVectors(edge, other).normalize();
        expect(Math.abs(planeNormal.dot(triangle.shading))).toBeCloseTo(1, 6);
      }
    }
  });

  it('draws every side wall on its own side of the block', () => {
    // A block that is square to the axes: the side walls are then the faces
    // whose centre sits at one of the four half-extents.
    const building: PlacedBuilding = {
      kind: BlockType.OldCity,
      blockId: 0,
      x: 0,
      z: 0,
      width: 6,
      depth: 5,
      height: 9,
      yaw: 0,
    };
    const city = buildCityGeometry(plan([building]));
    const list = triangles(city.facades[0].geometry);

    // The wall drawn towards +X has to be the one on the +X side of the
    // block. A block whose flanks are wound inside out draws them the other
    // way round: the wall vanishes from the outside and the street looks
    // through the block to the wall behind it.
    const sides: [THREE.Vector3, number][] = [
      [new THREE.Vector3(1, 0, 0), building.width * 0.5],
      [new THREE.Vector3(-1, 0, 0), -building.width * 0.5],
      [new THREE.Vector3(0, 0, 1), building.depth * 0.5],
      [new THREE.Vector3(0, 0, -1), -building.depth * 0.5],
    ];
    for (const [direction, offset] of sides) {
      const drawn = list.filter((t) => t.winding.dot(direction) > 0.999);
      expect(drawn.length).toBeGreaterThan(0);
      for (const triangle of drawn) {
        const at = centre(triangle);
        const axis = direction.x !== 0 ? at.x : at.z;
        expect(axis).toBeCloseTo(offset, 3);
      }
    }
  });

  it('seats the roof on the wall top instead of floating above it', () => {
    // A height that is not a whole number of floors: the walls snap to the
    // floor grid, so a roof on the raw height would hang in the air with a
    // strip of sky under it.
    const building: PlacedBuilding = {
      kind: BlockType.OldCity,
      blockId: 0,
      x: 0,
      z: 0,
      width: 6,
      depth: 5,
      height: 4.38,
      yaw: 0,
    };
    const city = buildCityGeometry(plan([building]));

    // The wall top: the highest point of the faces that stand on the ground.
    const walls = triangles(city.facades[0].geometry).filter(
      (t) => Math.min(...t.corners.map((c) => c.y)) === 0,
    );
    expect(walls.length).toBeGreaterThan(0);
    const wallTop = Math.max(...walls.flatMap((t) => t.corners.map((c) => c.y)));

    // The roof starts on the wall top and never dips below it.
    const roofTriangles = triangles(city.roofs);
    expect(roofTriangles.length).toBeGreaterThan(0);
    expect(Math.min(...roofTriangles.flatMap((t) => t.corners.map((c) => c.y)))).toBeCloseTo(wallTop, 3);
  });
});

describe('the roofs', () => {
  it('gives the old city a ridge along the facade, with eaves overhanging', () => {
    const building = oneBuilding(BlockType.OldCity, 6, 5, 6);
    const city = buildCityGeometry(plan([building]));
    const roof = triangles(city.roofs);
    expect(roof.length).toBeGreaterThan(0);

    // The ridge: the highest points of the roof, all on the building's
    // centre line across the depth. The building faces +z, so the ridge runs
    // along x and the gable ends face the side streets.
    const top = Math.max(...roof.flatMap((t) => t.corners.map((c) => c.y)));
    const ridge = roof.flatMap((t) => t.corners).filter((c) => Math.abs(c.y - top) < 1e-6);
    expect(ridge.length).toBeGreaterThan(0);
    for (const point of ridge) {
      expect(Math.abs(point.z)).toBeLessThan(1e-6);
    }

    // The eaves overhang the wall on both sides of the depth.
    const reach = Math.max(...roof.flatMap((t) => t.corners.map((c) => Math.abs(c.z))));
    expect(reach).toBeGreaterThan(building.depth * 0.5);
    expect(reach).toBeLessThan(building.depth * 0.75);
  });

  it('closes the gable into a shell', () => {
    // From under the eave the only thing between the walker and the sky
    // would be a back face the rasteriser culls.
    const city = buildCityGeometry(plan([oneBuilding(BlockType.OldCity, 6, 5, 6)]));
    expect(isClosedShell(city.roofs)).toBe(true);
  });

  it('tiles the factory roof with sawtooth teeth', () => {
    const building = oneBuilding(BlockType.Factory, 50, 50, 24);
    const city = buildCityGeometry(plan([building]));
    const roof = triangles(city.roofs);
    const profile = roofProfile('factory');
    const { count } = roofTeeth(profile, building.width);
    expect(count).toBeGreaterThan(1);

    // The teeth repeat along the facade, and each tooth's glazed face stands
    // upright: a vertical face is a face whose three corners share one x.
    const vertical = roof.filter((t) => {
      const xs = t.corners.map((c) => c.x);
      return Math.abs(Math.max(...xs) - Math.min(...xs)) < 1e-6;
    });
    // The glazed face is a quad, so it is two triangles per tooth.
    expect(vertical.length).toBe(count * 2);
    // The teeth cover the frontage edge to edge.
    const span = Math.max(...roof.flatMap((t) => t.corners.map((c) => c.x))) -
      Math.min(...roof.flatMap((t) => t.corners.map((c) => c.x)));
    expect(span).toBeCloseTo(building.width, 3);
  });

  it('keeps the parapet a thin ring around a deck', () => {
    const building = oneBuilding(BlockType.Apartment, 30, 13, 18);
    const city = buildCityGeometry(plan([building]));
    const roof = triangles(city.roofs);

    // The deck: a horizontal face at the wall top.
    const decks = roof.filter((t) => Math.abs(t.shading.y) > 0.999);
    expect(decks.length).toBeGreaterThan(0);
    const deck = decks[0];
    const deckY = deck.corners[0].y;

    // The ring stands on the deck and its walls are thin: a baked ring would
    // scale its thickness with the building.
    const ring = roof.filter((t) => Math.abs(t.shading.y) < 0.999);
    expect(ring.length).toBeGreaterThan(0);
    const highest = Math.max(...ring.flatMap((t) => t.corners.map((c) => c.y)));
    expect(highest).toBeGreaterThan(deckY);
    // The rise is the profile's rise, jittered by the facade variant.
    const rise = roofRise(roofProfile('apartment'), 0);
    expect(highest - deckY).toBeGreaterThan(rise * 0.8);
    expect(highest - deckY).toBeLessThan(rise * 1.3);
    expect(PARAPET_WALL).toBeLessThan(building.depth * 0.1);
  });

  it('keeps the roof itself bare', () => {
    // The gable is a closed shell of five faces -- two slopes, two gable
    // ends and the soffit -- and nothing else: a box hanging in a slope
    // would read as a mistake.
    const oldCity = buildCityGeometry(plan([oneBuilding(BlockType.OldCity, 6, 5, 6)]));
    expect(triangles(oldCity.roofs).length).toBe(8);

    // The parapet is a deck and a ring of four walls: one quad plus four
    // boxes of five faces, two triangles each. The roof's own clutter --
    // water tanks, stair bulkheads -- belongs to the building, not to the
    // roof, and is planned per building.
    const apartment = buildCityGeometry(plan([oneBuilding(BlockType.Apartment, 30, 13, 18)]));
    expect(triangles(apartment.roofs).length).toBe(2 + 4 * 5 * 2);
  });
});

describe('the facade props', () => {
  it('draws every fixture on the side its normal points at', () => {
    // The wall-mounted props are baked in the street frame, which is the
    // building's frame mirrored: a mirror reverses the winding, so a prop
    // drawn without the reversal is culled from the outside and vanishes.
    const world = plan(BUILDINGS);
    const fixtures = buildBuildingPropsGeometry(world.buildings);
    const list = triangles(fixtures);
    expect(list.length).toBeGreaterThan(0);
    const inverted = list.filter((t) => t.winding.dot(t.shading) <= 0);
    expect(inverted).toHaveLength(0);
  });

  it('gives every face the normal of the face it is on', () => {
    const world = plan(BUILDINGS);
    const fixtures = buildBuildingPropsGeometry(world.buildings);
    for (const triangle of triangles(fixtures)) {
      const edge = new THREE.Vector3().subVectors(triangle.corners[1], triangle.corners[0]);
      const other = new THREE.Vector3().subVectors(triangle.corners[2], triangle.corners[0]);
      const planeNormal = new THREE.Vector3().crossVectors(edge, other).normalize();
      expect(Math.abs(planeNormal.dot(triangle.shading))).toBeCloseTo(1, 6);
    }
  });
});
