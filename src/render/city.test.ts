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
 * gable has to be a closed shell, and the parapet -- the factory's roof in
 * this build -- has to stay a thin ring around a deck.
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
import { type FacadeStyle } from '../core/facade';
import { PARAPET_WALL, RIDGE_CAP, roofProfile, roofRise } from '../core/roof';
import { Season, seasonParams } from '../core/season';
import { STAIR_REACH } from '../core/stair';
import { planBuildingProps } from '../core/buildingProps';
import { buildBuildingPropsGeometry } from './buildingProps';
import { buildCityGeometry, type CityPlan, type RoofSurface } from './city';
import { paneRects, plasterPatch } from './facadeTexture';
import { ROOF_TILE_METERS } from './roofTexture';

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

/**
 * The triangles of one roof surface: the triangles inside the geometry group
 * that is drawn with that surface's material.
 */
function surfaceTriangles(city: ReturnType<typeof buildCityGeometry>, surface: RoofSurface): Triangle[] {
  const material = city.roofSurfaces.indexOf(surface);
  expect(material).toBeGreaterThanOrEqual(0);
  const group = city.roofs.groups.find((g) => g.materialIndex === material);
  expect(group).toBeDefined();
  const all = triangles(city.roofs);
  // The triangles are listed in index order, three indices each.
  return all.slice(group!.start / 3, (group!.start + group!.count) / 3);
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
      // Only the walls themselves: the ones standing on the ground. The
      // bargeboard on a gable end faces the same way and sits a little
      // outside the wall, and is checked on its own below.
      const drawn = list.filter(
        (t) => t.winding.dot(direction) > 0.999 && Math.min(...t.corners.map((c) => c.y)) === 0,
      );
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

    // The ridge: the highest points of the roof, all within a ridge cap's
    // width of the building's centre line across the depth. The building
    // faces +z, so the ridge runs along x and the gable ends face the side
    // streets.
    const top = Math.max(...roof.flatMap((t) => t.corners.map((c) => c.y)));
    const ridge = roof.flatMap((t) => t.corners).filter((c) => Math.abs(c.y - top) < 1e-6);
    expect(ridge.length).toBeGreaterThan(0);
    for (const point of ridge) {
      expect(Math.abs(point.z)).toBeLessThanOrEqual(RIDGE_CAP);
    }
    // ... and the cap is a narrow band, not a second roof.
    expect(RIDGE_CAP).toBeLessThan(building.depth * 0.2);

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

  it('gives the factory a flat roof behind a low curb', () => {
    // A Web-only divergence from the Bevy build, on purpose: a 24 m hall
    // wearing a 2.2 m sawtooth along 50 m of frontage read as a crenellated
    // tower, so the factory is flat and its plant does the work instead.
    const building = oneBuilding(BlockType.Factory, 50, 50, 24);
    const city = buildCityGeometry(plan([building]));
    const roof = triangles(city.roofs);

    // The deck sits on the wall top, not on the unsnapped height.
    const decks = roof.filter((t) => Math.abs(t.shading.y) > 0.999);
    expect(decks.length).toBeGreaterThan(0);
    expect(decks[0].corners[0].y).toBeCloseTo(24, 6);

    // The curb stands the profile's rise above the deck, and nothing else
    // rises higher: no tooth, no glazing.
    const upright = roof.filter((t) => Math.abs(t.shading.y) < 0.999);
    expect(upright.length).toBeGreaterThan(0);
    const highest = Math.max(...upright.flatMap((t) => t.corners.map((c) => c.y)));
    const rise = roofRise(roofProfile('factory'), 0);
    expect(highest - 24).toBeGreaterThan(rise * 0.8);
    expect(highest - 24).toBeLessThan(rise * 1.3);
    // ... and the curb keeps the absolute 0.25 m wall of every parapet.
    expect(PARAPET_WALL).toBeLessThan(building.depth * 0.1);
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
    // ends and the soffit -- plus a closed ridge cap, and nothing else: a
    // box hanging in a slope would read as a mistake.
    const oldCity = buildCityGeometry(plan([oneBuilding(BlockType.OldCity, 6, 5, 6)]));
    expect(triangles(oldCity.roofs).length).toBe(8 + 6 * 2);

    // The parapet is a deck and a ring of four walls: one quad plus four
    // boxes of five faces, two triangles each. The roof's own clutter --
    // water tanks, stair bulkheads -- belongs to the building, not to the
    // roof, and is planned per building.
    const apartment = buildCityGeometry(plan([oneBuilding(BlockType.Apartment, 30, 13, 18)]));
    expect(triangles(apartment.roofs).length).toBe(2 + 4 * 5 * 2);

    // The factory wears the same flat roof in this build: deck and curb, and
    // its cooling towers and steel rack are building props, not roof faces.
    const factory = buildCityGeometry(plan([oneBuilding(BlockType.Factory, 50, 50, 24)]));
    expect(triangles(factory.roofs).length).toBe(2 + 4 * 5 * 2);
  });

  it('clads the gable end in wall, not in roof', () => {
    // The triangle over the flank wall is the gable wall. In the roof's tint
    // it was the roof showing its side through the wall: a bright triangle
    // over every dark flank.
    const city = buildCityGeometry(plan([oneBuilding(BlockType.OldCity, 6, 5, 6)]));
    const wallTop = 6;

    // The two gable ends are the whole of the wall surface of the roofs, and
    // they face along the ridge, above the wall top.
    const gable = surfaceTriangles(city, 'gable');
    expect(gable).toHaveLength(2);
    for (const triangle of gable) {
      expect(Math.abs(triangle.shading.x)).toBeCloseTo(1, 6);
      expect(Math.min(...triangle.corners.map((c) => c.y))).toBeCloseTo(wallTop, 6);
    }

    // No roof-coloured face on the gable end is taller than the bargeboard
    // band that frames it: a big one would be the old triangle back.
    for (const surface of ['tile', 'deck'] as const) {
      if (!city.roofSurfaces.includes(surface)) continue;
      for (const triangle of surfaceTriangles(city, surface)) {
        if (Math.abs(triangle.shading.x) < 0.999) continue;
        const span = Math.max(...triangle.corners.map((c) => c.y)) - Math.min(...triangle.corners.map((c) => c.y));
        expect(span).toBeLessThan(0.3);
      }
    }

    // The gable wall carries the facade texture, and the slope its own: two
    // surfaces, two materials.
    expect(new Set(city.roofSurfaces)).toEqual(new Set(['tile', 'deck', 'gable']));
    // One group per surface, each counted in whole triangles.
    for (const group of city.roofs.groups) {
      expect(group.count % 3).toBe(0);
      expect(city.roofSurfaces[group.materialIndex ?? 0]).toBeDefined();
    }
  });

  it('tints every roof surface, and none of them white', () => {
    // The roofs are drawn through their vertex colours. A surface pushed
    // before its tint is set is drawn with the builder's default white, and
    // a white roof is as bright as the sky: the slopes once went out exactly
    // that way, and nothing but a screenshot showed it.
    const city = buildCityGeometry(plan(BUILDINGS));
    const color = city.roofs.getAttribute('color');
    const index = city.roofs.index!;
    const mean = (surface: RoofSurface): [number, number, number] => {
      const group = city.roofs.groups.find((g) => g.materialIndex === city.roofSurfaces.indexOf(surface));
      if (!group) return [NaN, NaN, NaN];
      const sum: [number, number, number] = [0, 0, 0];
      let peak = 0;
      for (let i = group.start; i < group.start + group.count; i++) {
        const vertex = index.getX(i);
        for (let c = 0; c < 3; c++) {
          const value = color.getComponent(vertex, c);
          sum[c] += value;
          peak = Math.max(peak, value);
        }
      }
      const count = group.count;
      return [sum[0] / count, sum[1] / count, sum[2] / count];
    };
    for (const surface of city.roofSurfaces) {
      const tint = mean(surface);
      for (const channel of tint) {
        expect(channel, surface).toBeGreaterThan(0);
        // The gable carries the facade texture, so its tint stays near white.
        expect(channel, surface).toBeLessThan(surface === 'gable' ? 1.2 : 0.15);
      }
    }
    // The gable wall is the brightest roof surface, being wall.
    const gable = mean('gable');
    const tile = mean('tile');
    expect(gable[0]).toBeGreaterThan(tile[0] * 5);
    expect(gable[0]).toBeLessThan(1.2);
  });

  it('lays the roof textures out in metres', () => {
    // A slope's UVs span its own length, so a tile row is the same size on a
    // shophouse and on a long shed: the u range follows the ridge's length
    // and the v range the slope's.
    const city = buildCityGeometry(plan([oneBuilding(BlockType.OldCity, 12, 8, 6)]));
    const geometry = city.roofs;
    const group = geometry.groups[city.roofSurfaces.indexOf('tile')];
    const index = geometry.index!;
    const uv = geometry.getAttribute('uv');
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = group.start; i < group.start + group.count; i++) {
      minU = Math.min(minU, uv.getX(index.getX(i)));
      maxU = Math.max(maxU, uv.getX(index.getX(i)));
      minV = Math.min(minV, uv.getY(index.getX(i)));
      maxV = Math.max(maxV, uv.getY(index.getX(i)));
    }
    // The UVs are counted in texture tiles, which cover a fixed number of
    // metres: the ridge runs past both gable walls, so it is a little over
    // the building's 12 m.
    const metres = (tiles: number): number => tiles * ROOF_TILE_METERS;
    expect(metres(maxU - minU)).toBeGreaterThan(12);
    expect(metres(maxU - minU)).toBeLessThan(13);
    // The slope rises about 1 m over half the depth plus the eave.
    expect(metres(maxV - minV)).toBeGreaterThan(4);
    expect(metres(maxV - minV)).toBeLessThan(6);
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

  it('hangs the external stair on the street side, clear of the wall', () => {
    // The stair is baked in the street frame, which is the building's frame
    // mirrored. A stair baked without the mirror is culled from the lane; one
    // baked on the wrong side of the mirror grows into the building.
    let withStair: PlacedBuilding[] = [];
    for (let i = 0; i < 60 && withStair.length === 0; i++) {
      const building: PlacedBuilding = {
        kind: BlockType.UrbanVillage,
        blockId: 0,
        x: 300.5 + i * 6.3,
        z: 700.25,
        width: 7,
        depth: 8,
        height: 9,
        yaw: 0,
      };
      if (planBuildingProps(building).some((p) => p.kind === 'external_stair')) withStair = [building];
    }
    expect(withStair).toHaveLength(1);
    const building = withStair[0];
    const stairs = planBuildingProps(building).filter((p) => p.kind === 'external_stair');
    const geometry = buildBuildingPropsGeometry(withStair);

    // Only the stair is on this building's facade at its spot, so every
    // vertex inside the stair's width belongs to the stair. (The vertices are
    // 32-bit floats, so the bounds allow a hair.)
    const along = stairs[0].along;
    const position = geometry.getAttribute('position');
    const points: THREE.Vector3[] = [];
    for (let i = 0; i < position.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(position, i);
      if (Math.abs(point.x - (building.x + along)) <= 0.46) points.push(point);
    }
    expect(points.length).toBeGreaterThan(100);
    const face = building.z - building.depth * 0.5;
    for (const point of points) {
      // On the street side of the facade, and no deeper into the lane than
      // the stair's own reach.
      expect(point.z).toBeLessThanOrEqual(face + 1e-4);
      expect(point.z).toBeGreaterThanOrEqual(face - STAIR_REACH - 1e-4);
    }
    // It climbs to the top of its last storey and stands on the ground.
    const last = stairs.reduce((a, s) => (s.base > a.base ? s : a));
    const top = Math.max(...points.map((p) => p.y));
    expect(top).toBeGreaterThan(last.base + 2.9);
    expect(top).toBeLessThan(last.base + 3.0 + 1.1);
    expect(Math.min(...points.map((p) => p.y))).toBeLessThan(0);

    // Its treads are drawn face up: a flight wound inside out is a stair
    // that cannot be seen from below, which is where the walker is.
    const up = triangles(geometry).filter(
      (t) => t.shading.y > 0.999 && Math.abs(centre(t).x - (building.x + along)) <= 0.46,
    );
    expect(up.length).toBeGreaterThanOrEqual(12);
  });

  it('tilts the solar collector and raises the antenna above the roofline', () => {
    // Find a house that carries a heater and a house that carries a mast.
    let heater: PlacedBuilding | null = null;
    let mast: PlacedBuilding | null = null;
    for (let i = 0; i < 80 && (!heater || !mast); i++) {
      const house: PlacedBuilding = {
        kind: BlockType.UrbanVillage,
        blockId: 0,
        x: 400.25 + i * 7.1,
        z: 800.5,
        width: 6,
        depth: 6,
        height: 9,
        yaw: 0,
      };
      const kinds = planBuildingProps(house).map((p) => p.kind);
      if (!heater && kinds.includes('solar_heater')) heater = house;
      if (!mast && kinds.includes('tv_antenna')) mast = house;
    }
    expect(heater).not.toBeNull();
    expect(mast).not.toBeNull();

    const top = 9; // the snapped wall top of a 9 m house: three floors of 3 m
    const geometry = buildBuildingPropsGeometry([heater!, mast!]);
    const tris = triangles(geometry);

    // The collector leans towards the street: its top face is the one whose
    // normal points up and out of the block.
    const tilted = tris.filter((t) => t.shading.y > 0.35 && t.shading.y < 0.9 && t.shading.z < -0.3);
    expect(tilted.length).toBeGreaterThan(0);
    // ... and it is wound with its normal, not against it: a prism wound
    // inside out is culled from the street and the heater disappears.
    for (const t of tilted) {
      expect(t.winding.dot(t.shading)).toBeGreaterThan(0.9);
    }

    // The mast and the tank clear the 0.55 m parapet: the clutter is what
    // cuts the skyline, and clutter hidden behind the parapet is no clutter.
    expect(tris.some((t) => t.corners.some((c) => c.y > top + 0.6))).toBe(true);
  });
});

