/**
 * Tier-1 block subdivision (ADR-0008): the lanes inside a block.
 *
 * The tier-0 skeleton (50 m lattice, merged blocks, negative-space streets)
 * is untouched. This pass runs AFTER the edges are associated with their
 * blocks and cuts the interior of each built block into house rows separated
 * by full-depth lanes, then each row into flush plots (`SubBlock`). Every lane
 * runs the whole depth of its block and ends on the flanking tier-0 streets:
 * each end is a `NodeKind.LaneMouth` that splits the street edge it lands on,
 * the walking-scale T junction the ADR exists to produce. Neighbouring blocks
 * pick their own axis and offsets, so lanes never continue across a street.
 *
 * Rules pinned by the ADR (and by the tests in `subdivision.test.ts`):
 * - per-type intensity: village 13 m pitch / 2.4-3.2 m lanes, old city
 *   24 m / 3.5-5.0 m; apartment (R3.20), factory, plaza and forest are
 *   never subdivided;
 * - the main axis prefers the longer side, flipped with 30% probability so
 *   the map does not read as one-directional stripes;
 * - plots inside a row sit FLUSH against each other: the wall-to-wall feel
 *   comes from `BuildingParams.spacing`/`setback`, never from plot gaps;
 * - lanes are never broken up inside a row (the rejected prototype D: a
 *   field of disconnected dead-end stubs);
 * - lane width caps at the narrower flanking street's width so a mouth
 *   never opens wider than the street it ends on.
 *
 * Determinism: the pass draws from its OWN RNG (`subdivisionRng`), never from
 * the generation stream, so every tier-0 decision (and therefore every
 * pre-ADR-0008 street, node and block polygon) stays bit-exact. Block order is
 * the generation order; within a block the draw order is fixed: axis flip,
 * pitch jitter, lane width, then per-row plot lengths.
 *
 * Graph bookkeeping: lane edges and the second halves of split streets are
 * APPENDED after the original street edges, so every pre-existing edge index
 * (and with it every per-edge RNG stream of placement/props) keeps its
 * identity. A street edge split at a mouth keeps its index for the first
 * half. Mouth nodes are appended after all tier-0 nodes.
 */

import {
  clipHalfPlane,
  inwardNormals,
  polygonArea,
  polygonCentroid,
  polygonIsConvex,
} from './geometry';
import {
  BlockType,
  EdgeKind,
  type LayoutBlock,
  type LayoutGraph,
  NodeKind,
  type SubBlock,
  type SubFrontage,
} from './layoutGraph';
import { type Vec2, add, dot, lengthSquared, mul, normalize, perpDot, sub } from './math';
import { mixSeed, Rng } from './rng';

/** Per-type subdivision intensity (ADR-0008 parameter table). */
export interface SubdivisionParams {
  /** Target lane pitch (m), centreline to centreline. */
  pitch: number;
  /** Random pitch spread: the block draws `pitch * [1 - spread, 1 + spread]`. */
  pitchSpread: number;
  /** Lane width range (m). */
  laneWidth: [number, number];
  /** Target plot length along a row (m); each plot draws 0.6-1.4x of it. */
  plotLength: number;
}

/**
 * Subdivision parameters of a block type, or `null` for types that keep their
 * interior whole (factory halls, walkable plazas and forests — and, since
 * R3.20, apartment districts: the mid-rise slabs line the block's streets
 * directly, so the blue districts read as solid estates without internal
 * roads).
 */
export function subdivisionParamsOf(kind: BlockType): SubdivisionParams | null {
  switch (kind) {
    case BlockType.UrbanVillage:
      return {
        pitch: 13.0,
        pitchSpread: 0.23,
        laneWidth: [2.4, 3.2],
        plotLength: 11.0,
      };
    case BlockType.OldCity:
      return {
        pitch: 24.0,
        pitchSpread: 0.3,
        laneWidth: [3.5, 5.0],
        plotLength: 18.0,
      };
    case BlockType.Factory:
    case BlockType.Apartment:
    case BlockType.Plaza:
    case BlockType.Forest:
      return null;
  }
}

