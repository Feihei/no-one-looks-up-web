/**
 * The lamp heads hang on their brackets.
 *
 * The head is not a separate object in the world: it is baked in the bracket's
 * own frame, at the far end of the arm, so the head instance has to carry the
 * bracket's turn. An instance rebuilt without that turn turned the head to
 * world +x, and the lens left its housing to hang in the air beside the pole.
 *
 * The assertions are relational: the head has to agree with the bracket it
 * hangs on, not sit at some absolute spot.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { BlockType, type LayoutGraph } from '../core/layoutGraph';
import { type StreetFurniture, planStreetFurniture } from '../core/props';
import { StreetProps, lampLensLocal, longLampLensLocal } from './props';

/** The render reads the window's height for the wire ribbon's pixel scale. */
function stubWindow(): void {
  (globalThis as { window?: unknown }).window = { innerHeight: 1080 };
}

/**
 * A small town block: one square of four streets, with curb lines on all
 * four sides.
 */
function squareWorld(): LayoutGraph {
  const corners = [
    { x: 100, y: 100 },
    { x: 160, y: 100 },
    { x: 160, y: 160 },
    { x: 100, y: 160 },
  ];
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
        polygon: corners,
        perimeter: corners,
        edgeInsets: [4, 4, 4, 4],
        children: [],
      },
    ],
  };
}

/** The rotation of one instance of an instanced mesh. */
function instanceRotation(mesh: THREE.InstancedMesh, index: number): THREE.Quaternion {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matrix.decompose(position, quaternion, scale);
  return quaternion;
}

/** One point of an instance, in world space. */
function instancePoint(
  mesh: THREE.InstancedMesh,
  index: number,
  local: THREE.Vector3,
): THREE.Vector3 {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return local.clone().applyMatrix4(matrix);
}

/** The mesh of the group by name. */
function meshOf(group: THREE.Group, name: string): THREE.InstancedMesh {
  const mesh = group.getObjectByName(name);
  expect(mesh, `the group has no ${name}`).toBeTruthy();
  return mesh as THREE.InstancedMesh;
}

describe('the lamp heads', () => {
  it('stay on their brackets, turned the way the bracket is turned', () => {
    stubWindow();

    let shortLamps = 0;
    let longLamps = 0;
    let offAxis = 0;

    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const furniture: StreetFurniture = planStreetFurniture(squareWorld(), seed);
      const props = new StreetProps(furniture, new THREE.Scene());
      // The update is what rebuilds the head instances, and it is skipped
      // while the camera stands still: walk it once so the heads are rebuilt.
      props.update(new THREE.Vector3(130, 1.65, 130));

      const arms = meshOf(props.group, 'lampArms');
      const heads = meshOf(props.group, 'lampHeads');
      expect(heads.count).toBe(furniture.lamps.length);
      expect(arms.count).toBe(furniture.lamps.length);

      furniture.lamps.forEach((lamp, index) => {
        // The head is turned the way the bracket it hangs on is turned.
        const head = instanceRotation(heads, index);
        const arm = instanceRotation(arms, index);
        expect(Math.abs(head.dot(arm))).toBeCloseTo(1, 5);

        // The lens lies on the bracket's line: between the pole and the
        // bracket's own end, never off to the side of it.
        const pole = new THREE.Vector3(lamp.poleX, lamp.y, lamp.poleZ);
        const armLens = instancePoint(arms, index, lampLensLocal());
        const headLens = instancePoint(heads, index, lampLensLocal());
        const reach = armLens.clone().sub(pole);
        const offset = headLens.clone().sub(pole);
        expect(offset.length()).toBeGreaterThan(0);
        expect(offset.clone().normalize().dot(reach.clone().normalize())).toBeCloseTo(1, 5);
        expect(offset.length()).toBeLessThanOrEqual(reach.length() + 1e-6);

        // A bracket that does not point along world +x, so the check above
        // is not satisfied by the head simply facing one way.
        const direction = new THREE.Vector3(lamp.x - lamp.poleX, 0, lamp.z - lamp.poleZ).normalize();
        if (Math.abs(direction.dot(new THREE.Vector3(1, 0, 0))) < 0.999) offAxis++;
        shortLamps++;
      });

      const longArms = meshOf(props.group, 'longLampArms');
      const longHeads = meshOf(props.group, 'longLampHeads');
      expect(longHeads.count).toBe(furniture.longLamps.length);

      furniture.longLamps.forEach((lamp, index) => {
        const head = instanceRotation(longHeads, index);
        const arm = instanceRotation(longArms, index);
        expect(Math.abs(head.dot(arm))).toBeCloseTo(1, 5);

        const pole = new THREE.Vector3(lamp.poleX, lamp.y, lamp.poleZ);
        const armLens = instancePoint(longArms, index, longLampLensLocal());
        const headLens = instancePoint(longHeads, index, longLampLensLocal());
        const reach = armLens.clone().sub(pole);
        const offset = headLens.clone().sub(pole);
        expect(offset.length()).toBeGreaterThan(0);
        expect(offset.clone().normalize().dot(reach.clone().normalize())).toBeCloseTo(1, 5);
        expect(offset.length()).toBeLessThanOrEqual(reach.length() + 1e-6);
        longLamps++;
      });
    }

    expect(shortLamps).toBeGreaterThan(0);
    expect(longLamps).toBeGreaterThan(0);
    // Without a bracket that points away from world +x, a head turned to the
    // identity would pass the test.
    expect(offAxis).toBeGreaterThan(0);
  });
});
