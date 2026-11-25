/**
 * The city meshes: the ground, the buildings and the trees.
 *
 * The Bevy build spawns one entity per building with a baked facade mesh; the
 * web build merges every building of a style into a single buffer geometry,
 * because a street-level walk touches a handful of buildings at a time and
 * the whole city has to fit in one frame's draw budget.
 *
 * The facade UVs are baked per building: the u axis counts texture tiles
 * (four bays each) along the facade and the v axis counts floors, so every
 * window keeps its physical size no matter how long the building is.
 */

import * as THREE from 'three';

import type { BandBuilding, BandContent } from '../core/band';
import { BAYS_PER_TILE, FLOORS_PER_TILE, WEAR_VARIANTS, facadeTexture, type FacadeMaps } from './facadeTexture';
import { type FacadeStyle, facadeDims, facadeVariant } from '../core/facade';
import { type PlacedBuilding } from '../core/placement';
import { type SeasonParams } from '../core/season';

/** The world the city is built from. */
export interface CityPlan {
  buildings: PlacedBuilding[];
  band: BandContent;
  season: SeasonParams;
}

/** One volume the city is made of. */
interface Volume {
  style: FacadeStyle;
  x: number;
  z: number;
  /** Extent along the facade. */
  width: number;
  /** Extent away from the facade. */
  depth: number;
  height: number;
  yaw: number;
  /** Which wear variant of the facade texture this volume wears. */
  variant: number;
  /** The per-building albedo tint, so one block is not one sticker repeated. */
  tint: [number, number, number];
}