/** Smallest plot area kept (m²). Slivers at a mitred block corner carry no
 * building and only inflate the collision count, so they are dropped. */
const MIN_PLOT_AREA = 8.0;

/** Shortest side of a kept plot along either axis (m). A clipped sliver
 * thinner than this cannot hold a building and produces false overlap
 * readings against its flush neighbour, so it is dropped. */
const MIN_PLOT_SIDE = 2.0;

/** Shortest lane kept (m). A lane shorter than this is a stub, not a road. */
const MIN_LANE_LENGTH = 6.0;

/** How close a lane mouth may come to a street node before it is dropped
 * (m): a mouth on top of a junction adds nothing and reads as a crack. */
const MOUTH_NODE_CLEARANCE = 2.0;

/**
 * Salt of the subdivision stream. The Rust build salts it with the ADR
 * number (`0xAD80_0008_5EED_C0DE`); the web build mixes its own salt into the
 * 32-bit seed, so the pass draws from a stream of its own and never from the
 * generation stream.
 */
const SUBDIVISION_SALT = 0x5eedc0de;

/**
 * The dedicated RNG of the subdivision pass. Seeded from the world seed with
 * its own salt, so the tier-0 generation stream never sees these draws and a
 * world without subdivision stays bit-exact.
 */
export function subdivisionRng(seed: number): Rng {
  return new Rng(mixSeed(seed, SUBDIVISION_SALT));
}

/** One planned lane: a centerline segment inside the parent polygon plus
 * its half width. The centerline is `origin + dir * t` for `t in lo..=hi`,
 * clipped to the parent polygon. */
interface Lane {
  origin: Vec2;
  dir: Vec2;
  lo: number;
  hi: number;
  half: number;
  /** Cross-axis offset of the centerline from the block centroid. */
  offset: number;
}

function lanePoint(lane: Lane, t: number): Vec2 {
  return add(lane.origin, mul(lane.dir, t));
}

/**
 * Runs the subdivision pass over every eligible block of `graph`.
 *
 * Appends lane edges (and their mouth nodes) and fills `block.children`.
 * Tier-0 nodes and street lines are never moved; a street edge hosting a
 * mouth is split collinearly, preserving its line and width exactly.
 */
export function subdivideBlocks(graph: LayoutGraph, seed: number): void {
  const rng = subdivisionRng(seed);
  for (let index = 0; index < graph.blocks.length; index++) {
    const params = subdivisionParamsOf(graph.blocks[index].kind);
    if (!params) continue;
    const block = graph.blocks[index];
    if (block.isOuter || block.polygon.length < 3) continue;
    subdivideOne(graph, index, block, params, rng);
  }
}

