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
import {
  GABLE_EAVE,
  PARAPET_WALL,
  roofProfile,
  roofRise,
  roofTeeth,
  roofTint,
  type RoofProfile,
} from '../core/roof';
import { type SeasonParams } from '../core/season';
import { buildBuildingPropsGeometry } from './buildingProps';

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
  /** Which facade variant this volume carries: the roof's rise follows it. */
  roofVariant: number;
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

  /** Adds one triangle, wound from its own normal. */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, normal: THREE.Vector3): void {
    const base = this.positions.length / 3;
    for (const v of [a, b, c]) {
      this.positions.push(v.x, v.y, v.z);
      this.normals.push(normal.x, normal.y, normal.z);
      this.colors.push(this.tint[0], this.tint[1], this.tint[2]);
    }
    this.uvs.push(0, 0, 1, 0, 1, 1);
    if (this.facesAway(a, b, c, normal)) {
      this.indices.push(base, base + 2, base + 1);
    } else {
      this.indices.push(base, base + 1, base + 2);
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
    yBase = 0,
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
      corner(-hx, -hz, yBase), corner(hx, -hz, yBase),
      corner(hx, -hz, yBase + sy), corner(-hx, -hz, yBase + sy),
      out.clone().negate(), uv,
    );
    this.quad(
      corner(hx, hz, yBase), corner(-hx, hz, yBase),
      corner(-hx, hz, yBase + sy), corner(hx, hz, yBase + sy),
      out, uv,
    );
    this.quad(
      corner(hx, -hz, yBase), corner(hx, hz, yBase),
      corner(hx, hz, yBase + sy), corner(hx, -hz, yBase + sy),
      along, uv,
    );
    this.quad(
      corner(-hx, hz, yBase), corner(-hx, -hz, yBase),
      corner(-hx, -hz, yBase + sy), corner(-hx, hz, yBase + sy),
      along.clone().negate(), uv,
    );
    // The top, seen only from neighbouring taller buildings.
    this.quad(
      corner(-hx, -hz, yBase + sy), corner(-hx, hz, yBase + sy),
      corner(hx, hz, yBase + sy), corner(hx, -hz, yBase + sy),
      new THREE.Vector3(0, 1, 0), uv,
    );
  }
}

/** The roof surface's UVs: the roof material has no map, so they only exist. */
const ROOF_UV: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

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

  builder.tint = [1, 1, 1];
}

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

/** The local frame of a volume: the facade's along and out axes. */
interface Frame {
  /** Along the facade. */
  along: THREE.Vector3;
  /** Away from the facade. */
  out: THREE.Vector3;
  /** A corner in the volume's own coordinates. */
  corner(a: number, o: number, y: number): THREE.Vector3;
}

/** The local frame of a volume. */
function frameOf(volume: Volume): Frame {
  const cos = Math.cos(volume.yaw);
  const sin = Math.sin(volume.yaw);
  const along = new THREE.Vector3(cos, 0, sin);
  const out = new THREE.Vector3(-sin, 0, cos);
  const center = new THREE.Vector3(volume.x, 0, volume.z);
  return {
    along,
    out,
    corner: (a: number, o: number, y: number): THREE.Vector3 =>
      center.clone().addScaledVector(along, a).addScaledVector(out, o).setY(y),
  };
}

/**
 * The 双坡 gable: a closed shell over the wall top.
 *
 * The ridge runs along the facade, so the gable ends face the side streets and
 * the street itself sees a clean saw-free band. The eaves overhang the depth
 * by 6% on each side, and the shell is **closed**: the slope, the two gable
 * ends and the soffit. A walker standing under the overhang looks straight up
 * into the slope's back face, and with back-face culling that is a hole in the
 * roof -- and through the hole, sky.
 */
function pushGable(
  builder: MeshBuilder,
  volume: Volume,
  rise: number,
  height: number,
  frame: Frame,
): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  // The eave hangs past the wall on both sides.
  const eave = halfDepth * (1 + 2 * GABLE_EAVE);
  const { corner, along, out } = frame;
  const ridge = height + rise;

  // The two slopes, each draining to one eave. The normal follows the slope:
  // steep for a tall rise, flat for a wide eave.
  builder.quad(
    corner(-halfWidth, eave, height),
    corner(halfWidth, eave, height),
    corner(halfWidth, 0, ridge),
    corner(-halfWidth, 0, ridge),
    new THREE.Vector3().addScaledVector(out, rise).add(new THREE.Vector3(0, eave, 0)).normalize(),
    ROOF_UV,
  );
  builder.quad(
    corner(halfWidth, -eave, height),
    corner(-halfWidth, -eave, height),
    corner(-halfWidth, 0, ridge),
    corner(halfWidth, 0, ridge),
    new THREE.Vector3().addScaledVector(out, -rise).add(new THREE.Vector3(0, eave, 0)).normalize(),
    ROOF_UV,
  );

  // The 山墙: the gable-end walls. They reach the eave, not just the wall
  // line: the slope's edge ends at the eave, so a cap at the wall line leaves
  // a thin wedge of sky between the roof plane and the gable at each end.
  builder.tri(
    corner(halfWidth, eave, height),
    corner(halfWidth, -eave, height),
    corner(halfWidth, 0, ridge),
    along,
  );
  builder.tri(
    corner(-halfWidth, -eave, height),
    corner(-halfWidth, eave, height),
    corner(-halfWidth, 0, ridge),
    along.clone().negate(),
  );

  // The 檐底 soffit: the underside of the overhang.
  builder.quad(
    corner(-halfWidth, -eave, height),
    corner(halfWidth, -eave, height),
    corner(halfWidth, eave, height),
    corner(-halfWidth, eave, height),
    new THREE.Vector3(0, -1, 0),
    ROOF_UV,
  );
}

