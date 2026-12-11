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
import { BRANCH_SIDES, TreeField, bakeLeaves, buildChainTube, limbChains } from './trees';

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

describe('the tree field', () => {
  /** Trees straight ahead of a camera looking down -Z, one per distance. */
  function distanceTrees(): PlacedTree[] {
    return [-20, -60, -150].map((z, index) => ({
      x: 0,
      z,
      height: 10,
      radius: 3,
      species: index % 3,
      variant: index % 4,
      forest: false,
    }));
  }

  function submitted(field: TreeField): { wood: number; leaves: number } {
    let wood = 0;
    let leaves = 0;
    field.object.traverse((object) => {
      const mesh = object as THREE.InstancedMesh;
      if (!mesh.isInstancedMesh || mesh.count === 0) return;
      const tris = ((mesh.geometry.index?.count ?? 0) / 3) * mesh.count;
      if (mesh.name.startsWith('wood_')) wood += tris;
      else leaves += tris;
    });
    return { wood, leaves };
  }

  it('draws nothing behind the camera', () => {
    const field = new TreeField(distanceTrees(), seasonParams(Season.Summer));
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 80000);
    camera.position.set(0, 1.65, 0);
    camera.rotation.set(0, Math.PI, 0, 'YXZ');
    field.update(camera);
    expect(submitted(field).wood).toBe(0);
    expect(submitted(field).leaves).toBe(0);
  });

  it('puts each tree in the tier its distance asks for', () => {
    const field = new TreeField(distanceTrees(), seasonParams(Season.Summer), {
      cardsPerCluster: 6,
    });
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 80000);
    camera.position.set(0, 1.65, 0);
    camera.rotation.set(0, 0, 0, 'YXZ');
    field.update(camera);

    const counts = new Map<string, number>();
    field.object.traverse((object) => {
      const mesh = object as THREE.InstancedMesh;
      if (mesh.isInstancedMesh && mesh.name.startsWith('wood_')) {
        counts.set(mesh.name, mesh.count);
      }
    });
    // 5 m, 60 m and 150 m: one tree in each of the three tiers.
    expect(counts.get('wood_0_0_0')).toBe(1);
    expect(counts.get('wood_1_1_1')).toBe(1);
    expect(counts.get('wood_2_2_2')).toBe(1);
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBe(3);
  });

  it('submits far fewer triangles than drawing every tree at full detail', () => {
    const trees: PlacedTree[] = [];
    for (let index = 0; index < 80; index++) {
      trees.push({
        x: (index % 10) * 20 - 90,
        z: -Math.floor(index / 10) * 20 - 20,
        height: 10,
        radius: 3,
        species: index % 3,
        variant: index % 4,
        forest: false,
      });
    }
    const field = new TreeField(trees, seasonParams(Season.Summer), { cardsPerCluster: 6 });
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 80000);
    camera.position.set(0, 1.65, 0);
    camera.rotation.set(0, 0, 0, 'YXZ');
    field.update(camera);

    const drawn = submitted(field);
    // Full detail for every tree: each batch's tier-0 geometry times its
    // instance capacity.
    let full = 0;
    field.object.traverse((object) => {
      const mesh = object as THREE.InstancedMesh;
      if (!mesh.isInstancedMesh || !mesh.name.endsWith('_0')) return;
      full += ((mesh.geometry.index?.count ?? 0) / 3) * mesh.instanceMatrix.count;
    });
    expect(drawn.wood + drawn.leaves).toBeGreaterThan(0);
    expect(drawn.wood + drawn.leaves).toBeLessThan(full);
  });
});

describe('the leaf sprays', () => {
  /**
   * A spray is not a handful of cards scattered around the cluster: its bases
   * are the petioles, and they gather at the branch tip, with the blades
   * fanning outward. Scattered card centres read as randomly rotated leaves.
   */
  it('gathers every card base at its cluster and fans the tips outward', () => {
    const cards = 3;
    for (const species of [0, 1]) {
      const skeleton = growTree(TREE_SHAPE_SEED, species, 0);
      const geometry = bakeLeaves(skeleton, 1, 0x1eaf0000, cards, species);
      const position = geometry.attributes.position.array;
      const uv = geometry.attributes.uv.array;
      expect(position.length / 12).toBe(skeleton.foliage.length * cards);

      for (let cluster = 0; cluster < skeleton.foliage.length; cluster++) {
        const node = skeleton.foliage[cluster];
        const fan: [number, number][] = [];
        for (let card = 0; card < cards; card++) {
          const quad = cluster * cards + card;
          // Corners: 0=-u-v, 1=+u-v, 2=+u+v, 3=-u+v. The card's -v edge is
          // the cell's bottom, i.e. the petiole; the +v edge is the leaf tips.
          const vs = [0, 1, 2, 3].map((corner) => uv[(quad * 4 + corner) * 2 + 1]);
          const minV = Math.min(...vs);
          const maxV = Math.max(...vs);
          const base = [0, 0, 0];
          const tip = [0, 0, 0];
          let baseCount = 0;
          let tipCount = 0;
          for (let corner = 0; corner < 4; corner++) {
            const at = (quad * 4 + corner) * 3;
            if (Math.abs(vs[corner] - maxV) < 1e-6) {
              base[0] += position[at];
              base[1] += position[at + 1];
              base[2] += position[at + 2];
              baseCount++;
            }
            if (Math.abs(vs[corner] - minV) < 1e-6) {
              tip[0] += position[at];
              tip[1] += position[at + 1];
              tip[2] += position[at + 2];
              tipCount++;
            }
          }
          const bx = base[0] / baseCount;
          const by = base[1] / baseCount;
          const bz = base[2] / baseCount;
          const distance = Math.hypot(bx - node.center[0], by - node.center[1], bz - node.center[2]);
          // The petiole edge sits on the cluster centre (plus a small knot).
          expect(distance).toBeLessThanOrEqual(node.radius * 0.15 + 1e-6);
          fan.push([tip[0] / tipCount - bx, tip[2] / tipCount - bz]);
        }

        // The blades point in different azimuths: a fan, not a stack.
        const azimuths = fan
          .map(([x, z]) => (Math.atan2(z, x) + Math.PI * 2) % (Math.PI * 2))
          .sort((left, right) => left - right);
        let largestGap = 0;
        for (let index = 0; index < azimuths.length; index++) {
          const next = index + 1 < azimuths.length ? azimuths[index + 1] : azimuths[0] + Math.PI * 2;
          largestGap = Math.max(largestGap, next - azimuths[index]);
        }
        expect(Math.PI * 2 - largestGap).toBeGreaterThan(Math.PI);
      }
    }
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