/** Subdivides one block: plans the lanes, cuts the plots, wires the graph. */
function subdivideOne(
  graph: LayoutGraph,
  blockIndex: number,
  block: LayoutBlock,
  params: SubdivisionParams,
  rng: Rng,
): void {
  const polygon = block.polygon as Vec2[];
  const origin = polygonCentroid(polygon);

  // Main axis: the longer bounding-box side, flipped with 30% probability
  // (ADR-0008: the flip is what keeps the map from reading as stripes).
  // Rows run ALONG the main axis; lanes cross it.
  const [min, max] = boundsOf(polygon);
  const size = sub(max, min);
  let axis: Vec2 = size.x >= size.y ? { x: 1, y: 0 } : { x: 0, y: 1 };
  if (rng.bool(0.3)) axis = { x: -axis.y, y: axis.x };
  const cross: Vec2 = { x: -axis.y, y: axis.x };

  // Lane count from the cross-axis extent. The jitter draw happens even when
  // the count floors to zero, so the stream stays aligned per block.
  const crossExtent = extentAlong(polygon, origin, cross);
  const jitter = rng.range(1 - params.pitchSpread, 1 + params.pitchSpread);
  const pitch = params.pitch * jitter;
  const laneCount = Math.max(0, Math.floor(crossExtent / pitch));
  const laneWidth = rng.range(params.laneWidth[0], params.laneWidth[1]);
  if (laneCount === 0) return;

  // Lane offsets across the block: evenly spread with the shared jittered
  // pitch, centred so the two outer rows keep equal depth.
  const span = (laneCount - 1) * pitch;
  const offsets: number[] = [];
  for (let i = 0; i < laneCount; i++) offsets.push(-span * 0.5 + i * pitch);

  // Cap the lane width at the narrower flanking street so a mouth never
  // opens wider than the street it ends on (ADR-0008 risk table).
  const flankWidth = flankingStreetWidth(graph, block);
  const half = Math.min(laneWidth * 0.5, flankWidth * 0.5);

  // Clip each lane centerline to the parent polygon.
  const lanes: Lane[] = [];
  for (const offset of offsets) {
    const lineOrigin = add(origin, mul(cross, offset));
    const [lo, hi] = chordAlong(polygon, lineOrigin, axis);
    if (hi - lo < MIN_LANE_LENGTH) continue;
    lanes.push({ origin: lineOrigin, dir: axis, lo, hi, half, offset });
  }
  if (lanes.length === 0) return;

  // Wire the lanes into the graph FIRST: a lane that cannot reach a street on
  // both ends is dropped whole, and only surviving lanes cut plots (no sealed
  // strips behind a lane that never opened).
  const opened: Lane[] = [];
  for (const lane of lanes) {
    if (laneEdge(graph, block.id, lane)) opened.push(lane);
  }
  // Rows are cut at EVERY planned lane, whether or not that lane could be
  // wired into the street graph. A lane whose mouths both landed on existing
  // nodes contributes no edge (it would be a crossroads, not a T), but the
  // strip between plots still has to exist — otherwise the block collapsed
  // into a couple of huge slabs whenever one lane failed.
  if (opened.length === 0) {
    // No lane could reach a street on both ends (both crossings landed on
    // existing nodes, or the block edge has no tier-0 street behind it).
    // The block still gets a PLOT GRID, just without lane edges: the
    // street-facing rows are placed per plot, which keeps the block from
    // reading as a hollow shell. No lane edge means no T, so the ADR's
    // T-junction guarantee is unaffected — this block simply contributes
    // no lanes.
    const fallback = plotGridWithoutLanes(block, params, origin, axis, cross, rng);
    if (fallback.length > 0) graph.blocks[blockIndex].children = fallback;
    return;
  }

  // House rows: the strips between consecutive lane EDGES plus the two outer
  // strips. Interior rows are cut into flush plots. The OUTER rows (facing
  // the tier-0 streets) are kept as ONE plot each: their street face must
  // stay a single frontage for the tier-0 pass (a plot-wide slice of it would
  // fall under the minimum facade and blank the street), while their lane
  // face still gets a tier-1 row and their collision still opens the lane.
  const [crossLo, crossHi] = extentRange(polygon, origin, cross);
  const rowBounds: [number, number][] = [];
  let cursor = crossLo;
  for (const lane of lanes) {
    rowBounds.push([cursor, lane.offset - lane.half]);
    cursor = lane.offset + lane.half;
  }
  rowBounds.push([cursor, crossHi]);
  const lastRow = rowBounds.length - 1;

  // Cut each interior row into flush plots along the main axis. Plot cuts are
  // RANDOM TARGETS snapped to a fine lattice: two neighbouring clips that
  // share a cut then agree bit-exactly, so flush plots can never disagree by a
  // float hair (which the strict interpenetration judge would read as
  // overlap).
  const children: SubBlock[] = [];
  for (let rowIndex = 0; rowIndex < rowBounds.length; rowIndex++) {
    const [rowLo, rowHi] = rowBounds[rowIndex];
    let rowPoly = polygon;
    if (Number.isFinite(rowLo)) {
      rowPoly = clipHalfPlane(rowPoly, cross, dot(cross, origin) + rowLo);
    }
    if (Number.isFinite(rowHi)) {
      rowPoly = clipHalfPlane(rowPoly, mul(cross, -1), -(dot(cross, origin) + rowHi));
    }
    if (rowPoly.length < 3 || Math.abs(polygonArea(rowPoly)) < MIN_PLOT_AREA) continue;
    const [axisLo, axisHi] = extentRange(rowPoly, origin, axis);
    if (axisHi - axisLo < MIN_PLOT_SIDE) continue;

    // Outer rows stay ONE plot (the street face must remain a single
    // frontage for the tier-0 pass); interior rows are cut into flush plots.
    // Plot boundaries: random lengths 0.6-1.4x the type's target, flush
    // against each other (no gap: the ADR's rule 4). The last plot takes the
    // remainder so the row is fully tiled.
    const outer = rowIndex === 0 || rowIndex === lastRow;
    const cuts: number[] = [axisLo];
    if (!outer) {
      let cutCursor = axisLo;
      for (;;) {
        const len = params.plotLength * rng.range(0.6, 1.4);
        // Snap the cut to a 1/64 m lattice: identical values on both sides of
        // a shared boundary, no float-hair interpenetration.
        const next = Math.round((cutCursor + len) * 64) / 64;
        if (next >= axisHi - params.plotLength * 0.45) break;
        cuts.push(next);
        cutCursor = next;
      }
    }
    cuts.push(axisHi);

    for (let i = 0; i + 1 < cuts.length; i++) {
      const lo = cuts[i];
      const hi = cuts[i + 1];
      if (hi - lo < MIN_PLOT_SIDE) continue;
      let plot = clipHalfPlane(rowPoly, axis, dot(axis, origin) + lo);
      plot = clipHalfPlane(plot, mul(axis, -1), -(dot(axis, origin) + hi));
      if (plot.length < 3 || Math.abs(polygonArea(plot)) < MIN_PLOT_AREA) continue;
      // Clip back into the parent: at a strongly tilted boundary the row/plot
      // clip intersections can land a hair outside the parent edge. Clipping
      // against the parent's own half-planes is exact and keeps the plot
      // inside by construction — but only for a CONVEX parent. R3.20 districts
      // are mildly non-convex (a mid-edge lattice node dents by its ±4 m
      // wobble), and clipping against a reflex edge's half-plane would carve
      // valid interior away. Non-convex parents skip this pass: the plots are
      // already inside the parent by construction (they are sequential clips
      // OF the parent polygon).
      const parent = polygon;
      if (polygonIsConvex(parent)) {
        const normals = inwardNormals(parent);
        let inside = true;
        for (let n = 0; n < normals.length; n++) {
          const normal = normals[n];
          if (lengthSquared(normal) < 1e-12) continue;
          const pa = parent[n];
          plot = clipHalfPlane(plot, normal, dot(normal, pa));
          if (plot.length < 3) {
            inside = false;
            break;
          }
        }
        if (!inside) continue;
      }
      if (Math.abs(polygonArea(plot)) < MIN_PLOT_AREA) continue;
      // CCW winding is the SubBlock contract; normalise once here.
      if (polygonArea(plot) < 0) plot.reverse();
      // Quantise every vertex to a 1/256 m lattice (~4 mm). Two flush plots
      // clip the same shared boundary from opposite sides; the raw
      // intersections can differ by a float hair, which the strict
      // interpenetration judge reads as overlap. Snapping both to the same
      // lattice makes the shared edge bit-identical.
      for (const p of plot) {
        p.x = Math.round(p.x * 256) / 256;
        p.y = Math.round(p.y * 256) / 256;
      }
      dedupe(plot);
      if (plot.length < 3 || Math.abs(polygonArea(plot)) < MIN_PLOT_AREA) continue;
      const frontages = plotFrontages(plot, opened);
      children.push({ parent: block.id, polygon: plot, frontages });
    }
  }
  graph.blocks[blockIndex].children = children;
}

