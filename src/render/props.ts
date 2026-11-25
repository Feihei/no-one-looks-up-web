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

/**
 * The half width of a wire (m): a 2 cm cable, the diameter of a real drop wire.
 *
 * The width is what makes the wire stop flickering. A GL line is one device
 * pixel wide no matter how far away it is, so as the walker moves its
 * rasterisation snaps from pixel row to pixel row and the whole overhead layer
 * crawls. A ribbon with a real width is antialiased by multisample coverage
 * instead — but only once it covers at least one MSAA sample per pixel:
 * thinner than that, the ribbon falls *between* the sample points and reads as
 * a string of beads. Hence the screen-space floor below.
 */
const WIRE_HALF_WIDTH = 0.01;

/**
 * The narrowest a wire is allowed to rasterise, in device pixels.
 *
 * 4x MSAA takes four samples per pixel in a rotated grid; a strip narrower
 * than ~1.2 px can pass between them, leaving whole pixels uncovered and
 * breaking the cable into dots. 1.6 px keeps at least one sample hit in every
 * pixel along the line while staying below the two pixels that would make the
 * wire read as a cable bundle rather than a wire.
 */
const WIRE_MIN_PIXELS = 1.6;

/** The wire ribbon's vertex shader: a camera-facing strip around the polyline. */
const WIRE_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aDirection;
  attribute float aSide;
  uniform float uHalfWidth;
  uniform float uMinHalfPixels;
  // World size of one device pixel at 1 m: 2*tan(fov/2)/viewportHeight.
  uniform float uPixelScale;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec3 direction = normalize(mat3(modelMatrix) * aDirection);
    // The strip's width axis: perpendicular to the wire and to the view ray,
    // so the ribbon always turns its face to the camera.
    vec3 across = cross(direction, cameraPosition - world.xyz);
    float lengthAcross = length(across);
    across = lengthAcross > 1e-6 ? across / lengthAcross : vec3(1.0, 0.0, 0.0);
    // A wire far away must not thin out below the multisample grid, or it
    // breaks into beads; up close its true 2 cm width takes over.
    float depth = -(viewMatrix * world).z;
    float halfWidth = max(uHalfWidth, uMinHalfPixels * depth * uPixelScale);
    gl_Position = projectionMatrix * viewMatrix * (world + vec4(across * halfWidth * aSide, 0.0));
  }
`;

/** The wire ribbon's fragment shader: a flat silhouette colour, full coverage. */
const WIRE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  void main() {
    // Alpha stays 1: the resolve pass reads it as the pixel's geometry
    // coverage, which is what cuts the sky and the cloud behind the wire.
    gl_FragColor = vec4(uColor, 1.0);
  }
`;

export class StreetProps {
  readonly group = new THREE.Group();

  private readonly lampHeads: THREE.InstancedMesh;
  private readonly lampPositions: readonly THREE.Vector3[];
  private readonly wireMaterial: THREE.ShaderMaterial;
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

    // The wire runs: a sagging polyline per span and height, drawn as a
    // camera-facing ribbon. A GL line cannot be widened, and its one-pixel
    // rasterisation is what made the overhead layer crawl as the walker
    // moved; a ribbon with a real width is antialiased by coverage instead.
    const wirePositions: number[] = [];
    const wireDirections: number[] = [];
    const wireSides: number[] = [];
    const wireIndices: number[] = [];
    for (const span of furniture.wires) {
      for (let s = 0; s < WIRE_SEGMENTS; s++) {
        pushWireSegment(
          wirePositions,
          wireDirections,
          wireSides,
          wireIndices,
          pointOnSpan(span, s / WIRE_SEGMENTS),
          pointOnSpan(span, (s + 1) / WIRE_SEGMENTS),
        );
      }
    }
    const wireGeometry = new THREE.BufferGeometry();
    wireGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
    wireGeometry.setAttribute('aDirection', new THREE.Float32BufferAttribute(wireDirections, 3));
    wireGeometry.setAttribute('aSide', new THREE.Float32BufferAttribute(wireSides, 1));
    wireGeometry.setIndex(wireIndices);
    wireGeometry.computeBoundingSphere();
    const wireMaterial = new THREE.ShaderMaterial({
      vertexShader: WIRE_VERTEX_SHADER,
      fragmentShader: WIRE_FRAGMENT_SHADER,
      uniforms: {
        uColor: { value: new THREE.Color(0x14110f) },
        uHalfWidth: { value: WIRE_HALF_WIDTH },
        uMinHalfPixels: { value: WIRE_MIN_PIXELS * 0.5 },
        uPixelScale: { value: 2 * Math.tan((45 * Math.PI) / 360) / window.innerHeight },
      },
      side: THREE.DoubleSide,
    });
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

/**
 * Appends one ribbon segment to the wire buffers.
 *
 * Every segment carries its own direction (the ribbon is widened in the vertex
 * shader, perpendicular to that direction and to the view ray) and a side flag
 * of -1/+1, so one draw call covers every span and height in the world.
 */
function pushWireSegment(
  positions: number[],
  directions: number[],
  sides: number[],
  indices: number[],
  from: [number, number, number],
  to: [number, number, number],
): void {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dy, dz);
  if (length < 1e-4) return;
  const direction = [dx / length, dy / length, dz / length];
  const base = positions.length / 3;
  for (const point of [from, to]) {
    for (const side of [-1, 1]) {
      positions.push(point[0], point[1], point[2]);
      directions.push(direction[0], direction[1], direction[2]);
      sides.push(side);
    }
  }
  indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
}
