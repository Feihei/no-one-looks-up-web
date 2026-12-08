/**
 * The meshes of the street furniture: poles, crossarms, lamp brackets, lamp
 * heads and the wire runs.
 *
 * The Bevy build spawns one entity per prop and gives the lamp lenses a draw
 * distance, because a thin glowing plate at 200 m flickers instead of fading.
 * The web build keeps that rule: the heads are an instanced mesh whose far
 * instances are collapsed, everything else is always drawn.
 *
 * The brackets are baked at real size, like the Rust build's: a mount plate,
 * a drooping arm and a housing do not survive being stretched, and the wire
 * run has to meet the crossarm at a fixed height.
 */

import * as THREE from 'three';

import { FixtureMesh } from './fixtureMesh';
import { buildWireRibbon, createWireMaterial } from './wireRibbon';
import {
  CROSSARM_HALF,
  CROSSARM_MOUNT,
  LAMP_ARM_LENGTH,
  LAMP_EMISSIVE,
  LAMP_GLOW_RANGE,
  LONG_LAMP_HOUSING_BOTTOM,
  LONG_LAMP_LENS_BOTTOM,
  LONG_LAMP_REACH,
  LONG_LAMP_RISE,
  LONG_LAMP_RISER,
  LONG_LAMP_RUN_UNDER,
  POLE_DIAMETER,
  POLE_HEIGHT,
  WIRE_SAG,
  type StreetFurniture,
} from '../core/props';

/** The number of segments a wire span is drawn with. */
const WIRE_SEGMENTS = 8;

/** The world's up axis: every bracket is turned around it. */
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The half width of a wire (m): a 2 cm cable, the diameter of a real drop wire.
 *
 * The width is what makes the wire stop flickering. A GL line is one device
 * pixel wide no matter how far away it is, so as the walker moves its
 * rasterisation snaps from pixel row to pixel row and the whole overhead layer
 * crawls. A ribbon with a real width is antialiased by multisample coverage
 * instead — but only once it covers at least one MSAA sample per pixel:
 * thinner than that, the ribbon falls *between* the sample points and reads as
 * a string of beads. Hence the screen-space floor in the ribbon module.
 */
const WIRE_HALF_WIDTH = 0.01;

/** The colour of the wire run: near-black against the dusk sky. */
const WIRE_COLOR = 0x14110f;

/**
 * The crossarm: a horizontal beam across the pole top with two insulator pegs
 * where the wire run sits, plus a clamp around the pole.
 *
 * Baked at real size, because the arm's proportions -- beam to peg to clamp --
 * do not survive scaling. The beam runs along the local x, so the instance's
 * yaw lays it square across the street.
 */
function crossarmGeometry(): THREE.BufferGeometry {
  const mesh = new FixtureMesh();
  const h = CROSSARM_HALF;
  // The beam, slightly wider than deep so it reads as a timber/steel arm.
  mesh.addBox([-h, -0.055, -0.065], [h, 0.055, 0.065]);
  // Insulator pegs: where the outer two wires sit.
  for (const x of [-h * 0.72, h * 0.72]) {
    mesh.addBox([x - 0.045, 0.055, -0.045], [x + 0.045, 0.2, 0.045]);
  }
  // The clamp: the collar that holds the arm against the pole.
  mesh.addBox([-0.1, -0.2, -0.1], [0.1, 0.055, 0.1]);
  return mesh.build();
}

/**
 * The short lamp bracket: a mount plate against the pole face, a thin arm
 * reaching local +x and the head housing hanging under its far end.
 */
function lampArmGeometry(): THREE.BufferGeometry {
  const mesh = new FixtureMesh();
  mesh.addBox([-0.09, -0.09, -0.05], [0.09, 0.09, 0.05]);
  mesh.addBox([0, -0.04, -0.04], [LAMP_ARM_LENGTH, 0.02, 0.04]);
  mesh.addBox([LAMP_ARM_LENGTH - 0.25, -0.15, -0.12], [LAMP_ARM_LENGTH, 0, 0.12]);
  return mesh.build();
}

/**
 * The lamp head: the glowing lens that hangs under the bracket's housing.
 *
 * It has to **protrude** from the housing: the housing is a closed box, so a
 * lens inside it would be occluded and the one emissive prop in the city
 * would never show a lit pixel. The lens hangs 1.8 cm below the housing's
 * underside, which is the face a walker at eye height sees it from.
 */
