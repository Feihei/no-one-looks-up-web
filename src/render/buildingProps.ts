/**
 * The facade and rooftop props: the meshes and their merge into the city.
 *
 * Port of the Rust `src/world/props.rs` mesh bakers (awning, balcony, external
 * stair) plus the shared unit box and cylinder every other prop uses. The
 * whole city's clutter ends up in one buffer, so a street of shophouses with
 * their awnings, condensers and drainpipes costs one draw call.
 *
 * The colours come from the Rust prop materials: a muted fixture grey, the
 * rust that worn buildings earn, a brick brown for the chimneys and two
 * canvas colours for the awnings.
 *
 * They are **linear reflectances**, and they are scaled down with the walls:
 * the Rust values are daylight albedos, and a condenser at 0.42 linear is
 * brighter than this build's wall (0.05), so once the facades went dusk-dark
 * the props would have been the brightest thing on the building -- white
 * boxes floating on a silhouette. Every fixture now sits just above its own
 * wall: enough to be recognised, not enough to break the mass.
 */

import * as THREE from 'three';

import {
  type BuildingProp,
  type PropBuilding,
  planBuildingProps,
} from '../core/buildingProps';
import { type FacadeStyle } from '../core/facade';
import { BlockType } from '../core/layoutGraph';
import { planStairStorey } from '../core/stair';
import { FixtureMesh } from './fixtureMesh';

/** The dark fixture metal. */
const FIXTURE_DARK: [number, number, number] = [0.032, 0.034, 0.038];
/** The rust a worn building earns. */
const FIXTURE_RUSTED: [number, number, number] = [0.07, 0.04, 0.022];
/** A condenser housing: the lightest note on the facade, dimmed for the dusk. */
const FIXTURE_AC: [number, number, number] = [0.078, 0.076, 0.07];
/** Weathered concrete: the cooling tower shell, a shade above the walls. */
const FIXTURE_CONCRETE: [number, number, number] = [0.07, 0.068, 0.062];
/** The brick of a chimney. */
const FIXTURE_BRICK: [number, number, number] = [0.066, 0.036, 0.026];
/** The collector of a solar water heater: dark glass with a hint of blue. */
const FIXTURE_SOLAR: [number, number, number] = [0.024, 0.028, 0.04];
/** The tank of a solar water heater: the pale cylinder at its high edge. */
const FIXTURE_TANK: [number, number, number] = [0.06, 0.058, 0.054];
/** The two awning canvases: a faded red and a faded green. */
const AWNING_CANVAS: readonly (readonly [number, number, number])[] = [
  [0.09, 0.038, 0.03],
  [0.052, 0.068, 0.048],
];

/** The 雨棚: a tilted canvas over a shopfront bay. */
const AWNING_DEPTH = 1.0;
/** How much lower the outer edge of the canvas is (m): rain runs off the street side. */
const AWNING_DROP = 0.21;
/** The canvas's own thickness (m). */
const AWNING_THICK = 0.05;
/** Half the awning's width (m). */
const AWNING_HALF = 0.9;

/** The 阳台's slab half-width (m). */
const BALCONY_HALF = 1.2;
/** The balcony's railing height (m). */
const BALCONY_RAIL = 0.95;
/** The balcony's slab thickness (m): it hangs below its own floor. */
const BALCONY_SLAB = 0.12;
/** The balcony's depth (m). */
const BALCONY_DEPTH = 1.0;

/**
 * The 外挂楼梯's treads, a shade lighter than its frame: worn plank or
 * open steel grating against the darker stringers.
 */
const STAIR_TREAD_TINT: [number, number, number] = [0.052, 0.05, 0.047];

/**
 * One storey of the 外挂楼梯.
 *
 * The members come from `src/core/stair.ts`, planned once in the prop's own
 * frame: a flight out to a landing, a flight back to the wall, the landings
 * and a continuous handrail. All this does is write each member into the
 * city's fixture buffer in the street frame -- which is the building's frame
 * mirrored, so the winding follows the mirror.
 */
function pushStair(mesh: FixtureMesh, prop: BuildingProp): void {
  const [width, top, topmost] = prop.size;
  const frame = Math.min(0.9, Math.max(0.6, width)) / 0.9;
  const members = planStairStorey({
    top,
    ground: Math.abs(prop.base) < 1e-6,
    topmost: topmost > 0.5,
  });
  const frameColor = mesh.color;
  for (const member of members) {
    // The treads are the surface the eye reads as the stair; the rest is cage.
    mesh.color = member.part === 'tread' ? STAIR_TREAD_TINT : frameColor;
    if (member.kind === 'box') {
      mesh.addBox(
        [member.min[0] * frame, member.min[1], member.min[2]],
        [member.max[0] * frame, member.max[1], member.max[2]],
      );
    } else {
      mesh.addPrism(member.section, member.x0 * frame, member.x1 * frame);
    }
  }
  mesh.color = frameColor;
}

