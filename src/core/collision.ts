/**
 * Player collision against the world (port of the Rust `src/world/collision.rs`).
 *
 * The world model is negative-form for streets: the *blocks* are solid and
 * the streets are the negative space between them. So there is no street
 * collider at all — only one solid prism per block polygon, and the player
 * walks the gaps. The outer scenery band is sealed with rectangles, one run
 * per side, stepping back where a pocket square cuts into it.
 *
 * The polygons here are the block's inset polygons, so a player who strays
 * into a block is pushed back out to the curb they came from.
 */

import { type BandSquare, bandSolidRects } from './band';
import { convexDecompose, pointInPolygon } from './geometry';
import { type LayoutGraph, type Vec2Like } from './layoutGraph';
import type { RingCut } from './ring';
import { CELL_SIZE, GRID_CELLS } from './constants';

/** Radius of the player capsule, in meters. */
export const PLAYER_RADIUS = 0.35;

/** How many push-out passes run per movement step. */
const RESOLVE_PASSES = 4;

/** One solid shape: a closed polygon in world XZ, wound counter-clockwise. */
type Solid = Vec2Like[];

/**
 * Moves a point out of one solid polygon, or returns null when it is already
 * clear of it.
 */
function pushOutPolygon(
  p: Vec2Like,
  poly: Solid,
  radius: number,
): Vec2Like | null {
  const n = poly.length;
  if (n < 3) return null;

  let bestDist = Infinity;
  let bestX = p.x;
  let bestY = p.y;
  let bestSigned = Infinity;
  let bestNx = 0;
  let bestNy = 0;
  let hasEdge = false;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;

    // Counter-clockwise polygon: the left normal points into the solid.
    const nx = -ey / len;
    const ny = ex / len;
    const t = ((p.x - a.x) * ex + (p.y - a.y) * ey) / (len * len);
    const clamped = Math.min(Math.max(t, 0), 1);
    const cx = a.x + ex * clamped;
    const cy = a.y + ey * clamped;
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d < bestDist) {
      bestDist = d;
      bestX = cx;
      bestY = cy;
    }
    if (t >= 0 && t <= 1) {
      const signed = (p.x - a.x) * nx + (p.y - a.y) * ny;
      // Inside a convex polygon the closest edge is the one with the
      // smallest distance to its supporting line.
      if (signed < bestSigned) {
        bestSigned = signed;
        bestNx = nx;
        bestNy = ny;
        hasEdge = true;
      }
    }
  }

  if (!pointInPolygon(p, poly)) {
    if (bestDist >= radius) return null;
    const dx = p.x - bestX;
    const dy = p.y - bestY;
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) return null;
    return { x: bestX + (dx / l) * radius, y: bestY + (dy / l) * radius };
  }

  // Inside the solid: leave through the closest edge.
  if (hasEdge) {
    const push = bestSigned + radius;
    return { x: p.x - bestNx * push, y: p.y - bestNy * push };
  }
  if (bestDist < 1e-6) return null;
  return { x: bestX, y: bestY };
}

/**
 * The collision solids of a world: one polygon per block, plus the ring road
 * that runs between the blocks and the outer scenery band.
 */
export class CollisionIndex {
  private readonly solids: Solid[];
  private readonly bounds: { minX: number; minZ: number; maxX: number; maxZ: number };

  constructor(
    graph: LayoutGraph,
    squares: readonly BandSquare[] = [],
    cuts: readonly RingCut[] = [],
  ) {
    this.solids = [];
    for (const block of graph.blocks) {
      // ADR-0008: a subdivided block collides per PLOT, so the lanes between
      // the plots stay walkable. Empty children = the old one-prism-per-block
      // behaviour.
      //
      // Each polygon is decomposed into convex pieces: the push-out slides
      // along one supporting edge, which is only correct for a convex
      // shape, and a plot is only weakly convex (a mid-edge lattice node
      // dents by its ±4 m wobble). Triangles are always convex and always
      // inside the polygon, so the streets keep their full inset width.
      if (block.children.length > 0) {
        for (const child of block.children) {
          for (const piece of convexDecompose(child.polygon)) this.solids.push(piece);
        }
      } else if (block.polygon.length >= 3) {
        for (const piece of convexDecompose(block.polygon)) this.solids.push(piece);
      }
    }
    // The band is solid up to the ring road's outer curb, except where a
    // pocket square steps it back: those rects are the walkable notches. A cut
    // edge seals the corridor it left behind, so the ring is broken there.
    for (const rect of bandSolidRects(squares, cuts)) {
      this.solids.push([
        { x: rect.x0, y: rect.z0 },
        { x: rect.x1, y: rect.z0 },
        { x: rect.x1, y: rect.z1 },
        { x: rect.x0, y: rect.z1 },
      ]);
    }
    const size = GRID_CELLS * CELL_SIZE;
    this.bounds = { minX: 0, minZ: 0, maxX: size, maxZ: size };
  }

  /** Whether a point at the given radius touches any solid. */
  isBlocked(p: Vec2Like, radius = PLAYER_RADIUS): boolean {
    const b = this.bounds;
    if (
      p.x < b.minX + radius ||
      p.x > b.maxX - radius ||
      p.y < b.minZ + radius ||
      p.y > b.maxZ - radius
    ) {
      return true;
    }
    for (const solid of this.solids) {
      if (pushOutPolygon(p, solid, radius) !== null) return true;
    }
    return false;
  }

  /**
   * Resolves a movement: returns the closest position outside every solid.
   *
   * Several passes run because a point can be pushed into a second block
   * (a street corner); each pass clears the shape it is currently inside.
   */
  resolve(p: Vec2Like, radius = PLAYER_RADIUS): Vec2Like {
    const b = this.bounds;
    let x = Math.min(Math.max(p.x, b.minX + radius), b.maxX - radius);
    let y = Math.min(Math.max(p.y, b.minZ + radius), b.maxZ - radius);
    for (let pass = 0; pass < RESOLVE_PASSES; pass++) {
      let moved = false;
      for (const solid of this.solids) {
        const fixed = pushOutPolygon({ x, y }, solid, radius);
        if (fixed) {
          x = fixed.x;
          y = fixed.y;
          moved = true;
        }
      }
      if (!moved) break;
    }
    return { x, y };
  }
}
