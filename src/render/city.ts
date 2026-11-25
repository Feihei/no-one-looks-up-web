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
import { BAYS_PER_TILE, FLOORS_PER_TILE, facadeTexture, type FacadeMaps } from './facadeTexture';
import { type FacadeStyle, facadeDims } from '../core/facade';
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
}

/** A geometry under construction. */
class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly indices: number[] = [];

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
    }
    for (const [u, v] of uv) this.uvs.push(u, v);
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** The roof surface of a volume: a flat cap with a slight lip. */
const ROOF_COLOR = 0x2a2724;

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

  // The height snaps to whole floors: the facade counts floors down from the
  // roofline, so a half floor would cut the top row of windows.
  const floors = Math.max(1, Math.round(volume.height / dims.floor));
  const height = floors * dims.floor;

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
}

/** The roof caps of every volume, merged into one flat geometry. */
function pushRoof(builder: MeshBuilder, volume: Volume): void {
  const halfWidth = volume.width * 0.5;
  const halfDepth = volume.depth * 0.5;
  const cos = Math.cos(volume.yaw);
  const sin = Math.sin(volume.yaw);
  const along = new THREE.Vector3(cos, 0, sin);
  const out = new THREE.Vector3(-sin, 0, cos);
  const center = new THREE.Vector3(volume.x, 0, volume.z);
  const corner = (a: number, o: number, y: number): THREE.Vector3 =>
    center.clone().addScaledVector(along, a).addScaledVector(out, o).setY(y);

  builder.quad(
    corner(-halfWidth, halfDepth, volume.height),
    corner(halfWidth, halfDepth, volume.height),
    corner(halfWidth, -halfDepth, volume.height),
    corner(-halfWidth, -halfDepth, volume.height),
    new THREE.Vector3(0, 1, 0),
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  );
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
    });
  }

  const styles: FacadeStyle[] = ['old_city', 'apartment', 'factory', 'urban_village'];
  for (const style of styles) {
    const builder = new MeshBuilder();
    const dims = facadeDims(style);
    let count = 0;
    for (const volume of volumes) {
      if (volume.style !== style) continue;
      pushVolume(builder, volume, dims);
      count++;
    }
    if (count === 0) continue;
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
    });
    // The facade texture is per style; the material is shared by the mesh.
    // The lit panes glow on their own through the emissive map, independent
    // of how little sky light reaches the wall.
    const maps = facadeMap(style);
    material.map = maps.map;
    material.emissiveMap = maps.emissiveMap;
    material.emissive = new THREE.Color(1, 1, 1);
    material.emissiveIntensity = 1.6;
    const mesh = new THREE.Mesh(builder.build(), material);
    mesh.name = `facades_${style}`;
    group.add(mesh);
  }

  // The roofs, one flat dark surface over every volume.
  const roofBuilder = new MeshBuilder();
  for (const volume of volumes) pushRoof(roofBuilder, volume);
  const roofs = new THREE.Mesh(
    roofBuilder.build(),
    new THREE.MeshStandardMaterial({ color: ROOF_COLOR, roughness: 0.95, metalness: 0.0 }),
  );
  roofs.name = 'roofs';
  group.add(roofs);

  scene.add(group);
  return group;
}

/** The facade texture cache: one texture pair per style. */
const TEXTURES = new Map<FacadeStyle, FacadeMaps>();

function facadeMap(style: FacadeStyle): FacadeMaps {
  const cached = TEXTURES.get(style);
  if (cached) return cached;
  const texture = facadeTexture(style);
  TEXTURES.set(style, texture);
  return texture;
}
