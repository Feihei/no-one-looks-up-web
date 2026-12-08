/**
 * The cross-street overhead layer: the cables that cross a street and the
 * 防护棚 (protection gantry) thrown up over it.
 *
 * Ported from the Bevy build's `src/world/overhead.rs` (R3.13). Everything
 * else in the city dresses the street from its edges inward -- facades face
 * the road, poles stand on the curb, trees fill the setback. What a real old
 * district has and that set cannot express is the stuff strung *across* the
 * gap: drop cables from one side to the other, a gantry over the road while
 * someone works on a roof. Those are the lines a walker sees against the
 * dusk sky, and the gantry is the only geometry the camera passes underneath.
 *
 * # The one hard rule: nothing below the clearance
 *
 * The Bevy build splits the overhead elements by where they touch the ground:
 * the posts stand on the curb, inside the block's collision prism, so a walker
 * can never reach them; the cables and the gantry's beams hang over the road,
 * where nothing can stop the camera -- so their clearance has to be enforced
 * by design. [`overheadLowest`] is the single source of truth for "how low
 * does this part actually hang", and the planner drops any cable that would
 * break the rule rather than hanging it in the walker's face.
 *
 * # Why this module pairs curbs, not edges
 *
 * The Bevy build hangs the layer on a graph *edge*: a merged run of street
 * with a left block and a right block. The web build's graph edges are the
 * 50 m lattice cells themselves, and its pole lines are planned per block
 * edge -- so the web port has to find the two curbs that face each other
 * first. Two blocks that share a lattice edge share it exactly (the lattice
 * nodes are perturbed once and reused), so the pair is found by the edge's
 * lattice key, not by a geometric search: a distance test would have to
 * guess, and a wrong pair hangs a cable in the middle of nowhere.
 *
 * The two curbs also run in *opposite* directions, because each block walks
 * its own perimeter. The poles are therefore matched by rank along the
 * street rather than by index, which is what keeps a drop line a drop line
 * instead of a 25 m diagonal.
 *
 * # The street is part of the plan
 *
 * Every part carries the index of the street it belongs to, and every street
 * carries its own frame: where its centreline runs, how far its two curbs
 * are from it, and where its poles and trees stand along it. The gantry's
 * rules ("keep clear of the poles", "keep clear of the tree crowns") are
 * stated along the street, so the plan has to know the street -- and the
 * test suite needs it too, to check a plan instead of trusting it.
 */

import { CELL_SIZE } from './constants';
import { BlockType, type LayoutBlock, type LayoutGraph } from './layoutGraph';
import { buildingParams, type PlacedTree } from './placement';
import { blockCurb, type BlockCurb } from './props';
import { Rng, mixSeed } from './rng';

/**
 * The salt of the cross-street layer's own stream.
 *
 * Kept away from the pole line's streams (which own every approved pole,
 * lamp and wire) and from the placement streams, so adding the overhead layer
 * cannot move a single object that is already in the world.
 */
const OVERHEAD_SALT = 13100;

/** Mount heights of the two stacked cross-street cables (m). */
export const CROSS_WIRE_HEIGHTS: readonly number[] = [6.0, 6.5];

/**
 * The share of pole pairs that carry a cross-street drop line.
 *
 * The Bevy build's value: a street is a web of cables, but not every pair of
 * poles is strung across.
 */
export const CROSS_WIRE_CHANCE = 0.4;

/**
 * The share of pole pairs carrying a drop line when either curb is a 城中村
 * lane.
 *
 * The lanes are short and their pole lines dense, so the same roll lands far
 * more cables per metre of walking -- which is what a village lane looks
 * like from underneath.
 */
export const VILLAGE_CROSS_WIRE_CHANCE = 0.85;

/**
 * The largest along-street skew a drop line may have (m).
 *
 * The two curbs can carry pole lines of different densities (a village lane
 * against an ordinary street), and then the rank match runs out of partners.
 * A cable slung 19 m along the street while crossing 4 m of road is not a
 * drop line, it is a wire across the block, so it is dropped instead.
 */
