/**
 * The winding of the tree geometry.
 *
 * The trunk and the branches are a silhouette, but they are still drawn with
 * the front-face culling: a tube wound inside out is only visible from the
 * inside, so the tree shows the far half of its own trunk and writes the
 * wrong depth into the scene.
 *
 * The second half of this file is about the tubes being WATERTIGHT. A branch
 * is a run of segments, and where two of them meet the tube has to close
 * around the joint: a seam there is a slit of sky straight through the tree.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { type PlacedTree } from '../core/placement';
import { Season, seasonParams } from '../core/season';
import { TREE_SHAPE_SEED, growTree } from '../core/treeShape';
import { BRANCH_SIDES, TreeField, buildChainTube, limbChains } from './trees';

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

/** How many triangles each vertex of a tube is part of. */
function triangleCounts(geometry: THREE.BufferGeometry): Map<number, number> {
  const index = geometry.index;
  const counts = new Map<number, number>();
  if (!index) return counts;
  for (let i = 0; i < index.count; i += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = index.getX(i + corner);
      counts.set(vertex, (counts.get(vertex) ?? 0) + 1);
    }
  }
  return counts;
}

/** How many triangles each edge of a tube is part of. */
function edgeCounts(geometry: THREE.BufferGeometry): Map<string, number> {
  const index = geometry.index;
  const counts = new Map<string, number>();
  if (!index) return counts;
  for (let i = 0; i < index.count; i += 3) {
    const triangle = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    for (let corner = 0; corner < 3; corner++) {
      const a = triangle[corner];
      const b = triangle[(corner + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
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

describe('the branch tubes', () => {
  it('closes the tube around every joint, so no seam opens onto the sky', () => {
    let limbs = 0;
    let joints = 0;
    for (const species of [0, 1, 2]) {
      for (const variant of [0, 1, 2]) {
        const skeleton = growTree(TREE_SHAPE_SEED, species, variant);
        for (const chain of limbChains(skeleton)) {
          const tube = buildChainTube(chain);
          const rings = chain.length + 1;

          // A limb is one tube, so it has one ring per joint -- not two.
          expect(tube.attributes.position.count).toBe(rings * BRANCH_SIDES);

          // The joint's ring is SHARED by the branch below it and the branch
          // above it. A vertex of one band belongs to that band's three
          // triangles; a vertex of a joint belongs to the three below it AND
          // the three above it, because the two branches share the ring and
          // the surface closes around the joint.
          const counts = triangleCounts(tube);
          expect(counts.size).toBe(rings * BRANCH_SIDES);
          for (const [vertex, count] of counts) {
            const ring = Math.floor(vertex / BRANCH_SIDES);
            const open = ring === 0 || ring === rings - 1;
            expect(count).toBe(open ? 3 : 6);
          }

          // No edge is shared by more than two triangles, so the surface has
          // no fold, and only the two ends are open.
          const edges = edgeCounts(tube);
          let openEdges = 0;
          for (const count of edges.values()) {
            expect(count).toBeLessThanOrEqual(2);
            if (count === 1) openEdges++;
          }
          expect(openEdges).toBe(BRANCH_SIDES * 2);

          limbs++;
          joints += chain.length - 1;
        }
      }
    }
    // The assertions above are only worth anything if there were joints.
    expect(limbs).toBeGreaterThan(0);
    expect(joints).toBeGreaterThan(0);
  });
});