/** Drops consecutive duplicate vertices (the quantisation can create them). */
function dedupe(points: Vec2[]): void {
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i];
    const b = points[i - 1];
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) points.splice(i, 1);
  }
}

/**
 * Cuts a block into house rows WITHOUT lane edges.
 *
 * Used only when every lane of the block failed to reach a tier-0 street at
 * both ends (its face has no street behind it, or both crossings landed on
 * existing nodes). The plots are still real (`SubBlock`), so placement lines
 * each row along the plot's own street-facing edge; the block just carries no
 * tier-1 lane edges, and therefore contributes no T junctions.
 */
function plotGridWithoutLanes(
  block: LayoutBlock,
  params: SubdivisionParams,
  origin: Vec2,
  axis: Vec2,
  cross: Vec2,
  rng: Rng,
): SubBlock[] {
  const polygon = block.polygon as Vec2[];
  if (polygon.length < 3) return [];
  // House rows stack along the block's SHORTER extent (each row is a house
  // deep), so the cuts are planes perpendicular to that axis.
  const [longLo, longHi] = extentRange(polygon, origin, cross);
  const depth = longHi - longLo;
  if (depth < MIN_PLOT_SIDE * 2) return [];
  const rows = Math.min(6, Math.max(1, Math.round(depth / params.pitch)));
  const bounds: number[] = [];
  const step = depth / rows;
  for (let i = 0; i <= rows; i++) bounds.push(longLo + step * i);
  // Jitter the interior cuts so the rows are not perfectly even.
  for (let i = 1; i < rows; i++) {
    bounds[i] += rng.range(-step * 0.12, step * 0.12);
  }

  // Also cut each row along the frontage: a row of one house is the ADR's
  // plot, so a 47 m wide row must become several plots. Without this the
  // fallback produced 2 huge slabs instead of a plot grid.
  const [alongLo, alongHi] = extentRange(polygon, origin, axis);
  const along = alongHi - alongLo;
  const cols = Math.min(8, Math.max(1, Math.round(along / params.plotLength)));
  const colStep = along / cols;
  const colBounds: number[] = [];
  for (let i = 0; i <= cols; i++) colBounds.push(alongLo + colStep * i);
  for (let i = 1; i < cols; i++) {
    colBounds[i] += rng.range(-colStep * 0.15, colStep * 0.15);
  }

  const out: SubBlock[] = [];
  for (let r = 0; r + 1 < bounds.length; r++) {
    const lo = bounds[r];
    const hi = bounds[r + 1];
    if (hi - lo < MIN_PLOT_SIDE) continue;
    let band = clipHalfPlane(polygon, cross, dot(cross, origin) + lo);
    band = clipHalfPlane(band, mul(cross, -1), -(dot(cross, origin) + hi));
    if (band.length < 3 || Math.abs(polygonArea(band)) < MIN_PLOT_AREA) continue;
    for (let c = 0; c + 1 < colBounds.length; c++) {
      const clo = colBounds[c];
      const chi = colBounds[c + 1];
      if (chi - clo < MIN_PLOT_SIDE) continue;
      let plot = clipHalfPlane(band, axis, dot(axis, origin) + clo);
      plot = clipHalfPlane(plot, mul(axis, -1), -(dot(axis, origin) + chi));
      if (plot.length < 3 || Math.abs(polygonArea(plot)) < MIN_PLOT_AREA) continue;
      // Clip back into the parent: a tilted block's straight cut can land a
      // hair outside a mitred corner, and containment (plus the collision
      // prisms) require the plot to stay inside.
      const normals = inwardNormals(polygon);
      let inside = true;
      for (let n = 0; n < normals.length; n++) {
        const normal = normals[n];
        if (lengthSquared(normal) < 1e-12) continue;
        const pa = polygon[n];
        plot = clipHalfPlane(plot, normal, dot(normal, pa));
        if (plot.length < 3) {
          inside = false;
          break;
        }
      }
      if (!inside || Math.abs(polygonArea(plot)) < MIN_PLOT_AREA) continue;
      if (polygonArea(plot) < 0) plot.reverse();
      const [a0, a1] = extentRange(plot, origin, axis);
      const [c0, c1] = extentRange(plot, origin, cross);
      if (a1 - a0 < MIN_PLOT_SIDE || c1 - c0 < MIN_PLOT_SIDE) continue;
      out.push({
        parent: block.id,
        polygon: plot,
        // No lanes, so no lane frontages; placement lines these plots from
        // their street-facing edge (against the block outline).
        frontages: [],
      });
    }
  }
  return out;
}

