/**
 * The mesh builder for the city fixtures: poles, crossarms, lamp brackets,
 * and the facade and rooftop props.
 *
 * Every fixture is a handful of boxes and cylinders, so the builder keeps one
 * list and bakes them into a single geometry. The winding follows the Rust
 * build's `push_box`: the corners are ordered so the face normal points out
 * of the box, which is what keeps the front-face culling on the right side.
 *
 * The builder works in a **local frame** that it is told about: `along` runs
 * along the facade, `out` runs away from it, and `y` is up. A prop is then
 * baked in the frame of the building it hangs on, and every vertex lands
 * straight into the merged city buffer -- no per-instance matrices, one draw
 * call for the whole city's clutter.
 */

import * as THREE from 'three';

export class FixtureMesh {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  /** The frame the local coordinates are placed in. */
  private origin = new THREE.Vector3();
  private along = new THREE.Vector3(1, 0, 0);
  private out = new THREE.Vector3(0, 0, 1);

  /** The colour the next faces are pushed with. */
  color: [number, number, number] = [1, 1, 1];

  /**
   * Whether the frame is mirrored.
   *
   * A frame whose `out` axis points the other way is a reflection, and a
   * reflection reverses the winding: the faces would be culled from the
   * outside and the prop would disappear. With the flag on, the winding and
   * the normal follow the mirror.
   */
  mirrored = false;

  /** Sets the frame the local coordinates are placed in. */
  setFrame(origin: THREE.Vector3, along: THREE.Vector3, out: THREE.Vector3): void {
    this.origin.copy(origin);
    this.along.copy(along);
    this.out.copy(out);
  }

  /** A local point (along, up, out) in world coordinates. */
  private point(x: number, y: number, z: number): [number, number, number] {
    return [
      this.origin.x + this.along.x * x + this.out.x * z,
      this.origin.y + this.along.y * x + this.out.y * z + y,
      this.origin.z + this.along.z * x + this.out.z * z,
    ];
  }

  /** Adds a quad in local coordinates, with its own outward normal. */
  quadLocal(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
  ): void {
    const world = [this.point(...a), this.point(...b), this.point(...c), this.point(...d)];
    const normal = faceNormal(world[0], world[1], world[2]);
    if (this.mirrored) {
      // The frame is a reflection: the winding and the normal both follow it,
      // or the face is culled from the outside.
      this.quadWorld(
        world[0],
        world[3],
        world[2],
        world[1],
        [-normal[0], -normal[1], -normal[2]],
      );
    } else {
      this.quadWorld(world[0], world[1], world[2], world[3], normal);
    }
  }