/**
 * The 女儿墙 ring: a flat deck behind four thin walls.
 *
 * The wall thickness stays absolute at 0.25 m: a baked ring would scale with
 * the building and end up metres thick on a 40 m slab. The deck stays visible
 * inside the ring, which is the whole point of a parapet seen from below.
 */
function pushParapet(
  builder: MeshBuilder,
  volume: Volume,
  rise: number,
  height: number,
  frame: Frame,
): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  const wall = PARAPET_WALL;
  const { corner, along, out } = frame;

  // The deck the ring encloses.
  builder.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    new THREE.Vector3(0, 1, 0),
    ROOF_UV,
  );

  // The ring: the front and back walls span the whole frontage, the two side
  // walls fit between them.
  builder.box(
    corner(0, halfDepth - wall * 0.5, 0), along, out,
    volume.width, rise, wall, height,
  );
  builder.box(
    corner(0, -(halfDepth - wall * 0.5), 0), along, out,
    volume.width, rise, wall, height,
  );
  builder.box(
    corner(halfWidth - wall * 0.5, 0, 0), along, out,
    wall, rise, volume.depth - wall * 2, height,
  );
  builder.box(
    corner(-(halfWidth - wall * 0.5), 0, 0), along, out,
    wall, rise, volume.depth - wall * 2, height,
  );
}

/**
 * The 锯齿 sawtooth: wedge teeth repeating along the frontage.
 *
 * The teeth cut the skyline into the zigzag that reads as a factory, and the
 * valley floor between them stays closed, so a walker looking up sees a roof
 * and not the sky through a gap.
 */
function pushSawtooth(
  builder: MeshBuilder,
  volume: Volume,
  profile: RoofProfile,
  rise: number,
  height: number,
  frame: Frame,
): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  const { corner, along, out } = frame;
  const { count, width } = roofTeeth(profile, volume.width);

  // The valley floor: the deck the teeth stand on.
  builder.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    new THREE.Vector3(0, 1, 0),
    ROOF_UV,
  );

  for (let i = 0; i < count; i++) {
    const low = -halfWidth + i * width;
    const high = low + width;
    const top = height + rise;

    // The slope, rising from the tooth's low edge towards the glazed face.
    builder.quad(
      corner(low, -halfDepth, height),
      corner(low, halfDepth, height),
      corner(high, halfDepth, top),
      corner(high, -halfDepth, top),
      new THREE.Vector3().addScaledVector(along, -rise).add(new THREE.Vector3(0, width, 0)).normalize(),
      ROOF_UV,
    );
    // The glazed vertical face at the tooth's high edge.
    builder.quad(
      corner(high, halfDepth, height),
      corner(high, -halfDepth, height),
      corner(high, -halfDepth, top),
      corner(high, halfDepth, top),
      along,
      ROOF_UV,
    );
    // The two end caps.
    builder.tri(
      corner(low, -halfDepth, height),
      corner(high, -halfDepth, top),
      corner(high, -halfDepth, height),
      out.clone().negate(),
    );
    builder.tri(
      corner(high, halfDepth, height),
      corner(high, halfDepth, top),
      corner(low, halfDepth, height),
      out,
    );
    // The underside, for the same reason as the gable's soffit.
    builder.quad(
      corner(low, halfDepth, height),
      corner(high, halfDepth, height),
      corner(high, -halfDepth, height),
      corner(low, -halfDepth, height),
      new THREE.Vector3(0, -1, 0),
      ROOF_UV,
    );
  }
}

/**
 * The roof of a volume: the shape its style wears.
 *
 * The roof sits on the wall top, not on the unsnapped height, and it keeps
 * the volume's tint dropped toward the dark roof base: a block's roofs vary
 * with its walls instead of one flat colour.
 *
 * The roof's own clutter -- water tanks, stair bulkheads, vents -- is not
 * built here: it belongs to the building, not to its roof, and it is planned
 * per building in `src/core/buildingProps.ts`.
 */
function pushRoof(builder: MeshBuilder, volume: Volume, dims: { bay: number; floor: number }): void {
  const profile = roofProfile(volume.style);
  const rise = roofRise(profile, volume.roofVariant);
  const height = snappedHeight(volume, dims);
  const frame = frameOf(volume);
  const tint = roofTint(volume.style);
  builder.tint = [tint[0] * volume.tint[0], tint[1] * volume.tint[1], tint[2] * volume.tint[2]];

  switch (profile.kind) {
    case 'gable':
      pushGable(builder, volume, rise, height, frame);
      break;
    case 'parapet':
      pushParapet(builder, volume, rise, height, frame);
      break;
    case 'sawtooth':
      pushSawtooth(builder, volume, profile, rise, height, frame);
      break;
  }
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
      roofVariant: facadeVariant(building.x, building.z),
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
      roofVariant: facadeVariant(building.x, building.z),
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

  // The facade and rooftop props: the awnings, condensers, drainpipes,
  // balconies and roof tanks. One merged buffer for the whole city, so the
  // clutter costs a single draw call.
  const fixtures = new THREE.Mesh(
    buildBuildingPropsGeometry(plan.buildings),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0, vertexColors: true }),
  );
  fixtures.name = 'fixtures';
  group.add(fixtures);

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
