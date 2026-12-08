/**
 * The cross-street overhead layer: the drop cables that cross a street and the
 * 防护棚 (protection gantry) thrown up over it.
 *
 * The Bevy build bakes a catenary for the drop line and scales the unit cube
 * and cylinder for the gantry's parts, so a whole gantry costs one draw call
 * family. The web build does the same: the cables are one camera-facing
 * ribbon (the machinery the run along the street already uses -- a GL line
 * would crawl as the walker moves), and the gantry is one instanced cylinder
 * for the posts, one instanced cube for the beams and one for the deck.
 *
 * The colours come from the same dusk palette as the poles and the wall
 * fixtures: the gantry is a silhouette overhead, not a lit prop.
 */

import * as THREE from 'three';

import { buildWireRibbon, createWireMaterial } from './wireRibbon';
import { CROSS_WIRE_RADIUS, type OverheadLayer, type ScaffoldBeam } from '../core/overhead';

/** The number of segments a drop cable is drawn with. */
const CROSS_WIRE_SEGMENTS = 6;

/** The colour of a drop cable: near-black against the dusk sky. */
const WIRE_COLOR = 0x14110f;

/** The colour of the gantry's uprights. */
const POST_COLOR = 0x332c25;

/** The colour of the gantry's longitudinal beams: the poles' own metal. */
const BEAM_COLOR = 0x2f2924;

/** The colour of the gantry's cross beams: rusted stock. */
const RUSTED_COLOR = 0x4a2f1c;

/** The colour of the deck planks. */
const DECK_COLOR = 0x3d2e20;

export class OverheadProps {
  readonly group = new THREE.Group();

  private readonly wireMaterial: THREE.ShaderMaterial;

  constructor(overhead: OverheadLayer, scene: THREE.Scene) {
    this.group.name = 'overheadProps';

    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    // The drop cables: one ribbon for the whole world, a little heavier than
    // the run along the street -- a drop line is insulated and reads as a
    // thicker line.
    const wireGeometry = buildWireRibbon(
      overhead.crossWires.map((wire) => ({
        from: wire.from,
        to: wire.to,
        height: wire.height,
        sag: wire.sag,
      })),
      CROSS_WIRE_SEGMENTS,
    );
    const wireMaterial = createWireMaterial(CROSS_WIRE_RADIUS, WIRE_COLOR, window.innerHeight, 45);
    const wires = new THREE.Mesh(wireGeometry, wireMaterial);
    wires.name = 'crossWires';
    wires.frustumCulled = false;
    this.group.add(wires);
    this.wireMaterial = wireMaterial;

    // The gantry's uprights: plain pipes planted on the ground.
    const postGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
    postGeometry.translate(0, 0.5, 0);
    const posts = new THREE.InstancedMesh(
      postGeometry,
      new THREE.MeshStandardMaterial({ color: POST_COLOR, roughness: 0.9, metalness: 0.0 }),
      overhead.posts.length,
    );
    overhead.posts.forEach((post, index) => {
      quaternion.identity();
      position.set(post.x, 0, post.z);
      scale.set(post.diameter, post.height, post.diameter);
      matrix.compose(position, quaternion, scale);
      posts.setMatrixAt(index, matrix);
    });
    posts.instanceMatrix.needsUpdate = true;
    this.group.add(posts);

    // The beams: the longitudinal ones in dark metal, the cross ones rusted.
    const box = new THREE.BoxGeometry(1, 1, 1);
    const dark = overhead.beams.filter((beam) => !beam.rusted);
    const rusted = overhead.beams.filter((beam) => beam.rusted);
    const darkBeams = new THREE.InstancedMesh(
      box,
      new THREE.MeshStandardMaterial({ color: BEAM_COLOR, roughness: 0.9, metalness: 0.0 }),
      dark.length,
    );
    const rustedBeams = new THREE.InstancedMesh(
      box,
      new THREE.MeshStandardMaterial({ color: RUSTED_COLOR, roughness: 0.95, metalness: 0.0 }),
      rusted.length,
    );
    const placeBeam = (beam: ScaffoldBeam, mesh: THREE.InstancedMesh, index: number): void => {
      quaternion.setFromAxisAngle(up, beam.yaw);
      position.set(beam.x, beam.y, beam.z);
      scale.set(beam.length, beam.depth, beam.width);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(index, matrix);
    };
    dark.forEach((beam, index) => placeBeam(beam, darkBeams, index));
    rusted.forEach((beam, index) => placeBeam(beam, rustedBeams, index));
    darkBeams.instanceMatrix.needsUpdate = true;
    rustedBeams.instanceMatrix.needsUpdate = true;
    this.group.add(darkBeams, rustedBeams);

    // The deck: the planks over the street.
    const decks = new THREE.InstancedMesh(
      box,
      new THREE.MeshStandardMaterial({ color: DECK_COLOR, roughness: 0.95, metalness: 0.0 }),
      overhead.decks.length,
    );
    overhead.decks.forEach((deck, index) => {
      quaternion.setFromAxisAngle(up, deck.yaw);
      position.set(deck.x, deck.y, deck.z);
      scale.set(deck.length, deck.depth, deck.width);
      matrix.compose(position, quaternion, scale);
      decks.setMatrixAt(index, matrix);
    });
    decks.instanceMatrix.needsUpdate = true;
    this.group.add(decks);

    scene.add(this.group);
  }

  /**
   * Tells the cable ribbon how large a device pixel is on screen.
   *
   * The ribbon keeps a screen-space minimum width so it never falls below the
   * multisample grid, which needs the drawing buffer's height and the camera's
   * vertical field of view. Call it on resize.
   */
  setViewport(heightPx: number, fovDegrees: number): void {
    const scale = (2 * Math.tan((fovDegrees * Math.PI) / 360)) / Math.max(heightPx, 1);
    this.wireMaterial.uniforms.uPixelScale.value = scale;
  }
}
