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
import { BAYS_PER_TILE, FLOORS_PER_TILE, WEAR_VARIANTS, facadeTexture, plasterPatch, type FacadeMaps } from './facadeTexture';
import { type FacadeStyle, facadeDims, facadeVariant } from '../core/facade';
import { type PlacedBuilding } from '../core/placement';
import {
  BARGE_WIDTH,
  GABLE_EAVE,
  GABLE_END_OVERHANG,
  PARAPET_WALL,
  RIDGE_CAP,
  deckTint,
  parapetTint,
  roofProfile,
  roofRise,
  roofTeeth,
  roofTint,
  skylightTint,
  type RoofProfile,
} from '../core/roof';
import { type SeasonParams } from '../core/season';
import { buildBuildingPropsGeometry } from './buildingProps';
import { ROOF_TILE_METERS, roofSeamTexture, roofTileTexture } from './roofTexture';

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
  /** The same wear as a share, 0 for fresh and 1 for worn. */
  wear: number;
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
  tri(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    normal: THREE.Vector3,
    uv: [number, number][] = ROOF_UV,
  ): void {
    const base = this.positions.length / 3;
    for (const v of [a, b, c]) {
      this.positions.push(v.x, v.y, v.z);
      this.normals.push(normal.x, normal.y, normal.z);
      this.colors.push(this.tint[0], this.tint[1], this.tint[2]);
    }
    for (const [u, v] of uv) this.uvs.push(u, v);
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

  /**
   * Adds a box aligned to the volume's local axes: five faces, or six when
   * `bottom` is set. A box standing on the ground needs no bottom; a box
   * hanging in the air -- a ridge cap -- is only a closed shell with one.
   */
  box(
    center: THREE.Vector3,
    along: THREE.Vector3,
    out: THREE.Vector3,
    sx: number,
    sy: number,
    sz: number,
    yBase = 0,
    bottom = false,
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
    if (bottom) {
      this.quad(
        corner(-hx, hz, yBase), corner(-hx, -hz, yBase),
        corner(hx, -hz, yBase), corner(hx, hz, yBase),
        new THREE.Vector3(0, -1, 0), uv,
      );
    }
  }
}

/** The roof surface's UVs: the plain surfaces have no pattern, so they only exist. */
const ROOF_UV: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

/**
 * The material a roof face is made of.
 *
 * The roofs are one merged geometry with one group per surface, so the whole
 * city's roofs still cost one mesh: the groups only decide which material a
 * face is drawn with.
 */
export type RoofSurface = 'tile' | 'metal' | 'glass' | 'deck' | 'gable' | 'parapet';

/** Every roof surface, in the order the roof mesh's material groups follow. */
const ROOF_SURFACES: readonly RoofSurface[] = ['tile', 'metal', 'glass', 'deck', 'gable', 'parapet'];

/** The roof builders of a city, one per surface, created on first use. */
class RoofBuilders {
  private readonly builders = new Map<RoofSurface, MeshBuilder>();


  /** The builder of one surface. */
  get(surface: RoofSurface): MeshBuilder {
    let builder = this.builders.get(surface);
    if (!builder) {
      builder = new MeshBuilder();
      this.builders.set(surface, builder);
    }
    return builder;
  }