  /** Adds a quad in world coordinates. */
  quadWorld(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    normal: [number, number, number],
  ): void {
    const base = this.positions.length / 3;
    for (const v of [a, b, c, d]) {
      this.positions.push(v[0], v[1], v[2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      this.colors.push(this.color[0], this.color[1], this.color[2]);
    }
    this.uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Adds a triangle in world coordinates. */
  triWorld(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    normal: [number, number, number],
  ): void {
    const base = this.positions.length / 3;
    for (const v of [a, b, c]) {
      this.positions.push(v[0], v[1], v[2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      this.colors.push(this.color[0], this.color[1], this.color[2]);
    }
    this.uvs.push(0, 0, 1, 0, 1, 1);
    this.indices.push(base, base + 1, base + 2);
  }

  /** Adds one box, in local coordinates. */
  addBox(
    min: [number, number, number],
    max: [number, number, number],
  ): void {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    this.quadLocal([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    this.quadLocal([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    this.quadLocal([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    this.quadLocal([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    this.quadLocal([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    this.quadLocal([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  }

  /**
   * Adds a box whose corners are rotated about the local z axis around a
   * pivot -- the diagonal strut of the long lamp bracket is the one part that
   * is not axis-aligned.
   */
  addBoxRotatedZ(
    min: [number, number, number],
    max: [number, number, number],
    pivot: [number, number],
    angle: number,
  ): void {
    const [s, c] = [Math.sin(angle), Math.cos(angle)];
    const map = (p: [number, number, number]): [number, number, number] => {
      const dx = p[0] - pivot[0];
      const dy = p[1] - pivot[1];
      return [pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c, p[2]];
    };
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    this.quadLocal(map([x1, y0, z1]), map([x1, y0, z0]), map([x1, y1, z0]), map([x1, y1, z1]));
    this.quadLocal(map([x0, y0, z0]), map([x0, y0, z1]), map([x0, y1, z1]), map([x0, y1, z0]));
    this.quadLocal(map([x0, y1, z1]), map([x1, y1, z1]), map([x1, y1, z0]), map([x0, y1, z0]));
    this.quadLocal(map([x0, y0, z0]), map([x1, y0, z0]), map([x1, y0, z1]), map([x0, y0, z1]));
    this.quadLocal(map([x0, y0, z1]), map([x1, y0, z1]), map([x1, y1, z1]), map([x0, y1, z1]));
    this.quadLocal(map([x1, y0, z0]), map([x0, y0, z0]), map([x0, y1, z0]), map([x1, y1, z0]));
  }

  /**
   * Adds a cylinder standing on the local y = 0, with an elliptical section.
   *
   * The Rust build scales one unit cylinder per instance, so a water tank is
   * slightly elliptical when its width and depth differ.
   */
  addCylinder(
    cx: number,
    cz: number,
    rx: number,
    rz: number,
    height: number,
    segments = 10,
  ): void {
    const bottom: [number, number, number][] = [];
    const top: [number, number, number][] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);
      bottom.push([cx + dx * rx, 0, cz + dz * rz]);
      top.push([cx + dx * rx, height, cz + dz * rz]);
    }
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      // Wound so the side face looks outwards.
      this.quadLocal(bottom[j], bottom[i], top[i], top[j]);
    }
    // The cap on top, and the one on the ground.
    const up: [number, number, number] = [0, 1, 0];
    const down: [number, number, number] = [0, -1, 0];
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      // The caps keep their normal -- a mirror about the frame's z axis
      // leaves the vertical axis alone -- but the winding follows it.
      this.triLocal([cx, height, cz], top[j], top[i], up);
      this.triLocal([cx, 0, cz], bottom[i], bottom[j], down);
    }
  }

  /**
   * Adds a cylinder band between two radii, standing from `y0` to `y1`.
   *
   * Stacked bands make the cooling tower's shell: a wide base, a narrow waist
   * and a flared crown. `addCylinder` is the constant-radius case but always
   * stands on the ground, which a shed's deck is not.
   */
  addCylinderBand(
    cx: number,
    cz: number,
    rx0: number,
    rz0: number,
    rx1: number,
    rz1: number,
    y0: number,
    y1: number,
    segments = 10,
  ): void {
    const lower: [number, number, number][] = [];
    const upper: [number, number, number][] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);
      lower.push([cx + dx * rx0, y0, cz + dz * rz0]);
      upper.push([cx + dx * rx1, y1, cz + dz * rz1]);
    }
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      this.quadLocal(lower[j], lower[i], upper[i], upper[j]);
    }
    // The cap on top, and the one at the band's base.
    const up: [number, number, number] = [0, 1, 0];
    const down: [number, number, number] = [0, -1, 0];
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      this.triLocal([cx, y1, cz], upper[j], upper[i], up);
      this.triLocal([cx, y0, cz], lower[i], lower[j], down);
    }
  }

  /** Adds a triangle in local coordinates, with an explicit normal. */
  private triLocal(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    normal: [number, number, number],
  ): void {
    const world = [this.point(...a), this.point(...b), this.point(...c)];
    if (this.mirrored) {
      this.triWorld(world[0], world[2], world[1], normal);
    } else {
      this.triWorld(world[0], world[1], world[2], normal);
    }
  }

  /**
   * Adds a prism: a (z, y) section extruded along the local x axis.
   *
   * The section is the cross-section of the 雨棚: a slab with a tilted outer
   * edge, so the canvas sheds its rain towards the street. The section may
   * be any convex polygon -- the solar heater's tank is an octagon -- and
   * the end caps fan around its first point.
   */
  addPrism(
    section: readonly (readonly [number, number])[],
    x0: number,
    x1: number,
  ): void {
    const at = (c: readonly [number, number], x: number): [number, number, number] => [x, c[1], c[0]];
    const count = section.length;
    if (count === 4) {
      // The end caps: the +x cap follows the section, the -x cap reverses it.
      this.quadLocal(
        at(section[0], x1),
        at(section[1], x1),
        at(section[2], x1),
        at(section[3], x1),
      );
      this.quadLocal(
        at(section[3], x0),
        at(section[2], x0),
        at(section[1], x0),
        at(section[0], x0),
      );
    } else {
      // The same caps as a triangle fan around the section's first point.
      for (let i = 1; i < count - 1; i++) {
        this.capTri(at(section[0], x1), at(section[i], x1), at(section[i + 1], x1));
        this.capTri(at(section[0], x0), at(section[i + 1], x0), at(section[i], x0));
      }
    }
    // The swept faces, one per section edge.
    for (let i = 0; i < count; i++) {
      const a = section[i];
      const b = section[(i + 1) % count];
      this.quadLocal(at(a, x1), at(a, x0), at(b, x0), at(b, x1));
    }
  }

  /** One triangle of a prism cap: the winding and the normal follow the mirror. */
  private capTri(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
  ): void {
    const world = [this.point(...a), this.point(...b), this.point(...c)];
    const normal = faceNormal(world[0], world[1], world[2]);
    if (this.mirrored) {
      this.triWorld(world[0], world[2], world[1], [-normal[0], -normal[1], -normal[2]]);
    } else {
      this.triWorld(world[0], world[1], world[2], normal);
    }
  }

  /** Bakes the fixtures into one geometry. */
  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** The right-hand-rule normal of a triangle. */
function faceNormal(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): [number, number, number] {
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal: [number, number, number] = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  return length > 1e-9
    ? [normal[0] / length, normal[1] / length, normal[2] / length]
    : [0, 1, 0];
}
