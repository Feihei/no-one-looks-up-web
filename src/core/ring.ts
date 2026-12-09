/**
 * Cutting the ring road itself, instead of walling it off.
 *
 * The outer boundary of the walk is a single closed loop of streets: every
 * side runs dead straight for hundreds of metres, so the map reads as a
 * rectangle no matter what the blocks inside do. The fix is structural: pick
 * stretches of the ring and *remove their streets from the network*. The band
 * then steps forward over the corridor each removed stretch left behind, so the
 * walkable outline is no longer the lattice — it detours inward at one
 * junction, runs along an inner street, and comes back out at the next.
 *
 * The single rule is that a removed stretch must **start and end at a place a
 * street leaves the ring** (a junction, or an alley mouth). If a stretch were
 * cut anywhere else, the cross streets inside it would dead-end against the
 * band that fills the corridor. So the cut spans exactly the gap between two
 * consecutive exits: no exit lies strictly inside, and both ends still have
 * their inward street to turn into.
 *
 * An "exit" is any ring-line node with an edge that leaves the ring line (the
 * perpendicular street or lane). The graph's ring line is split finer than the
 * 50 m lattice by lane mouths, so a cut is expressed as an along-range and
 * applied by geometry, not by edge index.
 */

import { CELL_SIZE, OUTER_BAND_CELLS, WORLD_SIZE } from './constants';
import { type LayoutGraph, type Vec2Like } from './layoutGraph';
import { mixSeed, Rng } from './rng';
import { type BandSquare, planBandSquares } from './band';

/** Along-coordinate of the ring line on the low side of each axis (m). */
const RING_LO = OUTER_BAND_CELLS * CELL_SIZE;

/** Along-coordinate of the ring line on the high side of each axis (m). */
const RING_HI = WORLD_SIZE - OUTER_BAND_CELLS * CELL_SIZE;

/** Tolerance for "an endpoint sits on this ring line" (m). */
const EPS = 0.6;

/** Keep a normal cut clear of a pocket square (m). */
const CUT_SQUARE_MARGIN = 6.0;

/** Shortest and longest removed stretch (m); shorter reads as a nick, not a U. */
const MIN_CUT = 45;
const MAX_CUT = 260;

/** Shortest arm of the corner L, from the corner to the first exit (m). */
const MIN_ARM = 40;

/** Salt for the cut draws, independent of every other generator stream. */
const RING_CUT_SALT = 9700;

/** A stretch of the ring removed from the walk. */
export interface RingCut {
  /** Side index in the band's `SIDES` order (0..3). */
  side: number;
  /** Along-range on that side, world coordinates (m). */
  from: number;
  to: number;
}

/** Whether a point lies on `side`'s ring line. */
function onRingLine(point: Vec2Like, side: number): boolean {
  switch (side) {
    case 0:
      return Math.abs(point.y - RING_LO) < EPS;
    case 1:
      return Math.abs(point.y - RING_HI) < EPS;
    case 2:
      return Math.abs(point.x - RING_LO) < EPS;
    default:
      return Math.abs(point.x - RING_HI) < EPS;
  }
}

/** Whether a point lies on any of the four ring lines. */
function offAllRing(point: Vec2Like): boolean {
  return (
    !onRingLine(point, 0) &&
    !onRingLine(point, 1) &&
    !onRingLine(point, 2) &&
    !onRingLine(point, 3)
  );
}

/** The along-coordinate of a point on `side`'s ring line. */
function alongOf(point: Vec2Like, side: number): number {
  return side < 2 ? point.x : point.y;
}

/** A place a street leaves the ring: a junction or an alley mouth. */
interface RingExit {
  side: number;
  along: number;
  junction: boolean;
}

/** Every exit on one ring side, ordered along the side. */
function sideExits(graph: LayoutGraph, side: number): RingExit[] {
  const exits: RingExit[] = [];
  graph.nodes.forEach((node, index) => {
    if (!onRingLine(node.pos, side)) return;
    let leaves = false;
    for (const edge of graph.edges) {
      const other =
        edge.from === index ? edge.to : edge.to === index ? edge.from : -1;
      if (other < 0) continue;
      if (offAllRing(graph.nodes[other].pos)) {
        leaves = true;
        break;
      }
    }
    if (leaves) {
      exits.push({ side, along: alongOf(node.pos, side), junction: node.kind === 'Junction' });
    }
  });
  exits.sort((a, b) => a.along - b.along);
  return exits;
}

/** Whether an along-range overlaps a pocket square on its side. */
function hitsSquare(
  side: number,
  from: number,
  to: number,
  squares: readonly BandSquare[],
  margin: number,
): boolean {
  return squares.some(
    (square) =>
      square.side === side &&
      to + margin > square.from &&
      from - margin < square.to,
  );
}

/** Whether two along-ranges overlap. */
function overlaps(a: RingCut, from: number, to: number): boolean {
  return Math.min(a.to, to) > Math.max(a.from, from);
}

/** The four ring corners, each as the two sides whose interior the corner faces. */
const CORNERS: { a: { side: number; corner: number; dir: number }; b: { side: number; corner: number; dir: number } }[] = [
  { a: { side: 0, corner: RING_LO, dir: 1 }, b: { side: 2, corner: RING_LO, dir: 1 } }, // (50, 50)
  { a: { side: 0, corner: RING_HI, dir: -1 }, b: { side: 3, corner: RING_LO, dir: 1 } }, // (750, 50)
  { a: { side: 1, corner: RING_LO, dir: 1 }, b: { side: 2, corner: RING_HI, dir: -1 } }, // (50, 750)
  { a: { side: 1, corner: RING_HI, dir: -1 }, b: { side: 3, corner: RING_HI, dir: -1 } }, // (750, 750)
];