  /**
   * Merges the surfaces into one geometry, one group per surface, and names
   * the surfaces in the order of their groups.
   */
  build(): { geometry: THREE.BufferGeometry; surfaces: RoofSurface[] } {
    const surfaces = ROOF_SURFACES.filter((surface) => this.builders.has(surface));
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const geometry = new THREE.BufferGeometry();
    for (const surface of surfaces) {
      const part = this.builders.get(surface)!.build();
      const start = indices.length;
      const offset = positions.length / 3;
      for (const name of ['position', 'normal', 'uv', 'color'] as const) {
        const target = { position: positions, normal: normals, uv: uvs, color: colors }[name];
        const source = part.getAttribute(name).array as ArrayLike<number>;
        for (let i = 0; i < source.length; i++) target.push(source[i]);
      }
      const index = part.index!.array as ArrayLike<number>;
      for (let i = 0; i < index.length; i++) indices.push(index[i] + offset);
      geometry.addGroup(start, index.length, surfaces.indexOf(surface));
      part.dispose();
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return { geometry, surfaces };
  }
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
 *
 * # The 山墙 is wall, not roof
 *
 * The triangle above the flank wall is the gable *wall*: the same plaster as
 * the facade, carried up to the roof. It used to be clad in the roof tint,
 * which drew a bright triangle over every dark flank -- the roof showing its
 * side through the wall. It now carries the facade texture and the wall's
 * tint, and only a bargeboard band (`pushGableTrim`, in the facade buffer)
 * frames it in the roof's colour.
 */
function pushGable(
  roofs: RoofBuilders,
  volume: Volume,
  rise: number,
  height: number,
  frame: Frame,
  dims: { bay: number; floor: number },
): void {
  const halfDepth = volume.depth * 0.5;
  // The eave hangs past the wall on both sides, and the slopes run a little
  // past the gable wall so the bargeboard has something to sit on.
  const eave = halfDepth * (1 + 2 * GABLE_EAVE);
  const end = volume.width * 0.5 + GABLE_END_OVERHANG;
  const { corner, along, out } = frame;
  const ridge = height + rise;
  // The length of one slope, from the eave up to the ridge.
  const slope = Math.hypot(eave, rise);
  // The tile rows are laid out in metres: u along the ridge, v up the slope.
  const uv = (a: number, s: number): [number, number] => [(a + end) / ROOF_TILE_METERS, s / ROOF_TILE_METERS];
  const eaveUv = (a: number): [number, number] => uv(a, 0);
  const ridgeUv = (a: number): [number, number] => uv(a, slope);

  const tile = roofs.get('tile');
  tile.tint = builderTint(volume, roofTint(volume.style), 1);
  // The two slopes, each draining to one eave. The normal follows the slope:
  // steep for a tall rise, flat for a wide eave.
  tile.quad(
    corner(-end, eave, height),
    corner(end, eave, height),
    corner(end, 0, ridge),
    corner(-end, 0, ridge),
    new THREE.Vector3().addScaledVector(out, rise).add(new THREE.Vector3(0, eave, 0)).normalize(),
    [eaveUv(-end), eaveUv(end), ridgeUv(end), ridgeUv(-end)],
  );
  tile.quad(
    corner(end, -eave, height),
    corner(-end, -eave, height),
    corner(-end, 0, ridge),
    corner(end, 0, ridge),
    new THREE.Vector3().addScaledVector(out, -rise).add(new THREE.Vector3(0, eave, 0)).normalize(),
    [eaveUv(end), eaveUv(-end), ridgeUv(-end), ridgeUv(end)],
  );

  // The ridge cap: the row of tiles folded over the ridge, a little darker
  // than the slopes it covers. It hangs over the ridge, so it is a closed
  // box: an open one would break the shell the closure test holds.
  const cap = roofs.get('metal');
  cap.tint = builderTint(volume, roofTint(volume.style), 0.75);
  cap.box(
    corner(0, 0, 0), along, out,
    end * 2, 0.12, RIDGE_CAP, ridge - 0.06, true,
  );

  // The 山墙: the gable-end walls, in the facade's own texture and tint.
  // They reach the eave, not just the wall line: the slope's edge ends at the
  // eave, so a cap at the wall line leaves a thin wedge of sky between the
  // roof plane and the gable at each end.
  //
  // The UVs carry on from the flank wall's: the same bay grid across the
  // depth, and the height counted down from the wall top -- so the band above
  // the top row of windows continues straight into the triangle.
  const gable = roofs.get('gable');
  gable.tint = builderTint(volume, [1, 1, 1], 1 - 0.12 * volume.wear);
  const bayU = volume.depth / (dims.bay * BAYS_PER_TILE);
  const gableUv = (side: number) => (o: number, y: number): [number, number] => {
    const u = side > 0 ? (o + halfDepth) / (dims.bay * BAYS_PER_TILE) : bayU - (o + halfDepth) / (dims.bay * BAYS_PER_TILE);
    return [u, (height - y) / (dims.floor * FLOORS_PER_TILE)];
  };
  const right = gableUv(1);
  gable.tri(
    corner(end, eave, height),
    corner(end, -eave, height),
    corner(end, 0, ridge),
    along,
    [right(eave, height), right(-eave, height), right(0, ridge)],
  );
  const left = gableUv(-1);
  gable.tri(
    corner(-end, -eave, height),
    corner(-end, eave, height),
    corner(-end, 0, ridge),
    along.clone().negate(),
    [left(-eave, height), left(eave, height), left(0, ridge)],
  );

  // The 檐底 soffit: the underside of the overhang.
  const deck = roofs.get('deck');
  deck.tint = builderTint(volume, deckTint(volume.style), 1);
  deck.quad(
    corner(-end, -eave, height),
    corner(end, -eave, height),
    corner(end, eave, height),
    corner(-end, eave, height),
    new THREE.Vector3(0, -1, 0),
    ROOF_UV,
  );
}

/**
 * The bargeboard: the band of roof that frames a gable end.
 *
 * The slopes are thin sheets seen edge-on from the side street, so without
 * a band along the two sloping edges the wall-coloured triangle would meet
 * the sky with no roof over it at all. The band is a flat strip in the plane
 * of the gable end, a hair in front of it, in the roof's tint.
 *
 * It goes into the **facade** buffer, not the roof's: the roof shell is kept
 * closed (every edge has a partner), and a strip lying on a face is open at
 * every edge by nature.
 *
 * The facade buffer shares the wall's emissive map, and emissive light
 * ignores the vertex tint, so the band's UVs must stay off every lit pane.
 * They sample one patch of bare plaster (`plasterPatch` of the style) whose
 * emissive texels are always black; UVs spread across the whole tile once
 * dotted the rake edges with warm specks.
 */
function pushGableTrim(
  builder: MeshBuilder,
  volume: Volume,
  rise: number,
  height: number,
  frame: Frame,
  patch: { u: number; v: number; size: number },
): void {
  const halfDepth = volume.depth * 0.5;
  const eave = halfDepth * (1 + 2 * GABLE_EAVE);
  const end = volume.width * 0.5 + GABLE_END_OVERHANG + 0.01;
  const { corner, along } = frame;
  const ridge = height + rise;
  builder.tint = builderTint(volume, roofTint(volume.style), 0.85);

  // Each band runs along one slope edge and hangs a fixed depth below it.
  for (const side of [1, -1]) {
    const normal = along.clone().multiplyScalar(side);
    for (const flank of [1, -1]) {
      builder.quad(
        corner(side * end, flank * eave, height),
        corner(side * end, 0, ridge),
        corner(side * end, 0, ridge - BARGE_WIDTH),
        corner(side * end, flank * eave, height - BARGE_WIDTH),
        normal,
        [
          [patch.u, patch.v],
          [patch.u + patch.size, patch.v],
          [patch.u + patch.size, patch.v + patch.size],
          [patch.u, patch.v + patch.size],
        ],
      );
    }
  }
}

/**
 * The tint of one roof surface on one building: the surface's own colour,
 * the building's draw and a shade, channel by channel.
 */
function builderTint(
  volume: Volume,
  base: readonly [number, number, number],
  shade: number,
): [number, number, number] {
  return [base[0] * volume.tint[0] * shade, base[1] * volume.tint[1] * shade, base[2] * volume.tint[2] * shade];
}

/**
 * The 女儿墙 ring: a flat deck behind four thin walls.
 *
 * The wall thickness stays absolute at 0.25 m: a baked ring would scale with
 * the building and end up metres thick on a 40 m slab. The deck stays visible
 * inside the ring, which is the whole point of a parapet seen from below.
 *
 * The ring is the facade wall carried up past the roofline, so it wears the
 * wall's colour: in the roof's tint it drew a dark band across the top of
 * every building.
 */
function pushParapet(
  roofs: RoofBuilders,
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
  const deck = roofs.get('deck');
  deck.tint = builderTint(volume, deckTint(volume.style), 1);
  deck.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    new THREE.Vector3(0, 1, 0),
    ROOF_UV,
  );

  // The ring: the front and back walls span the whole frontage, the two side
  // walls fit between them.
  const ring = roofs.get('parapet');
  ring.tint = builderTint(volume, parapetTint(volume.style), 1);
  ring.box(
    corner(0, halfDepth - wall * 0.5, 0), along, out,
    volume.width, rise, wall, height,
  );
  ring.box(
    corner(0, -(halfDepth - wall * 0.5), 0), along, out,
    volume.width, rise, wall, height,
  );
  ring.box(
    corner(halfWidth - wall * 0.5, 0, 0), along, out,
    wall, rise, volume.depth - wall * 2, height,
  );
  ring.box(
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
  roofs: RoofBuilders,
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
  const slope = Math.hypot(width, rise);

  // The valley floor: the deck the teeth stand on.
  const deck = roofs.get('deck');
  deck.tint = builderTint(volume, deckTint(volume.style), 1);
  deck.quad(
    corner(-halfWidth, halfDepth, height),
    corner(halfWidth, halfDepth, height),
    corner(halfWidth, -halfDepth, height),
    corner(-halfWidth, -halfDepth, height),
    new THREE.Vector3(0, 1, 0),
    ROOF_UV,
  );

  const metal = roofs.get('metal');
  metal.tint = builderTint(volume, roofTint(volume.style), 1);
  const glass = roofs.get('glass');
  glass.tint = builderTint(volume, skylightTint(), 1);

  for (let i = 0; i < count; i++) {
    const low = -halfWidth + i * width;
    const high = low + width;
    const top = height + rise;
    // The seams run down the slope: u across the depth, v up the slope.
    const uv = (a: number, o: number): [number, number] =>
      [(o + halfDepth) / ROOF_TILE_METERS, ((a - low) / width) * slope / ROOF_TILE_METERS];

    // The slope, rising from the tooth's low edge towards the glazed face.
    metal.quad(
      corner(low, -halfDepth, height),
      corner(low, halfDepth, height),
      corner(high, halfDepth, top),
      corner(high, -halfDepth, top),
      new THREE.Vector3().addScaledVector(along, -rise).add(new THREE.Vector3(0, width, 0)).normalize(),
      [uv(low, -halfDepth), uv(low, halfDepth), uv(high, halfDepth), uv(high, -halfDepth)],
    );
    // The glazed vertical face at the tooth's high edge: the shed's
    // northlight, a dark glass rather than a sheet of the roof.
    glass.quad(
      corner(high, halfDepth, height),
      corner(high, -halfDepth, height),
      corner(high, -halfDepth, top),
      corner(high, halfDepth, top),
      along,
      ROOF_UV,
    );
    // The two end caps.
    metal.tri(
      corner(low, -halfDepth, height),
      corner(high, -halfDepth, top),
      corner(high, -halfDepth, height),
      out.clone().negate(),
    );
    metal.tri(
      corner(high, halfDepth, height),
      corner(high, halfDepth, top),
      corner(low, halfDepth, height),
      out,
    );
    // The underside, for the same reason as the gable's soffit.
    deck.quad(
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
 * the volume's tint: a block's roofs vary with its walls instead of one flat
 * colour.
 *
 * The roof's own clutter -- water tanks, stair bulkheads, vents -- is not
 * built here: it belongs to the building, not to its roof, and it is planned
 * per building in `src/core/buildingProps.ts`.
 */
function pushRoof(roofs: RoofBuilders, volume: Volume, dims: { bay: number; floor: number }): void {
  const profile = roofProfile(volume.style);
  const rise = roofRise(profile, volume.roofVariant);
  const height = snappedHeight(volume, dims);
  const frame = frameOf(volume);

  switch (profile.kind) {
    case 'gable':
      pushGable(roofs, volume, rise, height, frame, dims);
      break;
    case 'parapet':
      pushParapet(roofs, volume, rise, height, frame);
      break;
    case 'sawtooth':
      pushSawtooth(roofs, volume, profile, rise, height, frame);
      break;
  }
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
  /** Every roof, merged into one geometry with one group per surface. */
  roofs: THREE.BufferGeometry;
  /** The surface of each of `roofs`' groups, in the order of the groups. */
  roofSurfaces: RoofSurface[];
}

/**
 * The city's geometry, one merged buffer per style and wear variant plus
 * the roofs.
 *
 * The geometry is built apart from the materials because the facade textures
 * need a canvas: the winding of every wall can be checked without one.
 */
export function buildCityGeometry(plan: CityPlan): CityGeometry {
  const volumes: Volume[] = [];
  for (const building of plan.buildings) {
    volumes.push(makeVolume(styleOf(building.kind), building.x, building.z, building));
  }
  for (const building of plan.band.buildings as BandBuilding[]) {
    volumes.push(makeVolume(building.style, building.x, building.z, building));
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
        // The bargeboard frames the gable end in the roof's colour; it is a
        // strip lying on the wall, so it belongs with the walls.
        if (roofProfile(style).kind === 'gable') {
          const profile = roofProfile(style);
          pushGableTrim(
            builder,
            volume,
            roofRise(profile, volume.roofVariant),
            snappedHeight(volume, dims),
            frameOf(volume),
            plasterPatch(style),
          );
        }
        builder.tint = [1, 1, 1];
        count++;
      }
      if (count === 0) continue;
      facades.push({ style, variant, geometry: builder.build() });
    }
  }

  // The roofs, one merged geometry with a group per surface.
  const roofs = new RoofBuilders();
  for (const volume of volumes) pushRoof(roofs, volume, facadeDims(volume.style));
  const merged = roofs.build();
  return { facades, roofs: merged.geometry, roofSurfaces: merged.surfaces };
}

/**
 * One building as the city builds it: its box, its wear variant and the two
 * position-keyed draws (the facade variant and the tint) that go with where
 * it stands.
 */
function makeVolume(
  style: FacadeStyle,
  x: number,
  z: number,
  box: { width: number; depth: number; height: number; yaw: number },
): Volume {
  const variant = buildingVariant(x, z);
  return {
    style,
    x,
    z,
    width: box.width,
    depth: box.depth,
    height: box.height,
    yaw: box.yaw,
    variant,
    wear: WEAR_VARIANTS > 1 ? variant / (WEAR_VARIANTS - 1) : 0,
    roofVariant: facadeVariant(x, z),
    tint: buildingTint(x, z),
  };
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

  const { facades, roofs: roofGeometry, roofSurfaces } = buildCityGeometry(plan);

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

  // The roofs: one mesh, one material per surface. Each surface keeps its
  // own texture and roughness -- a tiled slope, a seamed metal sheet, the
  // glazing of a sawtooth's northlight, a concrete deck, and the two that are
  // really wall (the gable end and the parapet ring).
  const gableMap = facadeMap('old_city', 0).map;
  const plain = (map?: THREE.Texture, roughness = 0.95): THREE.MeshStandardMaterial => {
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness,
      metalness: 0.0,
      vertexColors: true,
    });
    if (map) material.map = map;
    return material;
  };
  const roofMaterials: Record<RoofSurface, THREE.MeshStandardMaterial> = {
    tile: plain(roofTileTexture()),
    metal: plain(roofSeamTexture(), 0.8),
    glass: plain(undefined, 0.5),
    deck: plain(),
    gable: plain(gableMap),
    parapet: plain(),
  };
  const roofs = new THREE.Mesh(roofGeometry, roofSurfaces.map((surface) => roofMaterials[surface]));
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
  // Its own draw, not the facade variant's: the facade variant only has two
  // values, and taking it modulo three left the third texture -- the most
  // worn one -- baked for every style and never shown on a building.
  return Math.floor(hash(x + 0.37, z - 0.19) * WEAR_VARIANTS) % WEAR_VARIANTS;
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
