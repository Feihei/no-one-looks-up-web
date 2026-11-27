/**
 * Minimap geometry (port of the Rust `src/plugins/minimap.rs`).
 *
 * The minimap is a small map of the street network: the streets the player
 * has already walked, plus the player's own position and facing. It grows
 * street by street, because only the street pieces inside an explored chunk
 * are drawn -- the discovery feedback the original asks for.
 *
 * The Rust build paints the map with `bevy_ui` nodes; the browser build has
 * no UI tree, so this module stays pure data (no DOM, no three.js) and the
 * painter lives in `src/game/minimap.ts`.
 *
 * The map covers the whole world: `MAP_SIZE` pixels for `WORLD_SIZE` metres,
 * so the player's arrow walks around a fixed square of sky in the corner.
 */

import { CHUNK_SIZE, WORLD_SIZE } from './constants';
import { type ExploredBitmap, chunkKey } from './explored';
import { EdgeKind, type LayoutGraph } from './layoutGraph';
import type { Vec2 } from './math';

/** Side of the minimap square, in design pixels. */
export const MAP_SIZE = 240;

/** Pixels per world metre (`MAP_SIZE / WORLD_SIZE`, 0.3 at the 800 m map). */
export const PIXELS_PER_METER = MAP_SIZE / WORLD_SIZE;

/**
 * Sampling step along an edge when deciding which parts are explored (half a
 * chunk: a 50 m street splits into two 25 m probes).
 */
export const SAMPLE_STEP = CHUNK_SIZE * 0.5;

/** Street line thickness, in design pixels. */
export const ROAD_THICKNESS: Record<EdgeKind, number> = {
  [EdgeKind.Street]: 1.5,
  [EdgeKind.Arterial]: 2.5,
  [EdgeKind.Lane]: 0.75,
};

/**
 * Line colour per tier. Roads stay quiet against the dusk sky: dim grey,
 * slightly translucent. The arterial cross reads above every street, the
 * lanes read below them.
 */
export const ROAD_COLOR: Record<EdgeKind, string> = {
  [EdgeKind.Street]: 'rgba(140, 140, 140, 0.60)',
  [EdgeKind.Arterial]: 'rgba(199, 199, 199, 0.85)',
  [EdgeKind.Lane]: 'rgba(128, 128, 133, 0.40)',
};

/** Player marker line thickness, in design pixels. */
export const MARKER_THICKNESS = 2.0;

/** The player marker is a plain grey-white arrow, brighter than the roads. */
export const PLAYER_COLOR = 'rgb(217, 217, 222)';

/**
 * Player arrow in local map pixels: a shaft and two barbs pointing up (-y).
 * Local up maps to the body's facing when the arrow is rotated by `-yaw`
 * (the body faces -Z at yaw 0, and the map has +Z pointing down).
 */
const PLAYER_ARROW: readonly (readonly [Vec2, Vec2])[] = [
  [
    { x: 0, y: 0 },
    { x: 0, y: -10 },
  ],
  [
    { x: 0, y: -10 },
    { x: -4, y: -6 },
  ],
  [
    { x: 0, y: -10 },
    { x: 4, y: -6 },
  ],
];

/** A drawn street piece, in world metres (`y` is the world's z). */
export interface RoadSegment {
  from: Vec2;
  to: Vec2;
  /** The road tier the piece belongs to (ADR-0008/0009). */
  tier: EdgeKind;
}

/** One stroke of the player arrow, in map pixels. */
export interface ArrowStroke {
  from: Vec2;
  to: Vec2;
}

/** World XZ metres to minimap pixels (top-left origin, +Z down like the map). */
export function worldToMap(x: number, z: number): Vec2 {
  return { x: x * PIXELS_PER_METER, y: z * PIXELS_PER_METER };
}

/**
 * Street pieces (sampled every `SAMPLE_STEP` metres) that fall inside
 * explored chunks, tagged with their road tier.
 *
 * Every probe pair whose midpoint chunk is explored becomes a drawn piece.
 * This is what lets a half-walked street show only its walked half.
 */
export function exploredSegments(
  graph: LayoutGraph,
  bitmap: ExploredBitmap,
): RoadSegment[] {
  const out: RoadSegment[] = [];
  for (const edge of graph.edges) {
    const from = graph.nodes[edge.from];
    const to = graph.nodes[edge.to];
    if (!from || !to) continue;
    const start = { x: from.pos.x, y: from.pos.y };
    const end = { x: to.pos.x, y: to.pos.y };
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (length <= Number.EPSILON) continue;
    // Walk the edge in SAMPLE_STEP probes; every probe pair whose midpoint
    // chunk is explored becomes a drawn piece. Lanes are shorter than a chunk,
    // so one probe usually covers them whole.
    let prev = start;
    let t = SAMPLE_STEP;
    while (t < length) {
      const next = lerp(start, end, t / length);
      emitIfExplored(prev, next, edge.kind, bitmap, out);
      prev = next;
      t += SAMPLE_STEP;
    }
    emitIfExplored(prev, end, edge.kind, bitmap, out);
  }
  return out;
}

/** Appends `(a, b, tier)` when the chunk containing its midpoint is explored. */
function emitIfExplored(
  a: Vec2,
  b: Vec2,
  tier: EdgeKind,
  bitmap: ExploredBitmap,
  out: RoadSegment[],
): void {
  const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
  if (bitmap.isExplored(chunkKey(mid.x, mid.y))) {
    out.push({ from: a, to: b, tier });
  }
}

/**
 * The player arrow: the three strokes of the marker, rotated by the body's
 * facing and placed on the map at the player's position.
 */
export function playerArrow(x: number, z: number, yaw: number): ArrowStroke[] {
  const center = worldToMap(x, z);
  const angle = -yaw;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  return PLAYER_ARROW.map(([from, to]) => ({
    from: {
      x: center.x + from.x * cos - from.y * sin,
      y: center.y + from.x * sin + from.y * cos,
    },
    to: {
      x: center.x + to.x * cos - to.y * sin,
      y: center.y + to.x * sin + to.y * cos,
    },
  }));
}

/** Linear interpolation between two points. */
function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