describe('the bargeboard band', () => {
  const STYLES: FacadeStyle[] = ['old_city', 'apartment', 'factory', 'urban_village'];

  // The band lies in the facade buffer, whose emissive map glows on its own;
  // emissive ignores the vertex tint, so a UV that crosses a lit pane glows
  // through the band however dark the band is tinted. The band therefore
  // samples one patch of bare plaster.
  it('samples a plaster patch no window opening reaches', () => {
    for (const style of STYLES) {
      const patch = plasterPatch(style);
      for (const pane of paneRects(style)) {
        const overlaps =
          patch.u < pane.u + pane.w &&
          pane.u < patch.u + patch.size &&
          patch.v < pane.v + pane.h &&
          pane.v < patch.v + pane.h;
        expect(overlaps, style).toBe(false);
      }
    }
  });

  // The old band spread its UVs across the whole tile: over a band a hair
  // wide, that magnifies the texture hundreds of times past the wall's own
  // rhythm -- and crossed every lit pane on the way.
  it('never magnifies the tile past the wall rhythm', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    for (const facade of city.facades) {
      const uv = facade.geometry.getAttribute('uv');
      const position = facade.geometry.getAttribute('position');
      const index = facade.geometry.index!;
      for (let t = 0; t < index.count; t += 3) {
        const us: number[] = [];
        const vs: number[] = [];
        const xs: number[] = [];
        const ys: number[] = [];
        const zs: number[] = [];
        for (let k = 0; k < 3; k++) {
          const vertex = index.getX(t + k);
          us.push(uv.getX(vertex));
          vs.push(uv.getY(vertex));
          xs.push(position.getX(vertex));
          ys.push(position.getY(vertex));
          zs.push(position.getZ(vertex));
        }
        const span = (a: number[]) => Math.max(...a) - Math.min(...a);
        const uvArea = span(us) * span(vs);
        const worldArea = Math.max(span(xs) * span(ys), span(xs) * span(zs), span(ys) * span(zs));
        expect(uvArea, `${facade.style} triangle ${t / 3}`).toBeLessThanOrEqual(worldArea * 0.08 + 1e-9);
      }
    }
  });

  // A band-sized UV footprint belongs to the bargeboard alone, and it must
  // sit on the plaster patch -- not on some other quiet-looking corner that
  // a future window layout may light up.
  it('draws every tight-UV triangle on the plaster patch', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    let bands = 0;
    for (const facade of city.facades) {
      const patch = plasterPatch(facade.style);
      const uv = facade.geometry.getAttribute('uv');
      const index = facade.geometry.index!;
      for (let t = 0; t < index.count; t += 3) {
        const us: number[] = [];
        const vs: number[] = [];
        for (let k = 0; k < 3; k++) {
          const vertex = index.getX(t + k);
          us.push(uv.getX(vertex));
          vs.push(uv.getY(vertex));
        }
        const span = (a: number[]) => Math.max(...a) - Math.min(...a);
        if (span(us) > 0.05 || span(vs) > 0.05) continue;
        bands++;
        const inside = (value: number, low: number, high: number) => value >= low - 1e-6 && value <= high + 1e-6;
        for (const u of us) expect(inside(u, patch.u, patch.u + patch.size), `${facade.style} u`).toBe(true);
        for (const v of vs) expect(inside(v, patch.v, patch.v + patch.size), `${facade.style} v`).toBe(true);
      }
    }
    expect(bands).toBeGreaterThan(0);
  });
});