/** Lane-facing boundaries of a plot: edges that lie on a lane's edge line. */
function plotFrontages(plot: readonly Vec2[], lanes: readonly Lane[]): SubFrontage[] {
  const out: SubFrontage[] = [];
  const n = plot.length;
  for (let i = 0; i < n; i++) {
    const a = plot[i];
    const b = plot[(i + 1) % n];
    const edge = sub(b, a);
    if (lengthSquared(edge) < 1e-6) continue;
    const dir = normalize(edge);
    for (const lane of lanes) {
      // The plot edge must be parallel to the lane and sit exactly one lane
      // half-width from its centerline.
      if (Math.abs(perpDot(dir, lane.dir)) > 1e-3) continue;
      const normal = { x: -lane.dir.y, y: lane.dir.x };
      const d = dot(normal, sub(a, lane.origin));
      if (Math.abs(Math.abs(d) - lane.half) > 1e-2) continue;
      // And it must overlap the lane's actual run, not its extension.
      const ta = dot(lane.dir, sub(a, lane.origin));
      const tb = dot(lane.dir, sub(b, lane.origin));
      const lo = Math.min(ta, tb);
      const hi = Math.max(ta, tb);
      if (hi < lane.lo - 1e-2 || lo > lane.hi + 1e-2) continue;
      out.push({ a, b, laneHalfWidth: lane.half });
      break;
    }
  }
  return out;
}