/** The nearest exit strictly toward the interior from a corner on one side. */
function nearestExit(exits: readonly RingExit[], corner: number, dir: number): RingExit | null {
  let best: RingExit | null = null;
  for (const exit of exits) {
    if (dir > 0 ? exit.along <= corner + EPS : exit.along >= corner - EPS) continue;
    const d = Math.abs(exit.along - corner);
    if (!best || d < Math.abs(best.along - corner)) best = exit;
  }
  return best;
}

/**
 * Plans the ring cuts for a world.
 *
 * One interior stretch per side becomes a U-shaped detour, and one corner loses
 * the arms up to the first exit on each side to become an L-shaped turn. Every
 * cut lies strictly between two exits, so each removed ring stretch is bridged
 * by the inner streets and never dead-ends.
 */
export function planRingCuts(graph: LayoutGraph, seed: number): RingCut[] {
  const rng = new Rng(mixSeed(seed ^ 0x52494e47, RING_CUT_SALT));
  const squares = planBandSquares(seed);
  const exits = [0, 1, 2, 3].map((side) => sideExits(graph, side));
  const cuts: RingCut[] = [];

  const push = (side: number, from: number, to: number): void => {
    cuts.push({ side, from: Math.min(from, to), to: Math.max(from, to) });
  };
  const clearOfCuts = (side: number, from: number, to: number): boolean =>
    !cuts.some((cut) => cut.side === side && overlaps(cut, from, to));

  // The corner L: the nearest exit on each of the two sides, joined through
  // the corner. Try corners in a seed-derived order until one has both arms.
  const firstCorner = rng.below(CORNERS.length);
  for (let attempt = 0; attempt < CORNERS.length; attempt++) {
    const corner = CORNERS[(firstCorner + attempt) % CORNERS.length];
    const ea = nearestExit(exits[corner.a.side], corner.a.corner, corner.a.dir);
    const eb = nearestExit(exits[corner.b.side], corner.b.corner, corner.b.dir);
    if (!ea || !eb) continue;
    const armA = Math.abs(ea.along - corner.a.corner);
    const armB = Math.abs(eb.along - corner.b.corner);
    if (armA < MIN_ARM || armB < MIN_ARM) continue;
    if (hitsSquare(corner.a.side, Math.min(ea.along, corner.a.corner), Math.max(ea.along, corner.a.corner), squares, 0)) {
      continue;
    }
    if (hitsSquare(corner.b.side, Math.min(eb.along, corner.b.corner), Math.max(eb.along, corner.b.corner), squares, 0)) {
      continue;
    }
    push(corner.a.side, corner.a.corner, ea.along);
    push(corner.b.side, corner.b.corner, eb.along);
    break;
  }

  // One interior U per side: a gap between two consecutive exits, with no exit
  // inside (so no cross street dead-ends in the middle), clear of the squares.
  for (let side = 0; side < 4; side++) {
    const list = exits[side];
    const junctionPairs: [RingExit, RingExit][] = [];
    const anyPairs: [RingExit, RingExit][] = [];
    for (let i = 0; i + 1 < list.length; i++) {
      const from = list[i];
      const to = list[i + 1];
      const width = to.along - from.along;
      if (width < MIN_CUT || width > MAX_CUT) continue;
      if (from.along <= RING_LO + EPS || to.along >= RING_HI - EPS) continue;
      if (hitsSquare(side, from.along, to.along, squares, CUT_SQUARE_MARGIN)) continue;
      if (!clearOfCuts(side, from.along, to.along)) continue;
      anyPairs.push([from, to]);
      if (from.junction && to.junction) junctionPairs.push([from, to]);
    }
    const pairs = junctionPairs.length > 0 ? junctionPairs : anyPairs;
    if (pairs.length === 0) continue;
    const [from, to] = pairs[rng.below(pairs.length)];
    push(side, from.along, to.along);
  }

  return cuts;
}

/**
 * Removes the cut ring stretches from the graph.
 *
 * A cut is matched by geometry rather than by edge index: the ring line is
 * split finer than one cell by lane mouths, so every edge that lies wholly on
 * that ring line inside the cut's range has to go. The exit nodes at each end
 * keep their inward edge, so the detour stays walkable; the nodes a cut leaves
 * behind in the middle drop to degree zero and the spawn picker skips them.
 */
export function applyRingCuts(graph: LayoutGraph, cuts: readonly RingCut[]): void {
  if (cuts.length === 0) return;
  graph.edges = graph.edges.filter((edge) => {
    const a = graph.nodes[edge.from]?.pos;
    const b = graph.nodes[edge.to]?.pos;
    if (!a || !b) return true;
    for (const cut of cuts) {
      if (!onRingLine(a, cut.side) || !onRingLine(b, cut.side)) continue;
      const lo = Math.min(alongOf(a, cut.side), alongOf(b, cut.side));
      const hi = Math.max(alongOf(a, cut.side), alongOf(b, cut.side));
      if (lo >= cut.from - EPS && hi <= cut.to + EPS) return false;
    }
    return true;
  });
}