/** The facade style of a block type, or null for the walkable ones. */
function styleOf(kind: BlockType): FacadeStyle | null {
  switch (kind) {
    case BlockType.OldCity:
      return 'old_city';
    case BlockType.Apartment:
      return 'apartment';
    case BlockType.Factory:
      return 'factory';
    case BlockType.UrbanVillage:
      return 'urban_village';
    default:
      return null;
  }
}

/**
 * The props of every building, merged into one geometry.
 *
 * Only the ordinary buildings carry props: the ring road's scenery buildings
 * are a silhouette band, and the Rust build leaves them bare too.
 */
export function buildBuildingPropsGeometry(buildings: readonly PropBuilding[]): THREE.BufferGeometry {
  const mesh = new FixtureMesh();

  for (const building of buildings) {
    const style = styleOf(building.kind);
    if (!style) continue;
    const props = planBuildingProps(building);
    if (props.length === 0) continue;

    const along = new THREE.Vector3(Math.cos(building.yaw), 0, Math.sin(building.yaw));
    const out = new THREE.Vector3(-Math.sin(building.yaw), 0, Math.cos(building.yaw));
    const street = out.clone().negate();
    const centre = new THREE.Vector3(building.x, 0, building.z);

    for (const prop of props) {
      const origin = centre
        .clone()
        .addScaledVector(along, prop.along)
        .addScaledVector(out, prop.across)
        .setY(prop.base);
      pushProp(mesh, prop, origin, along, out, street);
    }
  }

  return mesh.build();
}