function lampHeadGeometry(): THREE.BufferGeometry {
  const mesh = new FixtureMesh();
  mesh.addBox(
    [LAMP_ARM_LENGTH - 0.21, -0.168, -0.095],
    [LAMP_ARM_LENGTH - 0.04, -0.14, 0.095],
  );
  return mesh.build();
}

/**
 * The centre of the short lamp's lens, in the bracket's own frame.
 *
 * The lens is baked at the far end of the bracket, so the head instance has
 * to carry the bracket's turn: rotated any other way, the lens leaves the
 * housing and hangs in the air beside the pole. Exported so the head can be
 * checked against the bracket it hangs on.
 */
export function lampLensLocal(): THREE.Vector3 {
  return new THREE.Vector3(LAMP_ARM_LENGTH - 0.125, -0.154, 0);
}

/**
 * The long bracket: a mount plate against the pole, a diagonal riser, a level
 * run out over the road, and a head housing hanging from its end.
 *
 * The two-segment shape is the point: the riser leaves the pole face at about
 * 26 degrees and the run is dead level. A long cantilever that steps down
 * halfway reads as a bent stick.
 */
function longLampArmGeometry(): THREE.BufferGeometry {
  const mesh = new FixtureMesh();
  // The mount plate bolted to the pole face.
  mesh.addBox([-0.1, -0.11, -0.07], [0.1, 0.11, 0.07]);
  // The riser: a diagonal strut from the plate up to the level run.
  const riseRun = Math.atan(LONG_LAMP_RISE / LONG_LAMP_RISER);
  const length = Math.hypot(LONG_LAMP_RISER, LONG_LAMP_RISE);
  mesh.addBoxRotatedZ([0.02, -0.05, -0.05], [length, 0.05, 0.05], [0.02, 0], riseRun);
  // The level run from the riser's top out to the head.
  mesh.addBox(
    [LONG_LAMP_RISER - 0.06, LONG_LAMP_RUN_UNDER, -0.045],
    [LONG_LAMP_REACH - 0.36, LONG_LAMP_RISE, 0.045],
  );
  // The head housing, hanging under the run's end.
  mesh.addBox(
    [LONG_LAMP_REACH - 0.36, LONG_LAMP_HOUSING_BOTTOM, -0.13],
    [LONG_LAMP_REACH, LONG_LAMP_RUN_UNDER + 0.02, 0.13],
  );
  return mesh.build();
}

/** The glowing lens under the long bracket's head housing. */
function longLampHeadGeometry(): THREE.BufferGeometry {
  const mesh = new FixtureMesh();
  mesh.addBox(
    [LONG_LAMP_REACH - 0.32, LONG_LAMP_LENS_BOTTOM, -0.1],
    [LONG_LAMP_REACH - 0.06, LONG_LAMP_HOUSING_BOTTOM + 0.01, 0.1],
  );
  return mesh.build();
}

/**
 * The centre of the long lamp's lens, in the bracket's own frame.
 *
 * The same rule as the short bracket: the head is baked in the bracket's
 * frame and has to be turned with it.
 */
export function longLampLensLocal(): THREE.Vector3 {
  return new THREE.Vector3(
    LONG_LAMP_REACH - 0.19,
    (LONG_LAMP_LENS_BOTTOM + LONG_LAMP_HOUSING_BOTTOM + 0.01) * 0.5,
    0,
  );
}

export class StreetProps {
  readonly group = new THREE.Group();

  private readonly lampHeads: THREE.InstancedMesh;
  private readonly longLampHeads: THREE.InstancedMesh;
  /** The poles the short brackets hang from: the instances' own origin. */
  private readonly lampAnchors: readonly THREE.Vector3[];
  /** The short brackets' heads, for the glow range. */
  private readonly lampPositions: readonly THREE.Vector3[];
  /** The poles the long brackets hang from: the instances' own origin. */
  private readonly longLampAnchors: readonly THREE.Vector3[];
  /** The long brackets' heads, for the glow range. */
  private readonly longLampPositions: readonly THREE.Vector3[];
  /**
   * Each short bracket's own turn (rad).
   *
   * The head is baked in the bracket's frame, so the head instance has to be
   * turned the same way the bracket is. Rebuilt from scratch on every update,
   * a head that lost its turn left the housing and hung in the air beside the
   * pole.
   */
  private readonly lampYaws: readonly number[];
  /** Each long bracket's own turn (rad), for the same reason. */
  private readonly longLampYaws: readonly number[];
  private readonly wireMaterial: THREE.ShaderMaterial;
  private readonly lastCull = new THREE.Vector3(1e9, 0, 1e9);