export const CROSS_WIRE_MAX_SKEW = 12.0;

/** The sag baked into the unit cross-street span (m) at [`CROSS_WIRE_NOMINAL`]. */
export const CROSS_WIRE_SAG = 0.45;

/** The span the cross-street cable's sag is calibrated at (m). */
export const CROSS_WIRE_NOMINAL = 10.0;

/**
 * The cross-street cable's radius (m).
 *
 * Heavier than the run along the street: a drop line is insulated and reads
 * as a thicker line, and at 8-12 m a 2 cm cable would disappear at dusk.
 */
export const CROSS_WIRE_RADIUS = 0.025;

/**
 * The share of streets that get a 防护棚.
 *
 * Deliberately low: a gantry is a construction site, not street furniture.
 * At 0.18 a street gets one every few blocks -- rare enough that meeting one
 * is an event, common enough that a half-hour walk finds one.
 */
export const SCAFFOLD_CHANCE = 0.18;

/** The underside of the gantry's lowest beam (m): the clearance a walker gets. */
export const SCAFFOLD_CLEAR = 3.9;

/** The gantry's beam depth (m, vertical). */
export const SCAFFOLD_BEAM = 0.2;

/** The gantry's beam width (m, horizontal). */
export const SCAFFOLD_BEAM_WIDTH = 0.14;

/** The deck plank's thickness (m). */
export const SCAFFOLD_DECK = 0.12;

/** The gantry upright's diameter (m). */
export const SCAFFOLD_POST = 0.16;

/**
 * The innermost a gantry post may stand from the curb (m).
 *
 * The curb is where the walkable street ends: a post has to stay outside it,
 * and 0.15 m still leaves the post's own radius plus air between the pipe
 * and the walk lane.
 */
export const SCAFFOLD_POST_MIN_OFFSET = 0.15;

/**
 * The furthest a post line may stand from the curb, into the block's
 * setback (m).
 *
 * This is what turns the gantry's width into a variable: each side's posts
 * stand somewhere in that block's own setback strip, and the two sides are
 * allowed to differ. It is also the ceiling on how much pavement a deck may
 * swallow -- a 防护棚 covers the road and a strip of pavement, it does not
 * roof the lane.
 */
export const SCAFFOLD_MAX_OUTSIDE_CURB = 1.0;

/** The air kept between a post and the facade behind it (m). */
export const SCAFFOLD_POST_PAD = 0.35;

/** The shortest gantry along the street (m). */
export const SCAFFOLD_MIN_LEN = 6.0;

/** The longest gantry along the street (m). */
export const SCAFFOLD_MAX_LEN = 14.0;

/** The step between candidate gantry centres along the street (m). */
export const SCAFFOLD_STEP = 1.0;

/**
 * The distance a gantry keeps from the street's ends (m), so no post lands
 * in a junction.
 *
 * A street's corridor is half its width either side of its centreline, and
 * the widest tier-0 road the generator makes is the arterial cross at 15 m,
 * half of it 7.5 m. A post 8 m past the street's end is therefore clear of
 * the crossing arterial's corridor.
 */
export const SCAFFOLD_END_MARGIN = 8.0;

/** How far the longitudinal beams run past the posts (m). */
export const SCAFFOLD_BEAM_OVERHANG = 0.3;

/** The clearance a gantry keeps from a utility pole (m). */
export const SCAFFOLD_POLE_PAD = 0.6;

/**
 * The clearance a gantry keeps from a street tree (m).
 *
 * Not a trunk clearance: a 6-8 m tree's crown starts around 2 m and spreads
 * 1.5-2.5 m, so a deck at 4.3 m would cut straight through it. The dead
 * zone has to cover the crown, not the trunk.
 */
export const SCAFFOLD_TREE_PAD = 2.2;