/** A geometry under construction. */
class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];
  /** The tint the next quads are pushed with. */
  tint: [number, number, number] = [1, 1, 1];

  /** Adds a quad as two triangles. */
  quad(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3,
    normal: THREE.Vector3,
    uv: [number, number][],
  ): void {
    const base = this.positions.length / 3;
    for (const v of [a, b, c, d]) {
      this.positions.push(v.x, v.y, v.z);
      this.normals.push(normal.x, normal.y, normal.z);
      this.colors.push(this.tint[0], this.tint[1], this.tint[2]);
    }
    for (const [u, v] of uv) this.uvs.push(u, v);
    // The triangles are wound counter-clockwise seen from the side the normal
    // points at, so the front-face culling keeps the face exactly where its
    // normal says it is. The winding is taken from the normal and not from the
    // order the corners are written in: a wall wound the other way round is a
    // wall that is culled from the outside and the block loses its volume.
    if (this.facesAway(a, b, c, normal)) {
      this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    } else {
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /** True when the triangle a-b-c is wound against the given normal. */
  private facesAway(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    normal: THREE.Vector3,
  ): boolean {
    const ab = b.clone().sub(a);
    const ac = c.clone().sub(a);
    return ab.cross(ac).dot(normal) < 0;
  }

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

  /** Adds a box aligned to the volume's local axes: five faces, no bottom. */
  box(
    center: THREE.Vector3,
    along: THREE.Vector3,
    out: THREE.Vector3,
    sx: number,
    sy: number,
    sz: number,
  ): void {
    const hx = sx * 0.5;
    const hz = sz * 0.5;
    const corner = (a: number, o: number, y: number): THREE.Vector3 =>
      center.clone().addScaledVector(along, a).addScaledVector(out, o).setY(y);
    const uv: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    // The four sides, wound outward. Each face's normal points out of the box:
    // the pair across the `along` axis faces ±along, the pair across the `out`
    // axis faces ±out.
    this.quad(
      corner(-hx, -hz, 0), corner(hx, -hz, 0), corner(hx, -hz, sy), corner(-hx, -hz, sy),
      out.clone().negate(), uv,
    );
    this.quad(
      corner(hx, hz, 0), corner(-hx, hz, 0), corner(-hx, hz, sy), corner(hx, hz, sy),
      out, uv,
    );
    this.quad(
      corner(hx, -hz, 0), corner(hx, hz, 0), corner(hx, hz, sy), corner(hx, -hz, sy),
      along, uv,
    );
    this.quad(
      corner(-hx, hz, 0), corner(-hx, -hz, 0), corner(-hx, -hz, sy), corner(-hx, hz, sy),
      along.clone().negate(), uv,
    );
    // The top, seen only from neighbouring taller buildings.
    this.quad(
      corner(-hx, -hz, sy), corner(-hx, hz, sy), corner(hx, hz, sy), corner(hx, -hz, sy),
      new THREE.Vector3(0, 1, 0), uv,
    );
  }
}

/** The roof surface of a volume, as a fraction of the vertex tint. */
const ROOF_TINT: [number, number, number] = [0.165, 0.153, 0.141];

/**
 * The height of a volume, snapped to whole floors.
 *
 * The facade counts floors down from the roofline, so a half floor would cut
 * the top row of windows. The walls and the roof have to agree on this
 * number: a roof on the unsnapped height floats above its own block with a
 * strip of sky under it.
 */
function snappedHeight(volume: Volume, dims: { bay: number; floor: number }): number {
  const floors = Math.max(1, Math.round(volume.height / dims.floor));
  return floors * dims.floor;
}

function pushVolume(
  builder: MeshBuilder,
  volume: Volume,
  dims: { bay: number; floor: number },
): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  const cos = Math.cos(volume.yaw);
  const sin = Math.sin(volume.yaw);

  // The local axes: `along` runs along the facade, `out` away from it.
  const along = new THREE.Vector3(cos, 0, sin);
  const out = new THREE.Vector3(-sin, 0, cos);
  const center = new THREE.Vector3(volume.x, 0, volume.z);

  const corner = (a: number, o: number, y: number): THREE.Vector3 =>
    center.clone().addScaledVector(along, a).addScaledVector(out, o).setY(y);

  // The walls stand on the snapped height: the facade counts floors down
  // from the roofline, so a half floor would cut the top row of windows.
  const height = snappedHeight(volume, dims);

  builder.tint = volume.tint;

  const uScale = volume.width / (dims.bay * BAYS_PER_TILE);
  const vScale = height / (dims.floor * FLOORS_PER_TILE);
  const sideUScale = volume.depth / (dims.bay * BAYS_PER_TILE);

  // The facade (front) and the back wall.
  const frontBottomL = corner(-halfWidth, halfDepth, 0);
  const frontBottomR = corner(halfWidth, halfDepth, 0);
  const frontTopR = corner(halfWidth, halfDepth, height);
  const frontTopL = corner(-halfWidth, halfDepth, height);
  builder.quad(
    frontBottomL,
    frontBottomR,
    frontTopR,
    frontTopL,
    out,
    [
      [0, vScale],
      [uScale, vScale],
      [uScale, 0],
      [0, 0],
    ],
  );

  const backBottomL = corner(-halfWidth, -halfDepth, 0);
  const backBottomR = corner(halfWidth, -halfDepth, 0);
  const backTopR = corner(halfWidth, -halfDepth, height);
  const backTopL = corner(-halfWidth, -halfDepth, height);
  builder.quad(
    backBottomR,
    backBottomL,
    backTopL,
    backTopR,
    out.clone().negate(),
    [
      [0, vScale],
      [uScale, vScale],
      [uScale, 0],
      [0, 0],
    ],
  );

  // The two flanks.
  const leftNormal = along.clone().negate();
  builder.quad(
    corner(halfWidth, -halfDepth, 0),
    corner(halfWidth, halfDepth, 0),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    along,
    [
      [0, vScale],
      [sideUScale, vScale],
      [sideUScale, 0],
      [0, 0],
    ],
  );
  builder.quad(
    corner(-halfWidth, halfDepth, 0),
    corner(-halfWidth, -halfDepth, 0),
    corner(-halfWidth, -halfDepth, height),
    corner(-halfWidth, halfDepth, height),
    leftNormal,
    [
      [0, vScale],
      [sideUScale, vScale],
      [sideUScale, 0],
      [0, 0],
    ],
  );

  // The parapet: a low lip above the roofline, sitting on the same planes as
  // the walls. Its UVs stay inside the tile's plain-wall strip, so no window
  // fragment stretches across it.
  const parapetH = 0.55;
  const wallUv: [number, number][] = [
    [0.01, 0.05],
    [0.04, 0.05],
    [0.04, 0.01],
    [0.01, 0.01],
  ];
  builder.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height + parapetH),
    corner(-halfWidth, halfDepth, height + parapetH),
    out,
    wallUv,
  );
  builder.quad(
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height + parapetH),
    corner(halfWidth, -halfDepth, height + parapetH),
    out.clone().negate(),
    wallUv,
  );
  builder.quad(
    corner(halfWidth, -halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height + parapetH),
    corner(halfWidth, -halfDepth, height + parapetH),
    along,
    wallUv,
  );
  builder.quad(
    corner(-halfWidth, halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height + parapetH),
    corner(-halfWidth, halfDepth, height + parapetH),
    leftNormal,
    wallUv,
  );

  // The rooftop clutter: a hashed AC unit or water tank on the bigger roofs,
  // so the skyline does not end in one flat cap.
  const area = volume.width * volume.depth;
  if (area > 55 && hash(volume.x, volume.z) < 0.8) {
    const boxes = hash(volume.z, volume.x) < 0.5 ? 1 : 2;
    for (let b = 0; b < boxes; b++) {
      const r1 = hash(volume.x + b * 17.3, volume.z - b * 31.7);
      const r2 = hash(volume.x - b * 11.1, volume.z + b * 7.7);
      const r3 = hash(volume.x + b * 5.9, volume.z + b * 13.3);
      const sx = 1.2 + r1 * 1.6;
      const sz = 1.2 + r2 * 1.6;
      const sy = 0.8 + r3 * 1.4;
      const ax = (r1 - 0.5) * volume.width * 0.5;
      const az = (r2 - 0.5) * volume.depth * 0.5;
      builder.tint = [0.55 * volume.tint[0], 0.52 * volume.tint[1], 0.5 * volume.tint[2]];
      builder.box(corner(ax, az, height + sy * 0.5), along, out, sx, sy, sz);
    }
  }
  builder.tint = [1, 1, 1];
}