/**
 * Width of the narrowest tier-0 street flanking the block — the streets a
 * lane's mouths can end on. R3.20: same-kind district seams are narrow lanes
 * (2-4 m), and a lane (village up to 3.2 m, old city up to 5.0 m) must never
 * open wider than the seam street it ends on. Falls back to the block's own
 * street width when no flanking edge is found.
 */
function flankingStreetWidth(graph: LayoutGraph, block: LayoutBlock): number {
  let width = block.streetWidth;
  for (const edge of graph.edges) {
    // Lanes and the arterial both flank the block: only lanes are excluded
    // (ADR-0009).
    if (edge.kind === EdgeKind.Lane) continue;
    if (edge.leftBlock !== block.id && edge.rightBlock !== block.id) continue;
    if (edge.width < width) width = edge.width;
  }
  return width;
}

/** Where a lane mouth would sit: the street edge it splits and the point. */
interface MouthPlan {
  /** Index of the street edge the mouth lands on. */
  edgeIndex: number;
  /** The point on the street where the mouth sits. */
  point: Vec2;
}

/**
 * Builds the Lane edge for one lane: finds the tier-0 street edges its
 * endpoints land on, splits them at the mouth points, and connects the two
 * mouth nodes. Returns true when the lane was wired in; a lane that cannot
 * reach a street on both ends is dropped whole.
 */
function laneEdge(graph: LayoutGraph, blockId: number, lane: Lane): boolean {
  const a = lanePoint(lane, lane.lo);
  const b = lanePoint(lane, lane.hi);
  // ADR-0008: a lane ends at a T on a tier-0 street, both ends. A lane that
  // cannot reach a street on both ends is dropped whole.
  const planA = planMouth(graph, blockId, a, lane.dir, -1);
  if (!planA) return false;

  // The first mouth splits its street, which changes the edge list the
  // second mouth is searched against — the same order the Rust build uses.
  // The street the first mouth split is excluded: the two ends of one lane
  // land on OPPOSITE faces of the block, so the same street edge cannot host
  // both, and splitting it twice would orphan the first mouth.
  const mouthA = applyMouth(graph, planA);
  const planB = planMouth(graph, blockId, b, lane.dir, planA.edgeIndex);
  if (!planB) {
    // The lane is dropped, so the first mouth is undone: a split street with
    // no lane on it would leave a node that hosts nothing.
    undoMouth(graph, planA, mouthA);
    return false;
  }

  const mouthB = applyMouth(graph, planB);
  graph.edges.push({
    from: mouthA,
    to: mouthB,
    width: lane.half * 2.0,
    leftBlock: blockId,
    rightBlock: blockId,
    kind: EdgeKind.Lane,
  });
  return true;
}