/**
 * The lowest world height any overhead element may reach (m).
 *
 * The camera walks at eye height 1.65 m, so 3.5 m leaves air above the eye:
 * enough that a cable or a gantry reads as *overhead* rather than as a beam
 * across the face.
 */
export const OVERHEAD_MIN_CLEARANCE = 3.5;

/**
 * One street of the overhead layer: the two curbs that face each other.
 *
 * The frame is the street's own: `dir` runs along it, `normal` points into
 * the first block, and the insets are the distances from the centreline to
 * the two curbs.
 */
export interface OverheadStreet {
  /** The street's centreline midpoint, in world XZ. */
  mid: { x: number; z: number };
  /** The unit direction along the street. */
  dir: { x: number; z: number };
  /** The unit normal pointing into the first block. */
  normal: { x: number; z: number };
  /** The distance from the centreline to each of the two curbs (m). */
  insets: [number, number];
  /** The street's length (m). */
  length: number;
  /** The poles of the two curbs, along the street from the midpoint (m). */
  poleAlongs: number[];
  /** The street trees of the two curbs, along the street from the midpoint (m). */
  treeAlongs: number[];
}

/** One cross-street cable, strung between a pole on each curb. */
export interface CrossWireSpan {
  kind: 'crossWire';
  /** The street the cable crosses (an index into the layer's streets). */
  street: number;
  /** The pole the cable hangs from on the first curb. */
  from: { x: number; z: number };
  /** The pole the cable hangs from on the opposite curb. */
  to: { x: number; z: number };
  /** The mount height at the poles (m). */
  height: number;
  /** How much the cable sags in the middle of the span (m). */
  sag: number;
}

/** A gantry upright: a pipe planted on the block side of the street. */
export interface ScaffoldPost {
  kind: 'post';
  /** The street the gantry stands on. */
  street: number;
  /** The gantry the post belongs to. */
  gantry: number;
  x: number;
  z: number;
  /** The post's offset along the street from the midpoint (m). */
  along: number;
  /** The post's signed offset from the street's centreline (m). */
  across: number;
  /** The post's height (m). */
  height: number;
  /** The post's diameter (m). */
  diameter: number;
}

/** A gantry beam: a long member over the road. */
export interface ScaffoldBeam {
  kind: 'beam';
  /** The street the gantry stands on. */
  street: number;
  /** The gantry the beam belongs to. */
  gantry: number;
  x: number;
  z: number;
  /** The beam's centre height (m). */
  y: number;
  /** The beam's yaw: its local x runs along the street. */
  yaw: number;
  /** The beam's length along the street (m). */
  length: number;
  /** The beam's depth (m). */
  depth: number;
  /** The beam's width across the street (m). */
  width: number;
  /** The cross beams are rusted; the longitudinal ones are dark metal. */
  rusted: boolean;
}

/** The gantry deck: the planks over the street. */
export interface ScaffoldDeck {
  kind: 'deck';
  /** The street the gantry stands on. */
  street: number;
  /** The gantry the deck belongs to. */
  gantry: number;
  x: number;
  z: number;
  /** The deck's centre height (m). */
  y: number;
  /** The deck's yaw: its local x runs along the street. */
  yaw: number;
  /** The deck's length along the street (m). */
  length: number;
  /** The deck's thickness (m). */
  depth: number;
  /** The deck's width across the street (m). */
  width: number;
  /** The gantry's centre along the street (m). */
  along: number;
  /** The deck's centre offset from the street's centreline (m). */
  across: number;
}

/** Any part of the overhead layer. */
export type OverheadPart = CrossWireSpan | ScaffoldPost | ScaffoldBeam | ScaffoldDeck;

/** Everything the cross-street layer consists of. */
export interface OverheadLayer {
  /** The streets the layer hangs on. */
  streets: OverheadStreet[];
  crossWires: CrossWireSpan[];
  posts: ScaffoldPost[];
  beams: ScaffoldBeam[];
  decks: ScaffoldDeck[];
}