/** The roof caps of every volume, merged into one flat geometry. */
function pushRoof(builder: MeshBuilder, volume: Volume, dims: { bay: number; floor: number }): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  const cos = Math.cos(volume.yaw);
  const sin = Math.sin(volume.yaw);
  const along = new THREE.Vector3(cos, 0, sin);
  const out = new THREE.Vector3(-sin, 0, cos);
  const center = new THREE.Vector3(volume.x, 0, volume.z);
  const corner = (a: number, o: number, y: number): THREE.Vector3 =>
    center.clone().addScaledVector(along, a).addScaledVector(out, o).setY(y);
  // The roof sits on the wall top, not on the unsnapped height.
  const height = snappedHeight(volume, dims);

  // The roof keeps the volume's tint, dropped toward the dark roof base: a
  // block's roofs vary with its walls instead of one flat colour.
  builder.tint = [
    ROOF_TINT[0] * volume.tint[0],
    ROOF_TINT[1] * volume.tint[1],
    ROOF_TINT[2] * volume.tint[2],
  ];
  builder.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    new THREE.Vector3(0, 1, 0),
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  );
  builder.tint = [1, 1, 1];
}

/** The style a block's buildings wear. */
function styleOf(kind: string): FacadeStyle {
  switch (kind) {
    case 'Apartment':
      return 'apartment';
    case 'Factory':
      return 'factory';
    case 'UrbanVillage':
      return 'urban_village';
    default:
      return 'old_city';
  }
}

/**
 * The colour of the foliage.
 *
 * The tint is a multiplier on the near-black silhouette the Bevy build ships,
 * so the crown keeps its dusk value in every season and only its hue changes.
 */
export { foliageLinearColor as foliageColor } from './trees';

/** One merged facade buffer: the buildings of one style and wear variant. */
export interface FacadeGeometry {
  style: FacadeStyle;
  variant: number;
  geometry: THREE.BufferGeometry;
}

/** The city's geometry, apart from its materials. */
export interface CityGeometry {
  facades: FacadeGeometry[];
  roofs: THREE.BufferGeometry;
}

/**
 * Builds the city geometry, one merged buffer per style and wear variant plus
 * the roof caps.
 *
 * The geometry is built apart from the materials because the facade textures
 * need a canvas: the winding of every wall can be checked without one.
 */