/**
 * Plans one lane mouth: the point where the lane's centerline crosses the
 * parent block's boundary sits one half street width short of the tier-0
 * centerline. Finds the street edge whose line the lane crosses within that
 * reach. Returns null when no mouth can be placed.
 *
 * Reach past the polygon boundary to the street centerline, PER CANDIDATE
 * EDGE (ADR-0009): the block insets by half the FLANKING street's width on
 * each side — its own street width on ordinary sides, the arterial's half
 * width (up to 7.5 m) on the arterial sides — plus slack for the mitred
 * corners. The chord endpoint sits on the mitred boundary, whose
 * perpendicular distance to the street line exceeds that half width where the
 * polygon edge is angled. Search generously per edge, then keep the CLOSEST
 * crossing, so a lane still finds its street on a perturbed block and never
 * snaps to a street on the OPPOSITE side of its block.
 */
function planMouth(
  graph: LayoutGraph,
  blockId: number,
  endpoint: Vec2,
  laneDir: Vec2,
  excludeEdge: number,
): MouthPlan | null {
  const block = graph.blocks.find((b) => b.id === blockId);
  if (!block) return null;
  const reach = (edgeWidth: number): number => edgeWidth * 0.5 + 3.0;
  // Where the mouth may sit ALONG the street: the lane's chord endpoints are
  // mitred inward, so the true crossing can slide a few metres along the
  // street away from the endpoint's projection. Bounded so a lane never bends
  // into a visibly diagonal stub.
  const alongSlack = block.streetWidth + 3.0;

  let best: MouthPlan | null = null;
  for (let index = 0; index < graph.edges.length; index++) {
    if (index === excludeEdge) continue;
    const edge = graph.edges[index];
    // Lanes never host mouths; streets and the arterial both do (a lane may
    // end in a T on the main road, ADR-0009).
    if (edge.kind === EdgeKind.Lane) continue;
    if (edge.leftBlock !== blockId && edge.rightBlock !== blockId) continue;
    const a = graph.nodes[edge.from].pos as Vec2;
    const b = graph.nodes[edge.to].pos as Vec2;
    const ab = sub(b, a);
    const len2 = lengthSquared(ab);
    if (len2 < 1e-9) continue;
    // The street must cross the lane (not run along it).
    const dir = normalize(ab);
    if (Math.abs(perpDot(dir, laneDir)) < 0.2) continue;
    const crossing = lineCrossing(a, ab, endpoint, laneDir);
    if (!crossing) continue;
    // The crossing must sit just OUTSIDE the polygon boundary along the lane
    // direction (within this edge's reach).
    if (Math.abs(crossing.s) > reach(edge.width)) continue;
    // And it must stay near the lane's own line: the perpendicular slide
    // along the street is bounded so the lane never kinks.
    const slide = dot(sub(crossing.point, endpoint), dir);
    if (Math.abs(slide) > alongSlack) continue;
    if (!best || distanceOf(best.point, endpoint) > distanceOf(crossing.point, endpoint)) {
      best = { edgeIndex: index, point: crossing.point };
    }
  }
  if (!best) return null;

  // A mouth must not land on an existing node: joining it would make the node
  // degree 4 (a crossroads), and ADR-0008 requires a lane to end in a T
  // (degree 3).
  const edge = graph.edges[best.edgeIndex];
  for (const node of [edge.from, edge.to]) {
    if (distanceOf(graph.nodes[node].pos as Vec2, best.point) < MOUTH_NODE_CLEARANCE) {
      return null;
    }
  }
  return best;
}