/**
 * The lowest world height an overhead part reaches (m).
 *
 * The single source of truth for the clearance rule: the planner checks it
 * before a part is kept, and the test suite reads it back off real plans.
 * Keeping the per-kind sag and droop here -- instead of in the test -- is
 * the point: a new kind that forgets its own geometry shows up as a
 * failing assertion rather than as a camera clipping through a beam.
 *
 * A post is planted on the ground and stands inside the block's collision
 * prism, so it is never in the walker's way; it reports zero.
 */
export function overheadLowest(part: OverheadPart): number {
  switch (part.kind) {
    case 'crossWire':
      return part.height - part.sag - CROSS_WIRE_RADIUS;
    case 'post':
      return 0;
    case 'beam':
    case 'deck':
      return part.y - part.depth * 0.5;
  }
}

/** One street: the two curbs that face each other across it. */
interface StreetPair {
  /** The curb on the +normal side of the frame. */
  a: BlockCurb;
  /** The curb on the -normal side of the frame. */
  b: BlockCurb;
  /** The street's centreline midpoint. */
  mid: { x: number; z: number };
  /** The unit direction along the street. */
  dir: { x: number; z: number };
  /** The unit normal pointing into A's block. */
  normal: { x: number; z: number };
  /** The lattice key of the shared edge: the street's own identity. */
  key: number;
}

/** A pole projected into a street's frame. */
interface StreetPole {
  /** The pole's offset along the street from the midpoint (m). */
  along: number;
  /** The pole's offset across the street from the centreline (m). */
  across: number;
  x: number;
  z: number;
}

/**
 * The lattice vertex a world position stands on.
 *
 * The lattice nodes are perturbed by at most 4 m and the cells are 50 m
 * across, so rounding recovers the vertex exactly.
 */
function latticeVertex(x: number, z: number): number {
  const col = Math.round(x / CELL_SIZE);
  const row = Math.round(z / CELL_SIZE);
  return row * 64 + col;
}

/**
 * The key of a block edge's lattice edge.
 *
 * Two blocks that share a street share the two lattice vertices of that
 * street's edge, so the unordered pair of vertex ids is the street's
 * identity.
 */
function curbKey(block: LayoutBlock, index: number): number {
  const perimeter = block.perimeter;
  const a = perimeter[index];
  const b = perimeter[(index + 1) % perimeter.length];
  const v0 = latticeVertex(a.x, a.y);
  const v1 = latticeVertex(b.x, b.y);
  return v0 < v1 ? v0 * 4096 + v1 : v1 * 4096 + v0;
}

/**
 * Pairs the curbs that face each other across a street.
 *
 * Only streets whose two sides are both built frontage are paired: a plaza
 * or forest side carries no pole line to hang from, and its block polygon is
 * not solid, so a post there would stand in walkable space.
 */
function facingCurbs(graph: LayoutGraph, seed: number): StreetPair[] {
  const groups = new Map<number, BlockCurb[]>();
  for (const block of graph.blocks) {
    if (block.isOuter) continue;
    for (let i = 0; i < block.perimeter.length; i++) {
      const curb = blockCurb(seed, block, i);
      if (curb.length < 1) continue;
      const key = curbKey(block, i);
      const list = groups.get(key);
      if (list) list.push(curb);
      else groups.set(key, [curb]);
    }
  }

  const pairs: StreetPair[] = [];
  for (const [key, curbs] of groups) {
    if (curbs.length !== 2) continue;
    const [a, b] = curbs;
    if (!buildingParams(a.block.kind) || !buildingParams(b.block.kind)) continue;
    pairs.push({
      a,
      b,
      mid: a.mid,
      dir: a.dir,
      normal: a.normal,
      key,
    });
  }
  return pairs;
}

/** Projects a curb's poles into the street's frame. */
function projectPoles(curb: BlockCurb, pair: StreetPair): StreetPole[] {
  return curb.poles.map((pole) => {
    const dx = pole.x - pair.mid.x;
    const dz = pole.z - pair.mid.z;
    return {
      along: dx * pair.dir.x + dz * pair.dir.z,
      across: dx * pair.normal.x + dz * pair.normal.z,
      x: pole.x,
      z: pole.z,
    };
  });
}