  constructor(furniture: StreetFurniture, scene: THREE.Scene) {
    this.group.name = 'streetProps';

    const poleMaterial = new THREE.MeshStandardMaterial({
      color: 0x2f2924,
      roughness: 0.9,
      metalness: 0.0,
    });
    // A concrete pole of one thickness: the Rust build scales a unit cylinder
    // to 0.28 m across, so the web pole is a plain column, not a taper.
    const poleGeometry = new THREE.CylinderGeometry(POLE_DIAMETER * 0.5, POLE_DIAMETER * 0.5, 1, 10);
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
    poles.name = 'poles';
    this.group.add(poles);

    // The crossarms: the beams the three-wire run meets, square across the
    // street with a small yaw of their own.
    const crossarms = new THREE.InstancedMesh(
      crossarmGeometry(),
      new THREE.MeshStandardMaterial({ color: 0x2f2924, roughness: 0.9, metalness: 0.0 }),
      furniture.poles.length,
    );
    furniture.poles.forEach((pole, index) => {
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pole.crossarmYaw);
      position.set(pole.x, CROSSARM_MOUNT, pole.z);
      scale.set(1, 1, 1);
      matrix.compose(position, quaternion, scale);
      crossarms.setMatrixAt(index, matrix);
    });
    crossarms.instanceMatrix.needsUpdate = true;
    crossarms.name = 'crossarms';
    this.group.add(crossarms);

    // The lamp brackets: a mount plate on the pole and an arm reaching out
    // over the road.
    const arms = new THREE.InstancedMesh(
      lampArmGeometry(),
      new THREE.MeshStandardMaterial({ color: 0x2f2924, roughness: 0.9, metalness: 0.0 }),
      furniture.lamps.length,
    );

    // The heads: a warm lens. The colour goes past 1 so the resolve pass's
    // tonemap blows it into a glow.
    const headMaterial = new THREE.MeshBasicMaterial({
      // Warm amber: the tonemap turns a flat white into a grey blob, so the
      // head keeps a strong red/green ratio and a low blue.
      color: new THREE.Color(LAMP_EMISSIVE * 0.5, LAMP_EMISSIVE * 0.175, LAMP_EMISSIVE * 0.04),
    });
    this.lampHeads = new THREE.InstancedMesh(lampHeadGeometry(), headMaterial, furniture.lamps.length);

    // Each bracket's own turn, kept so the head can be rebuilt with it.
    this.lampYaws = furniture.lamps.map((lamp) =>
      Math.atan2(-(lamp.z - lamp.poleZ), lamp.x - lamp.poleX),
    );

    furniture.lamps.forEach((lamp, index) => {
      const yaw = this.lampYaws[index];
      quaternion.setFromAxisAngle(UP, yaw);
      position.set(lamp.poleX, lamp.y, lamp.poleZ);
      scale.set(1, 1, 1);
      matrix.compose(position, quaternion, scale);
      arms.setMatrixAt(index, matrix);

      matrix.compose(position, quaternion, scale);
      this.lampHeads.setMatrixAt(index, matrix);
    });
    arms.instanceMatrix.needsUpdate = true;
    arms.name = 'lampArms';
    this.lampHeads.instanceMatrix.needsUpdate = true;
    this.lampHeads.name = 'lampHeads';
    this.group.add(arms, this.lampHeads);

    this.lampAnchors = furniture.lamps.map(
      (lamp) => new THREE.Vector3(lamp.poleX, lamp.y, lamp.poleZ),
    );
    this.lampPositions = furniture.lamps.map((lamp) => new THREE.Vector3(lamp.x, lamp.y, lamp.z));

    // The long brackets: the ones that climb off the pole and reach over the
    // middle of the roadway.
    const longArms = new THREE.InstancedMesh(
      longLampArmGeometry(),
      new THREE.MeshStandardMaterial({ color: 0x2f2924, roughness: 0.9, metalness: 0.0 }),
      furniture.longLamps.length,
    );
    this.longLampHeads = new THREE.InstancedMesh(
      longLampHeadGeometry(),
      headMaterial,
      furniture.longLamps.length,
    );