export function buildCityGeometry(plan: CityPlan): CityGeometry {
  const volumes: Volume[] = [];
  for (const building of plan.buildings) {
    volumes.push({
      style: styleOf(building.kind),
      x: building.x,
      z: building.z,
      width: building.width,
      depth: building.depth,
      height: building.height,
      yaw: building.yaw,
      variant: buildingVariant(building.x, building.z),
      tint: buildingTint(building.x, building.z),
    });
  }
  for (const building of plan.band.buildings as BandBuilding[]) {
    volumes.push({
      style: building.style,
      x: building.x,
      z: building.z,
      width: building.width,
      depth: building.depth,
      height: building.height,
      yaw: building.yaw,
      variant: buildingVariant(building.x, building.z),
      tint: buildingTint(building.x, building.z),
    });
  }

  // One mesh per style and wear variant: the facades of a group share one
  // texture pair, the tint varies per building through the vertex colours.
  const styles: FacadeStyle[] = ['old_city', 'apartment', 'factory', 'urban_village'];
  const facades: FacadeGeometry[] = [];
  for (const style of styles) {
    const dims = facadeDims(style);
    for (let variant = 0; variant < WEAR_VARIANTS; variant++) {
      const builder = new MeshBuilder();
      let count = 0;
      for (const volume of volumes) {
        if (volume.style !== style || volume.variant !== variant) continue;
        pushVolume(builder, volume, dims);
        count++;
      }
      if (count === 0) continue;
      facades.push({ style, variant, geometry: builder.build() });
    }
  }

  // The roofs, one flat dark surface over every volume, tinted per building.
  const roofBuilder = new MeshBuilder();
  for (const volume of volumes) pushRoof(roofBuilder, volume, facadeDims(volume.style));
  return { facades, roofs: roofBuilder.build() };
}

/** Builds the whole city into a scene. */
export function buildCity(scene: THREE.Scene, plan: CityPlan): THREE.Group {
  const group = new THREE.Group();
  group.name = 'city';

  // The ground: the streets are the negative space, so one plane under
  // everything is the street surface.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1400, 1400),
    new THREE.MeshStandardMaterial({ color: 0x1d1a18, roughness: 1.0, metalness: 0.0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(400, 0, 400);
  group.add(ground);

  const { facades, roofs: roofGeometry } = buildCityGeometry(plan);

  for (const facade of facades) {
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      vertexColors: true,
    });
    // The facade texture is per style and wear; the material is shared by
    // the mesh. The lit panes glow on their own through the emissive map,
    // independent of how little sky light reaches the wall.
    const maps = facadeMap(facade.style, facade.variant);
    material.map = maps.map;
    material.emissiveMap = maps.emissiveMap;
    material.emissive = new THREE.Color(1, 1, 1);
    material.emissiveIntensity = 1.6;
    const mesh = new THREE.Mesh(facade.geometry, material);
    mesh.name = `facades_${facade.style}_${facade.variant}`;
    group.add(mesh);
  }

  const roofs = new THREE.Mesh(
    roofGeometry,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.0, vertexColors: true }),
  );
  roofs.name = 'roofs';
  group.add(roofs);

  scene.add(group);
  return group;
}

/** The facade texture cache: one texture pair per style and wear variant. */
const TEXTURES = new Map<string, FacadeMaps>();

function facadeMap(style: FacadeStyle, variant: number): FacadeMaps {
  const key = `${style}:${variant}`;
  const cached = TEXTURES.get(key);
  if (cached) return cached;
  const wear = WEAR_VARIANTS > 1 ? variant / (WEAR_VARIANTS - 1) : 0;
  const maps = facadeTexture(style, wear);
  TEXTURES.set(key, maps);
  return maps;
}

/** A small deterministic hash of a world position, for the per-building draws. */
function hash(x: number, z: number): number {
  let h = Math.imul(Math.round(x * 7.31) | 0, 0x9e3779b1) ^ Math.imul(Math.round(z * 7.31) | 0, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Which wear variant the building at a position wears. */
function buildingVariant(x: number, z: number): number {
  return facadeVariant(x, z) % WEAR_VARIANTS;
}

/**
 * The per-building albedo tint.
 *
 * A brightness draw and a warm/cool draw, both hashed on the position: a
 * block reads as separately painted walls instead of one sticker repeated,
 * without needing a texture per building.
 */
function buildingTint(x: number, z: number): [number, number, number] {
  const h1 = hash(x, z);
  const h2 = hash(z + 0.5, x - 0.5);
  const bright = 0.8 + 0.3 * h1;
  const warm = (h2 - 0.5) * 0.14;
  return [bright * (1 + warm), bright, bright * (1 - warm)];
}