/**
 * Matches the poles of two facing curbs.
 *
 * The two curbs run in opposite directions -- each block walks its own
 * perimeter -- so the pole that stands at "plus 12 m" on one side is the one
 * at "minus 12 m" on the other. The poles are therefore sorted by where they
 * stand along the street and matched by rank, which is the web build's
 * version of the Bevy build's index zip (there both sides share one frame).
 */
function matchPoles(a: StreetPole[], b: StreetPole[]): [StreetPole, StreetPole][] {
  const left = [...a].sort((p, q) => p.along - q.along);
  const right = [...b].sort((p, q) => p.along - q.along);
  const pairs: [StreetPole, StreetPole][] = [];
  const count = Math.min(left.length, right.length);
  for (let i = 0; i < count; i++) {
    pairs.push([left[i], right[i]]);
  }
  return pairs;
}

/** The overhead layer's own stream for one street. */
function overheadRng(seed: number, key: number): Rng {
  const salt = (Math.imul(key, 0x9e3779b1) + OVERHEAD_SALT * 0x2545f491) >>> 0;
  return new Rng(mixSeed(seed, salt));
}

/**
 * The trees that stand on one of the street's two curbs.
 *
 * The trees are read off the placement plan rather than replayed from the
 * tree stream: the placement stream decides *whether* a slot holds a tree,
 * and replaying it would mean duplicating the tree generator's draw order
 * for a layer that only needs to know where the crowns are.
 */
function curbTrees(
  trees: readonly PlacedTree[],
  blockId: number,
  edge: number,
  pair: StreetPair,
): number[] {
  const alongs: number[] = [];
  for (const tree of trees) {
    const frontage = tree.frontage;
    if (!frontage || frontage.blockId !== blockId || frontage.edge !== edge) continue;
    const dx = tree.x - pair.mid.x;
    const dz = tree.z - pair.mid.z;
    alongs.push(dx * pair.dir.x + dz * pair.dir.z);
  }
  return alongs;
}

/** The gantry one street raises. */
interface ScaffoldPlan {
  posts: ScaffoldPost[];
  beams: ScaffoldBeam[];
  decks: ScaffoldDeck[];
}

/**
 * Plans the 防护棚 of one street: posts on both curb lines, a beam grid over
 * the road, and a deck on top.
 *
 * A gantry may not swallow a pole (the pole would spear the deck) or a tree
 * (a 4.3 m deck cuts through a 6-8 m crown), so the centre is scanned from a
 * stream-chosen starting slot until a clear bay is found. When the street is
 * too crowded for its own length, no gantry appears -- the roll is still
 * spent, so the rest of the street's stream is unaffected.
 *
 * # The width is drawn, not derived
 *
 * The gantry's width across the street is not `2 * (curb + standoff)`: each
 * side's posts stand somewhere in that block's own setback strip, between
 * [`SCAFFOLD_POST_MIN_OFFSET`] outside the curb and as deep as
 * [`SCAFFOLD_MAX_OUTSIDE_CURB`] (and the block's setback) allows. The two
 * sides are drawn independently, which is what makes a 防护棚 over an old
 * city lane narrow and tight while the same roll over a courtyard frontage
 * throws a slightly skewed deck -- and it keeps every post outside the
 * walkable street by construction, since the offset never goes below its
 * minimum.
 */