    this.longLampYaws = furniture.longLamps.map((lamp) =>
      Math.atan2(-(lamp.z - lamp.poleZ), lamp.x - lamp.poleX),
    );

    furniture.longLamps.forEach((lamp, index) => {
      const yaw = this.longLampYaws[index];
      quaternion.setFromAxisAngle(UP, yaw);
      position.set(lamp.poleX, lamp.y, lamp.poleZ);
      scale.set(1, 1, 1);
      matrix.compose(position, quaternion, scale);
      longArms.setMatrixAt(index, matrix);
      this.longLampHeads.setMatrixAt(index, matrix);
    });
    longArms.instanceMatrix.needsUpdate = true;
    longArms.name = 'longLampArms';
    this.longLampHeads.instanceMatrix.needsUpdate = true;
    this.longLampHeads.name = 'longLampHeads';
    this.group.add(longArms, this.longLampHeads);

    this.longLampAnchors = furniture.longLamps.map(
      (lamp) => new THREE.Vector3(lamp.poleX, lamp.y, lamp.poleZ),
    );
    this.longLampPositions = furniture.longLamps.map(
      (lamp) => new THREE.Vector3(lamp.x, lamp.y, lamp.z),
    );

    // The wire runs: a sagging polyline per span and height, drawn as a
    // camera-facing ribbon. A GL line cannot be widened, and its one-pixel
    // rasterisation is what made the overhead layer crawl as the walker
    // moved; a ribbon with a real width is antialiased by coverage instead.
    const wireGeometry = buildWireRibbon(
      furniture.wires.map((span) => ({
        from: { x: span.from.x, z: span.from.z },
        to: { x: span.to.x, z: span.to.z },
        height: span.height,
        sag: WIRE_SAG,
      })),
      WIRE_SEGMENTS,
    );
    const wireMaterial = createWireMaterial(
      WIRE_HALF_WIDTH,
      WIRE_COLOR,
      window.innerHeight,
      45,
    );
    const wires = new THREE.Mesh(wireGeometry, wireMaterial);
    wires.name = 'wires';
    wires.frustumCulled = false;
    this.group.add(wires);
    this.wireMaterial = wireMaterial;

    scene.add(this.group);
  }

  /**
   * Tells the wire ribbon how large a device pixel is on screen.
   *
   * The ribbon keeps a screen-space minimum width so it never falls below the
   * multisample grid, which needs the drawing buffer's height and the camera's
   * vertical field of view. Call it on resize.
   */
  setViewport(heightPx: number, fovDegrees: number): void {
    const scale = (2 * Math.tan((fovDegrees * Math.PI) / 360)) / Math.max(heightPx, 1);
    this.wireMaterial.uniforms.uPixelScale.value = scale;
  }

  /**
   * Fades the lamp heads out over the edge of the glow range.
   *
   * The update is skipped while the camera stands still, so the walk does
   * not pay for it every frame. The head shrinks to nothing over the last
   * 12 m instead of popping out of existence at the range boundary.
   *
   * The lens is baked at the far end of its bracket, so the instance stays
   * anchored on the pole: the fade scales the lens down towards the pole
   * instead of teleporting it. The instance also has to keep the bracket's
   * own turn -- the lens is baked in the bracket's frame, so a head rebuilt
   * without that turn leaves its housing and hangs in the air.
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
      position.copy(this.lampAnchors[index]);
      // The lens is baked at the far end of the bracket, so the head has to
      // keep the bracket's turn. Left at the identity, the head turned to
      // world +X and the lens left its housing to hang in the air.
      quaternion.setFromAxisAngle(UP, this.lampYaws[index]);
      scale.set(s, s, s);
      matrix.compose(position, quaternion, scale);
      this.lampHeads.setMatrixAt(index, matrix);
    });
    this.lampHeads.instanceMatrix.needsUpdate = true;

    this.longLampPositions.forEach((p, index) => {
      const dist = p.distanceTo(cameraPosition);
      const fade = THREE.MathUtils.clamp((LAMP_GLOW_RANGE - dist) / 12, 0, 1);
      const s = fade * fade * (3 - 2 * fade);
      position.copy(this.longLampAnchors[index]);
      quaternion.setFromAxisAngle(UP, this.longLampYaws[index]);
      scale.set(s, s, s);
      matrix.compose(position, quaternion, scale);
      this.longLampHeads.setMatrixAt(index, matrix);
    });
    this.longLampHeads.instanceMatrix.needsUpdate = true;
  }
}