/**
 * Splits the street edge at the mouth: two collinear sub-edges keep the
 * exact line and width, and the mouth node joins them (degree 3 with the
 * lane = the T). The first half keeps the edge index so per-edge RNG streams
 * of the tier-0 furniture stay stable.
 */
function applyMouth(graph: LayoutGraph, plan: MouthPlan): number {
  const mouth = graph.nodes.length;
  graph.nodes.push({ pos: plan.point, kind: NodeKind.LaneMouth });
  const street = graph.edges[plan.edgeIndex];
  graph.edges[plan.edgeIndex] = { ...street, from: street.from, to: mouth };
  graph.edges.push({ ...street, from: mouth, to: street.to });
  return mouth;
}

/**
 * Undoes a mouth: the street edge is restored whole and the mouth node goes
 * away again. Only safe straight after the mouth was applied — nothing else
 * may have touched the edge list in between.
 */
function undoMouth(graph: LayoutGraph, plan: MouthPlan, mouth: number): void {
  const appended = graph.edges.pop();
  const street = graph.edges[plan.edgeIndex];
  // The first half still holds the mouth; put the original edge back.
  graph.edges[plan.edgeIndex] = { ...street, from: street.from, to: appended?.to ?? street.to };
  graph.nodes.pop();
  void mouth;
}

/**
 * Crossing of the segment `a..a+ab` with the infinite line through
 * `endpoint` along `laneDir`. Returns the clamped point, the parameter along
 * the lane line and the segment parameter.
 */
function lineCrossing(
  a: Vec2,
  ab: Vec2,
  endpoint: Vec2,
  laneDir: Vec2,
): { t: number; s: number; point: Vec2 } | null {
  const denom = perpDot(ab, laneDir);
  if (Math.abs(denom) < 1e-9) return null;
  const rhs = sub(endpoint, a);
  const t = perpDot(rhs, laneDir) / denom;
  // A block face is a chain of short street pieces (each mouth splits one),
  // so a lane's line often crosses just past the piece it was tested
  // against. Accept a generous band and clamp the point ONTO the segment:
  // the mouth then sits at the piece's end, which is exactly where the
  // neighbouring piece begins, so the T is still on the street.
  if (t < -0.35 || t > 1.35) return null;
  const s = perpDot(rhs, ab) / denom;
  const clamped = Math.min(Math.max(t, 0), 1);
  return { t: clamped, s, point: add(a, mul(ab, clamped)) };
}

/** Bounding box of a polygon. */
function boundsOf(polygon: readonly Vec2[]): [Vec2, Vec2] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return [
    { x: minX, y: minY },
    { x: maxX, y: maxY },
  ];
}

/** Full extent of the polygon along `dir` through `origin` (m). */
function extentAlong(polygon: readonly Vec2[], origin: Vec2, dir: Vec2): number {
  const [lo, hi] = extentRange(polygon, origin, dir);
  return hi - lo;
}

/** Min/max projection of the polygon onto `dir` from `origin`. */
function extentRange(polygon: readonly Vec2[], origin: Vec2, dir: Vec2): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of polygon) {
    const t = dot(dir, sub(p, origin));
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  return [lo, hi];
}

/**
 * Chord of the polygon along the line `origin + dir * t`: the parameter
 * range where the line is inside. For a convex polygon there are exactly two
 * boundary crossings.
 */
function chordAlong(polygon: readonly Vec2[], origin: Vec2, dir: Vec2): [number, number] {
  const normal = { x: -dir.y, y: dir.x };
  const d = dot(normal, origin);
  const hits: number[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const da = dot(normal, a) - d;
    const db = dot(normal, b) - d;
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      hits.push(dot(dir, sub(p, origin)));
    } else if (Math.abs(da) < 1e-9) {
      hits.push(dot(dir, sub(a, origin)));
    }
  }
  if (hits.length < 2) return [0, 0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const h of hits) {
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  return [lo, hi];
}

/** Distance between two points (a local alias keeps the call sites short). */
function distanceOf(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