function planScaffold(
  pair: StreetPair,
  rng: Rng,
  streetIndex: number,
  gantryIndex: number,
  poles: readonly StreetPole[],
  trees: readonly number[],
): ScaffoldPlan | null {
  const roll = rng.f32();
  if (roll >= SCAFFOLD_CHANCE) return null;

  const length = pair.a.length;
  const longest = Math.min(SCAFFOLD_MAX_LEN, length - 2 * SCAFFOLD_END_MARGIN);
  if (longest < SCAFFOLD_MIN_LEN) return null;
  const span = rng.range(SCAFFOLD_MIN_LEN, longest);
  const half = span * 0.5;

  const lo = -(length * 0.5 - half - SCAFFOLD_END_MARGIN);
  const hi = length * 0.5 - half - SCAFFOLD_END_MARGIN;
  if (hi < lo) return null;
  const steps = Math.max(1, Math.floor((hi - lo) / SCAFFOLD_STEP) + 1);
  const first = Math.min(steps - 1, rng.below(steps));

  // The width across the street, drawn after the along-street placement so
  // the existing draws keep their positions in the stream.
  const offsets = [pair.a, pair.b].map((curb) => {
    const setback = buildingParams(curb.block.kind)?.setback ?? 0;
    // Never past the curb ceiling, and never so deep into the setback that
    // the post would touch the facade behind it.
    const cap = Math.min(SCAFFOLD_MAX_OUTSIDE_CURB, setback - SCAFFOLD_POST_PAD);
    return rng.range(SCAFFOLD_POST_MIN_OFFSET, Math.max(SCAFFOLD_POST_MIN_OFFSET, cap));
  });
  // Each side's post line: its own block's curb plus its own offset.
  const halfA = pair.a.inset + offsets[0];
  const halfB = pair.b.inset + offsets[1];

  let centre: number | null = null;
  for (let k = 0; k < steps; k++) {
    const index = (first + k) % steps;
    const candidate = lo + index * SCAFFOLD_STEP;
    const poleClear = poles.every((p) => Math.abs(p.along - candidate) >= half + SCAFFOLD_POLE_PAD);
    const treeClear = trees.every((t) => Math.abs(t - candidate) >= half + SCAFFOLD_TREE_PAD);
    if (poleClear && treeClear) {
      centre = candidate;
      break;
    }
  }
  if (centre === null) return null;

  const yaw = Math.atan2(-pair.dir.z, pair.dir.x);
  const at = (lx: number, lz: number): { x: number; z: number } => ({
    x: pair.mid.x + pair.dir.x * (centre + lx) + pair.normal.x * lz,
    z: pair.mid.z + pair.dir.z * (centre + lx) + pair.normal.z * lz,
  });

  const posts: ScaffoldPost[] = [];
  const beams: ScaffoldBeam[] = [];
  const decks: ScaffoldDeck[] = [];

  for (const lx of [-half, half]) {
    for (const lz of [halfA, -halfB]) {
      const p = at(lx, lz);
      posts.push({
        kind: 'post',
        street: streetIndex,
        gantry: gantryIndex,
        x: p.x,
        z: p.z,
        along: centre + lx,
        across: lz,
        height: SCAFFOLD_CLEAR,
        diameter: SCAFFOLD_POST,
      });
    }
  }

  // The longitudinal beams, one over each post line.
  const beamLine = SCAFFOLD_CLEAR;
  const crossLine = SCAFFOLD_CLEAR + SCAFFOLD_BEAM;
  const deckLine = SCAFFOLD_CLEAR + 2 * SCAFFOLD_BEAM;
  for (const lz of [halfA, -halfB]) {
    const p = at(0, lz);
    beams.push({
      kind: 'beam',
      street: streetIndex,
      gantry: gantryIndex,
      x: p.x,
      z: p.z,
      y: beamLine + SCAFFOLD_BEAM * 0.5,
      yaw,
      length: span + 2 * SCAFFOLD_BEAM_OVERHANG,
      depth: SCAFFOLD_BEAM,
      width: SCAFFOLD_BEAM_WIDTH,
      rusted: false,
    });
  }

  // The cross beams: one at each end and one at mid-span, so the underside
  // has a rhythm instead of reading as one blank ceiling.
  const width = halfA + halfB;
  const centreAcross = (halfA - halfB) * 0.5;
  for (const lx of [-half, 0, half]) {
    const p = at(lx, centreAcross);
    beams.push({
      kind: 'beam',
      street: streetIndex,
      gantry: gantryIndex,
      x: p.x,
      z: p.z,
      y: crossLine + SCAFFOLD_BEAM * 0.5,
      yaw,
      length: SCAFFOLD_BEAM_WIDTH,
      depth: SCAFFOLD_BEAM,
      width: width + 0.3,
      rusted: true,
    });
  }

  const deck = at(0, centreAcross);
  decks.push({
    kind: 'deck',
    street: streetIndex,
    gantry: gantryIndex,
    x: deck.x,
    z: deck.z,
    y: deckLine + SCAFFOLD_DECK * 0.5,
    yaw,
    length: span + 0.5,
    depth: SCAFFOLD_DECK,
    width: width + 0.3,
    along: centre,
    across: centreAcross,
  });

  return { posts, beams, decks };
}

