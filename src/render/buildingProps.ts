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
import { FixtureMesh } from './fixtureMesh';

/** The dark fixture metal. */
const FIXTURE_DARK: [number, number, number] = [0.032, 0.034, 0.038];
/** The rust a worn building earns. */
const FIXTURE_RUSTED: [number, number, number] = [0.07, 0.04, 0.022];
/** A condenser housing: the lightest note on the facade, dimmed for the dusk. */
const FIXTURE_AC: [number, number, number] = [0.078, 0.076, 0.07];
/** The brick of a chimney. */
const FIXTURE_BRICK: [number, number, number] = [0.066, 0.036, 0.026];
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

/** The external stair: steps per 3 m storey. */
const STAIR_STEPS = 14;
/** The rise per step (m): exactly 3.0 / 14, so the flight tops out at a storey. */
const STAIR_RISE = 3.0 / STAIR_STEPS;
/** The run per step (m): the tread depth the flight steals from the lane. */
const STAIR_RUN = 0.11;
/** The half width of the flight (m): a 0.9 m stair, one person wide. */
const STAIR_HALF = 0.45;
/** The handrail height above each tread (m). */
const STAIR_RAIL = 0.85;
/** The handrail thickness (m). */
const STAIR_RAIL_T = 0.05;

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
      // A solid stepped mass: each tread's box spans from the wall out to its
      // own leading edge, stacked one rise band above the last.
      for (let i = 0; i < STAIR_STEPS; i++) {
        const y0 = i * STAIR_RISE;
        const z1 = (i + 1) * STAIR_RUN;
        mesh.addBox([-STAIR_HALF, y0, 0], [STAIR_HALF, y0 + STAIR_RISE, z1]);
        // The handrails: a thin stepped band on both open sides.
        mesh.addBox(
          [-STAIR_HALF, y0, z1 - STAIR_RAIL_T],
          [-STAIR_HALF + STAIR_RAIL_T, y0 + STAIR_RISE + STAIR_RAIL, z1],
        );
        mesh.addBox(
          [STAIR_HALF - STAIR_RAIL_T, y0, z1 - STAIR_RAIL_T],
          [STAIR_HALF, y0 + STAIR_RISE + STAIR_RAIL, z1],
        );
      }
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
  }
}
