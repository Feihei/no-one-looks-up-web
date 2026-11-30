/**
 * The winding of the tree geometry.
 *
 * The trunk and the branches are a silhouette, but they are still drawn with
 * the front-face culling: a tube wound inside out is only visible from the
 * inside, so the tree shows the far half of its own trunk and writes the
 * wrong depth into the scene.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { type PlacedTree } from '../core/placement';
import { Season, seasonParams } from '../core/season';
import { TreeField } from './trees';

/**
 * The leaf atlas wants a canvas; the test only needs it to exist, because
 * the atlas is drawn once and never sampled here.
 */
function stubCanvas(): void {
  const context = {
    clearRect: () => {},
    fillRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    fill: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    fillStyle: '#ffffff',
  };
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  };
}

/** One tree, close enough to have a trunk. */
const TREES: PlacedTree[] = [
  { x: 0, z: 0, height: 7, radius: 3, species: 0, variant: 0, forest: false },
  { x: 12, z: 6, height: 9, radius: 4, species: 1, variant: 1, forest: true },
];

/** The triangles of a geometry with the normal they are shaded with. */
function invertedTriangles(geometry: THREE.BufferGeometry): number {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const index = geometry.index;
  if (!index) return 0;
  let inverted = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(position, index.getX(i));
    b.fromBufferAttribute(position, index.getX(i + 1));
    c.fromBufferAttribute(position, index.getX(i + 2));
    const winding = new THREE.Vector3()
      .subVectors(b, a)
      .cross(new THREE.Vector3().subVectors(c, a))
      .normalize();
    const shading = new THREE.Vector3()
      .fromBufferAttribute(normal, index.getX(i))
      .add(new THREE.Vector3().fromBufferAttribute(normal, index.getX(i + 1)))
      .add(new THREE.Vector3().fromBufferAttribute(normal, index.getX(i + 2)))
      .normalize();
    if (winding.dot(shading) <= 0) inverted++;
  }
  return inverted;
}

describe('the tree geometry', () => {
  it('draws the trunk and the branches on the side their normals point at', () => {
    stubCanvas();
    const field = new TreeField(TREES, seasonParams(Season.Summer), { cardsPerCluster: 1 });
    let checked = 0;
    field.object.traverse((object) => {
      if (!(object as THREE.InstancedMesh).isInstancedMesh) return;
      const name = object.name;
      // The leaf cards are drawn on both sides, so their winding is free.
      if (!name.startsWith('wood_')) return;
      const geometry = (object as THREE.InstancedMesh).geometry;
      expect(invertedTriangles(geometry)).toBe(0);
      checked++;
    });
    expect(checked).toBeGreaterThan(0);
  });
});
