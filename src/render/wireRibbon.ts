/**
 * The wire ribbon: a camera-facing strip around a polyline.
 *
 * A GL line is one device pixel wide no matter how far away it is, so as the
 * walker moves its rasterisation snaps from pixel row to pixel row and the
 * whole overhead layer crawls (the measured brightness jitter was 85.7%).
 * A ribbon with a real width is antialiased by multisample coverage instead
 * -- but only once it covers at least one MSAA sample per pixel: thinner
 * than that, the ribbon falls *between* the sample points and reads as a
 * string of beads. Hence the screen-space floor below.
 *
 * Both the run along the street and the drop lines across it are drawn with
 * this machinery: they are the same cable, seen from two directions, and the
 * constraint that keeps them from crawling applies to both.
 */

import * as THREE from 'three';

/**
 * The narrowest a wire is allowed to rasterise, in device pixels.
 *
 * 4x MSAA takes four samples per pixel in a rotated grid; a strip narrower
 * than ~1.2 px can pass between them, leaving whole pixels uncovered and
 * breaking the cable into dots. 1.6 px keeps at least one sample hit in
 * every pixel along the line while staying below the two pixels that would
 * make the wire read as a cable bundle rather than a wire.
 */
export const WIRE_MIN_PIXELS = 1.6;

/** The wire ribbon's vertex shader: a camera-facing strip around the polyline. */
export const WIRE_VERTEX_SHADER = /* glsl */ `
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
    // breaks into beads; up close its true width takes over.
    float depth = -(viewMatrix * world).z;
    float halfWidth = max(uHalfWidth, uMinHalfPixels * depth * uPixelScale);
    gl_Position = projectionMatrix * viewMatrix * (world + vec4(across * halfWidth * aSide, 0.0));
  }
`;

/** The wire ribbon's fragment shader: a flat silhouette colour, full coverage. */
export const WIRE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  void main() {
    // Alpha stays 1: the resolve pass reads it as the pixel's geometry
    // coverage, which is what cuts the sky and the cloud behind the wire.
    gl_FragColor = vec4(uColor, 1.0);
  }
`;

/** One span of wire: two ends and the sag between them. */
export interface RibbonSpan {
  /** The first end of the span, in world XZ. */
  from: { x: number; z: number };
  /** The second end of the span, in world XZ. */
  to: { x: number; z: number };
  /** The height of the wire at its ends (m). */
  height: number;
  /** How much the wire sags in the middle of the span (m). */
  sag: number;
}

/** A point on a span, with the parabola's sag. */
function pointOnSpan(span: RibbonSpan, t: number): [number, number, number] {
  const x = span.from.x + (span.to.x - span.from.x) * t;
  const z = span.from.z + (span.to.z - span.from.z) * t;
  const y = span.height - span.sag * 4 * t * (1 - t);
  return [x, y, z];
}

/**
 * Appends one ribbon segment to the wire buffers.
 *
 * Every segment carries its own direction (the ribbon is widened in the
 * vertex shader, perpendicular to that direction and to the view ray) and a
 * side flag of -1/+1, so one draw call covers every span in the world.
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

/**
 * Builds the ribbon geometry of a set of spans.
 *
 * The polyline of a span is sampled into `segments` quads, so the sag is a
 * curve and not a straight line.
 */
export function buildWireRibbon(
  spans: readonly RibbonSpan[],
  segments: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const directions: number[] = [];
  const sides: number[] = [];
  const indices: number[] = [];
  for (const span of spans) {
    for (let s = 0; s < segments; s++) {
      pushWireSegment(
        positions,
        directions,
        sides,
        indices,
        pointOnSpan(span, s / segments),
        pointOnSpan(span, (s + 1) / segments),
      );
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aDirection', new THREE.Float32BufferAttribute(directions, 3));
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 1));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Creates the ribbon's material.
 *
 * `halfWidth` is the cable's own half width in metres: the run along the
 * street is a 2 cm cable, the drop line across it is heavier.
 */
export function createWireMaterial(
  halfWidth: number,
  color: number,
  viewportHeight: number,
  fovDegrees: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: WIRE_VERTEX_SHADER,
    fragmentShader: WIRE_FRAGMENT_SHADER,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uHalfWidth: { value: halfWidth },
      uMinHalfPixels: { value: WIRE_MIN_PIXELS * 0.5 },
      uPixelScale: { value: (2 * Math.tan((fovDegrees * Math.PI) / 360)) / Math.max(viewportHeight, 1) },
    },
    side: THREE.DoubleSide,
  });
}
