/**
 * The winding of the city geometry.
 *
 * A wall is only drawn on the side its normal points at: the front-face
 * culling keeps that side and drops the other. A block whose side walls are
 * wound the wrong way round is therefore culled from the outside — the street
 * looks straight through it to the wall behind, the building reads as a flat
 * card and the silhouette loses half the block's depth.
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
import { Season, seasonParams } from '../core/season';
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
    band: { buildings: [], trees: [] },
    season: seasonParams(Season.Summer),
  };
}

/** One face of a geometry: the four corners and the normal they are shaded with. */
interface Face {
  corners: THREE.Vector3[];
  /** The normal the face's winding gives it. */
  winding: THREE.Vector3;
  /** The normal the face is shaded with. */
  shading: THREE.Vector3;
}

/** The faces of a geometry, in the order they were pushed. */
function faces(geometry: THREE.BufferGeometry): Face[] {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const index = geometry.index;
  if (!index) throw new Error('the city geometry has to be indexed');
  const out: Face[] = [];
  // Every face is two triangles, so six indices each.
  for (let i = 0; i + 5 < index.count; i += 6) {
    // The first triangle gives the winding; the four distinct vertices give
    // the face itself.
    const a = index.getX(i);
    const b = index.getX(i + 1);
    const c = index.getX(i + 2);
    const distinct = [...new Set([0, 1, 2, 3, 4, 5].map((k) => index.getX(i + k)))];
    const corners = distinct.map((v) => new THREE.Vector3().fromBufferAttribute(position, v));
    const winding = new THREE.Vector3()
      .subVectors(new THREE.Vector3().fromBufferAttribute(position, b), new THREE.Vector3().fromBufferAttribute(position, a))
      .cross(
        new THREE.Vector3()
          .subVectors(new THREE.Vector3().fromBufferAttribute(position, c), new THREE.Vector3().fromBufferAttribute(position, a)),
      )
      .normalize();
    const shading = new THREE.Vector3();
    for (const v of distinct) {
      shading.add(new THREE.Vector3().fromBufferAttribute(normal, v));
    }
    out.push({ corners, winding, shading: shading.normalize() });
  }
  return out;
}

/** The centre of a face. */
function centre(face: Face): THREE.Vector3 {
  const sum = new THREE.Vector3();
  for (const corner of face.corners) sum.add(corner);
  return sum.divideScalar(face.corners.length);
}

describe('the city geometry', () => {
  it('keeps every wall on the side its normal points at', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    const buffers = [...city.facades.map((f) => f.geometry), city.roofs];
    for (const geometry of buffers) {
      const list = faces(geometry);
      expect(list.length).toBeGreaterThan(0);
      // A wall wound against its normal is culled from the outside: the block
      // loses the face and the street sees through it.
      const inverted = list.filter((f) => f.winding.dot(f.shading) <= 0);
      expect(inverted).toHaveLength(0);
    }
  });

  it('gives every face the normal of the face it is on', () => {
    const city = buildCityGeometry(plan(BUILDINGS));
    for (const geometry of [...city.facades.map((f) => f.geometry), city.roofs]) {
      for (const face of faces(geometry)) {
        // The normal of a quad is perpendicular to the quad's own plane; a
        // normal that belongs to another face of the same box lights the wall
        // as if it were turned sideways.
        const edge = new THREE.Vector3().subVectors(face.corners[1], face.corners[0]);
        const other = new THREE.Vector3().subVectors(face.corners[3], face.corners[0]);
        const planeNormal = new THREE.Vector3().crossVectors(edge, other).normalize();
        expect(Math.abs(planeNormal.dot(face.shading))).toBeCloseTo(1, 6);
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
    const list = faces(city.facades[0].geometry);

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
      const drawn = list.filter((f) => f.winding.dot(direction) > 0.999);
      expect(drawn.length).toBeGreaterThan(0);
      for (const face of drawn) {
        const at = centre(face);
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
    const walls = faces(city.facades[0].geometry).filter(
      (f) => Math.min(...f.corners.map((c) => c.y)) === 0,
    );
    expect(walls.length).toBeGreaterThan(0);
    const wallTop = Math.max(...walls.flatMap((f) => f.corners.map((c) => c.y)));

    const roofs = faces(city.roofs);
    expect(roofs.length).toBe(1);
    for (const corner of roofs[0].corners) {
      expect(corner.y).toBeCloseTo(wallTop, 3);
    }
  });
});