/** Bakes one prop into the buffer. */
function pushProp(
  mesh: FixtureMesh,
  prop: BuildingProp,
  origin: THREE.Vector3,
  along: THREE.Vector3,
  out: THREE.Vector3,
  street: THREE.Vector3,
): void {
  switch (prop.kind) {
    case 'awning': {
      // The canvas hangs on the wall and reaches out over the street, so it
      // is baked in the street frame -- which is the building's frame
      // mirrored, and a mirrored frame has to carry the winding with it.
      mesh.setFrame(origin, along, street);
      mesh.mirrored = true;
      mesh.color = AWNING_CANVAS[prop.variant % AWNING_CANVAS.length] as [number, number, number];
      // The section in (z, y): the wall edge at z = 0 and the outer edge
      // 0.21 m lower, so rain runs off towards the street.
      mesh.addPrism(
        [
          [0, 0],
          [AWNING_DEPTH, -AWNING_DROP],
          [AWNING_DEPTH, -AWNING_DROP - AWNING_THICK],
          [0, -AWNING_THICK],
        ],
        -AWNING_HALF,
        AWNING_HALF,
      );
      break;
    }
    case 'balcony': {
      mesh.setFrame(origin, along, street);
      mesh.mirrored = true;
      mesh.color = prop.variant ? FIXTURE_RUSTED : FIXTURE_DARK;
      // The slab, hanging below its own floor level.
      mesh.addBox(
        [-BALCONY_HALF, -BALCONY_SLAB, 0],
        [BALCONY_HALF, 0, BALCONY_DEPTH],
      );
      // The railing: a front panel on the outer edge and two side panels.
      mesh.addBox(
        [-BALCONY_HALF, 0, BALCONY_DEPTH - 0.07],
        [BALCONY_HALF, BALCONY_RAIL, BALCONY_DEPTH],
      );
      mesh.addBox(
        [-BALCONY_HALF, 0, 0],
        [-BALCONY_HALF + 0.06, BALCONY_RAIL, BALCONY_DEPTH - 0.07],
      );
      mesh.addBox(
        [BALCONY_HALF - 0.06, 0, 0],
        [BALCONY_HALF, BALCONY_RAIL, BALCONY_DEPTH - 0.07],
      );
      break;
    }
    case 'external_stair': {
      mesh.setFrame(origin, along, street);
      mesh.mirrored = true;
      mesh.color = prop.variant ? FIXTURE_RUSTED : FIXTURE_DARK;
      pushStair(mesh, prop);
      break;
    }
    case 'ac_unit': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = prop.variant ? FIXTURE_RUSTED : FIXTURE_AC;
      const [sx, sy, sz] = prop.size;
      mesh.addBox([-sx * 0.5, -sy * 0.5, -sz * 0.5], [sx * 0.5, sy * 0.5, sz * 0.5]);
      break;
    }
    case 'downspout': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = prop.variant ? FIXTURE_RUSTED : FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      mesh.addCylinder(0, 0, sx * 0.5, sz * 0.5, sy);
      break;
    }
    case 'water_tank': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      mesh.addCylinder(0, 0, sx * 0.5, sz * 0.5, sy);
      break;
    }
    case 'stair_box': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      mesh.addBox([-sx * 0.5, 0, -sz * 0.5], [sx * 0.5, sy, sz * 0.5]);
      break;
    }
    case 'chimney': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_BRICK;
      const [sx, sy, sz] = prop.size;
      mesh.addCylinder(0, 0, sx * 0.5, sz * 0.5, sy);
      break;
    }
    case 'roof_vent': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      mesh.addCylinder(0, 0, sx * 0.5, sz * 0.5, sy);
      break;
    }
    case 'cooling_tower': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_CONCRETE;
      const [sx, sy, sz] = prop.size;
      const rx = sx * 0.5;
      const rz = sz * 0.5;
      // The shell: a wide base tapering to a waist, then flaring to the
      // crown -- the silhouette that reads as a cooling tower and not a tank.
      mesh.addCylinderBand(0, 0, rx, rz, rx * 0.74, rz * 0.74, 0, sy * 0.38);
      mesh.addCylinderBand(0, 0, rx * 0.74, rz * 0.74, rx * 0.7, rz * 0.7, sy * 0.38, sy * 0.72);
      mesh.addCylinderBand(0, 0, rx * 0.7, rz * 0.7, rx * 0.86, rz * 0.86, sy * 0.72, sy);
      break;
    }
    case 'roof_frame': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      const bar = 0.16;
      const halfX = sx * 0.5;
      const halfZ = sz * 0.5;
      // Four columns.
      for (const x of [-halfX, halfX - bar]) {
        for (const z of [-halfZ, halfZ - bar]) {
          mesh.addBox([x, 0, z], [x + bar, sy, z + bar]);
        }
      }
      // The top ring, and a lower rail so the frame reads as a rack rather
      // than four posts standing alone.
      for (const z of [-halfZ, halfZ - bar]) {
        mesh.addBox([-halfX, sy - bar, z], [halfX, sy, z + bar]);
        mesh.addBox([-halfX, sy * 0.55 - bar, z], [halfX, sy * 0.55, z + bar]);
      }
      for (const x of [-halfX, halfX - bar]) {
        mesh.addBox([x, sy - bar, -halfZ], [x + bar, sy, halfZ]);
        mesh.addBox([x, sy * 0.55 - bar, -halfZ], [x + bar, sy * 0.55, halfZ]);
      }
      // Two cross beams over the top, and the pipe lying on them.
      mesh.addBox([-halfX, sy - bar, -bar * 0.5], [halfX, sy, bar * 0.5]);
      mesh.addBox([-halfX, sy + 0.02, -0.18], [halfX, sy + 0.2, 0.18]);
      break;
    }
    case 'tv_antenna': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      mesh.color = prop.variant ? FIXTURE_RUSTED : FIXTURE_DARK;
      const [sx, sy, sz] = prop.size;
      // The mast, and the whip that crowns it.
      const boomY = sy * 0.78;
      mesh.addCylinder(0, 0, 0.04, 0.04, boomY);
      mesh.addCylinder(0, 0, 0.016, 0.016, sy);
      // The boom, and the fishbone rods across it: the comb that reads as a
      // TV antenna against the sky. The rods thin out along the boom like
      // the real thing -- directors ahead of the folded dipole.
      const boom = sx * 0.5;
      mesh.addBox([-boom, boomY - 0.017, -0.017], [boom, boomY + 0.017, 0.017]);
      const rods = 5;
      for (let i = 0; i < rods; i++) {
        const x = -boom + (sx * i) / (rods - 1);
        const half = sz * 0.5 * (1 - i * 0.12);
        mesh.addBox([x - 0.017, boomY - 0.017, -half], [x + 0.017, boomY + 0.017, half]);
      }
      break;
    }
    case 'solar_heater': {
      mesh.setFrame(origin, along, out);
      mesh.mirrored = false;
      const [sx, sy, sz] = prop.size;
      // The collector: a dark tilted slab, its high edge into the block. The
      // section's winding is the awning's seen from the other side, so the
      // +x cap and the top face come out outward.
      const run = sz * 0.9;
      const rise = sy * 0.55;
      const thick = 0.06;
      const yLo = 0.3;
      mesh.color = FIXTURE_SOLAR;
      mesh.addPrism(
        [
          [0, yLo + thick],
          [run, yLo + rise + thick],
          [run, yLo + rise],
          [0, yLo],
        ],
        -sx * 0.5,
        sx * 0.5,
      );
      // The legs: a short pair under the low edge, a tall pair under the
      // high one.
      mesh.color = FIXTURE_DARK;
      const leg = 0.05;
      for (const x of [-sx * 0.5 + 0.12, sx * 0.5 - 0.17]) {
        mesh.addBox([x, 0, 0.04], [x + leg, yLo, 0.04 + leg]);
        mesh.addBox([x, 0, run - 0.09], [x + leg, yLo + rise, run - 0.09 + leg]);
      }
      // The tank: a horizontal cylinder on the collector's high edge. An
      // octagon reads round in the silhouette and costs eight faces.
      mesh.color = FIXTURE_TANK;
      const radius = 0.19;
      const tz = run - radius * 0.4;
      const ty = yLo + rise + radius * 0.9;
      const octagon: [number, number][] = [];
      for (let i = 0; i < 8; i++) {
        const angle = Math.PI / 2 - (i * Math.PI) / 4;
        octagon.push([tz + Math.cos(angle) * radius, ty + Math.sin(angle) * radius]);
      }
      mesh.addPrism(octagon, -0.62, 0.62);
      break;
    }
  }
}
