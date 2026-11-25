/**
 * The meshes of the street furniture: poles, lamp brackets, lamp heads and
 * the wire runs.
 *
 * The Bevy build spawns one entity per prop and gives the lamp lenses a draw
 * distance, because a thin glowing plate at 200 m flickers instead of fading.
 * The web build keeps that rule: the heads are an instanced mesh whose far
 * instances are collapsed, everything else is always drawn.
 */

import * as THREE from 'three';

import {
  LAMP_EMISSIVE,
  LAMP_GLOW_RANGE,
  POLE_HEIGHT,
  WIRE_SAG,
  type StreetFurniture,
} from '../core/props';

/** The number of segments a wire span is drawn with. */
const WIRE_SEGMENTS = 8;

export class StreetProps {
  readonly group = new THREE.Group();

  private readonly lampHeads: THREE.InstancedMesh;
  private readonly lampPositions: readonly THREE.Vector3[];
  private readonly lastCull = new THREE.Vector3(1e9, 0, 1e9);

  constructor(furniture: StreetFurniture, scene: THREE.Scene) {
    this.group.name = 'streetProps';

    const poleMaterial = new THREE.MeshStandardMaterial({
      color: 0x2f2924,
      roughness: 0.9,
      metalness: 0.0,
    });
    const poleGeometry = new THREE.CylinderGeometry(0.11, 0.16, 1, 8);
    poleGeometry.translate(0, 0.5, 0);
    const poles = new THREE.InstancedMesh(poleGeometry, poleMaterial, furniture.poles.length);

    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();

    furniture.poles.forEach((pole, index) => {
      position.set(pole.x, 0, pole.z);
      scale.set(1, POLE_HEIGHT, 1);
      matrix.compose(position, quaternion, scale);
      poles.setMatrixAt(index, matrix);
    });
    poles.instanceMatrix.needsUpdate = true;
    this.group.add(poles);

    // The lamp brackets: a thin arm reaching out over the road.
    const armGeometry = new THREE.BoxGeometry(1, 0.09, 0.09);
    armGeometry.translate(0.5, 0, 0);
    const arms = new THREE.InstancedMesh(
      armGeometry,
      new THREE.MeshStandardMaterial({ color: 0x2f2924, roughness: 0.9, metalness: 0.0 }),
      furniture.lamps.length,
    );

    // The heads: a warm plate. The colour goes past 1 so the resolve pass's
    // tonemap blows it into a glow.
    const headGeometry = new THREE.BoxGeometry(0.62, 0.2, 0.34);
    const headMaterial = new THREE.MeshBasicMaterial({
      // Warm amber: the tonemap turns a flat white into a grey blob, so the
      // head keeps a strong red/green ratio and a low blue.
      color: new THREE.Color(LAMP_EMISSIVE * 0.5, LAMP_EMISSIVE * 0.175, LAMP_EMISSIVE * 0.04),
    });
    this.lampHeads = new THREE.InstancedMesh(headGeometry, headMaterial, furniture.lamps.length);

    furniture.lamps.forEach((lamp, index) => {
      const dx = lamp.x - lamp.poleX;
      const dz = lamp.z - lamp.poleZ;
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-dz, dx));
      position.set(lamp.poleX, lamp.y + 0.25, lamp.poleZ);
      scale.set(lamp.armLength, 1, 1);
      matrix.compose(position, quaternion, scale);
      arms.setMatrixAt(index, matrix);

      position.set(lamp.x, lamp.y, lamp.z);
      scale.set(1, 1, 1);
      matrix.compose(position, quaternion, scale);
      this.lampHeads.setMatrixAt(index, matrix);
    });
    arms.instanceMatrix.needsUpdate = true;
    this.lampHeads.instanceMatrix.needsUpdate = true;
    this.group.add(arms, this.lampHeads);

    this.lampPositions = furniture.lamps.map((lamp) => new THREE.Vector3(lamp.x, lamp.y, lamp.z));

    // The wire runs: a sagging polyline per span and height.
    const wirePositions: number[] = [];
    for (const span of furniture.wires) {
      for (let s = 0; s < WIRE_SEGMENTS; s++) {
        wirePositions.push(
          ...pointOnSpan(span, s / WIRE_SEGMENTS),
          ...pointOnSpan(span, (s + 1) / WIRE_SEGMENTS),
        );
      }
    }
    const wireGeometry = new THREE.BufferGeometry();
    wireGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
    const wires = new THREE.LineSegments(
      wireGeometry,
      new THREE.LineBasicMaterial({ color: 0x14110f }),
    );
    wires.name = 'wires';
    this.group.add(wires);

    scene.add(this.group);
  }

  /**
   * Fades the lamp heads out over the edge of the glow range.
   *
   * The update is skipped while the camera stands still, so the walk does
   * not pay for it every frame. The head shrinks to nothing over the last
   * 12 m instead of popping out of existence at the range boundary.
   */
  update(cameraPosition: THREE.Vector3): void {
    if (cameraPosition.distanceToSquared(this.lastCull) < 16) return;
    this.lastCull.copy(cameraPosition);

    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    this.lampPositions.forEach((p, index) => {
      const dist = p.distanceTo(cameraPosition);
      const fade = THREE.MathUtils.clamp((LAMP_GLOW_RANGE - dist) / 12, 0, 1);
      const s = fade * fade * (3 - 2 * fade);
      position.copy(p);
      scale.set(s, s, s);
      matrix.compose(position, quaternion, scale);
      this.lampHeads.setMatrixAt(index, matrix);
    });
    this.lampHeads.instanceMatrix.needsUpdate = true;
  }
}

/** A point on a wire span, with the parabola's sag. */
function pointOnSpan(
  span: { from: { x: number; z: number }; to: { x: number; z: number }; height: number },
  t: number,
): [number, number, number] {
  const x = span.from.x + (span.to.x - span.from.x) * t;
  const z = span.from.z + (span.to.z - span.from.z) * t;
  const y = span.height - WIRE_SAG * 4 * t * (1 - t);
  return [x, y, z];
}