/**
 * Plans the cross-street layer of the whole world.
 *
 * The draw order inside one street is fixed and documented, because the
 * stream is per street: every drop line's roll first, then the gantry's
 * decision, then its span, its bay and its width. Anything added later
 * belongs at the end.
 */
export function planOverhead(
  graph: LayoutGraph,
  seed: number,
  trees: readonly PlacedTree[],
): OverheadLayer {
  const streets: OverheadStreet[] = [];
  const crossWires: CrossWireSpan[] = [];
  const posts: ScaffoldPost[] = [];
  const beams: ScaffoldBeam[] = [];
  const decks: ScaffoldDeck[] = [];
  let gantryCount = 0;

  for (const pair of facingCurbs(graph, seed)) {
    const rng = overheadRng(seed, pair.key);
    const polesA = projectPoles(pair.a, pair);
    const polesB = projectPoles(pair.b, pair);
    const pairs = matchPoles(polesA, polesB);
    const treeAlongs = [
      ...curbTrees(trees, pair.a.block.id, pair.a.index, pair),
      ...curbTrees(trees, pair.b.block.id, pair.b.index, pair),
    ];

    const streetIndex = streets.length;
    streets.push({
      mid: pair.mid,
      dir: pair.dir,
      normal: pair.normal,
      insets: [pair.a.inset, pair.b.inset],
      length: pair.a.length,
      poleAlongs: [...polesA, ...polesB].map((p) => p.along),
      treeAlongs,
    });

    const village =
      pair.a.block.kind === BlockType.UrbanVillage ||
      pair.b.block.kind === BlockType.UrbanVillage;
    const chance = village ? VILLAGE_CROSS_WIRE_CHANCE : CROSS_WIRE_CHANCE;

    for (const [from, to] of pairs) {
      const roll = rng.f32();
      if (roll >= chance) continue;
      // A drop line slung too far along the street is not a drop line.
      if (Math.abs(from.along - to.along) > CROSS_WIRE_MAX_SKEW) continue;
      const span = Math.hypot(to.x - from.x, to.z - from.z);
      if (span < 1) continue;
      // The cable sags with its length, so a long span hangs lower. The
      // clearance is a hard rule: a span that would break it is not strung.
      const sag = CROSS_WIRE_SAG * (span / CROSS_WIRE_NOMINAL);
      for (const height of CROSS_WIRE_HEIGHTS) {
        const wire: CrossWireSpan = {
          kind: 'crossWire',
          street: streetIndex,
          from: { x: from.x, z: from.z },
          to: { x: to.x, z: to.z },
          height,
          sag,
        };
        if (overheadLowest(wire) < OVERHEAD_MIN_CLEARANCE) continue;
        crossWires.push(wire);
      }
    }

    const scaffold = planScaffold(
      pair,
      rng,
      streetIndex,
      gantryCount,
      [...polesA, ...polesB],
      treeAlongs,
    );
    if (scaffold) {
      gantryCount++;
      posts.push(...scaffold.posts);
      beams.push(...scaffold.beams);
      decks.push(...scaffold.decks);
    }
  }

  return { streets, crossWires, posts, beams, decks };
}
