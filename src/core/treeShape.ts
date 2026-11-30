/**
 * Procedural tree skeletons (port of the Rust `src/world/tree_shape.rs`).
 *
 * The shipped Bevy trees are alpha-carded glTF scenes, which read as flat
 * paper from the shoulders-up view. This module is the pure-data half of the
 * answer: a growth skeleton plus the leaf clusters that hang on it, so the
 * web build can instance real branches and real foliage instead of a ball on
 * a stick.
 *
 * The module is **pure data**: it turns a seed and a profile into a
 * `TreeSkeleton` and never touches three.js, so the shape can be asserted
 * headless.
 *
 * Determinism (ADR-0002): one RNG seeded from `(seed, species)`, walked in a
 * fixed breadth-first order, so the same inputs produce the same skeleton on
 * every run and platform. The RNG itself differs from the Rust side (sfc32
 * here, ChaCha12 there), so the assertions are relational, never value-based.
 */

import { Rng } from './rng';

/** Seed for tree shapes. Distinct from the world seed: a tree's mesh is baked
 * once and shared by every chunk, so its shape must not depend on where it
 * happens to stand. */
export const TREE_SHAPE_SEED = 0x48454144;

/** Hard cap on clusters distributed along one branch. */
export const RUN_CLUSTER_CAP = 9;

/** How one species grows. */
export interface TreeProfile {
  /** Trunk length before the first split (m, before `height` scaling). */
  trunkLength: number;
  /** Trunk radius at the root (m). */
  trunkRadius: number;
  /** Radius multiplier per branching level. */
  radiusRatio: number;
  /** Length multiplier passed to the children. */
  childLenRatio: number;
  /** First level that carries foliage. 0 = leaves on the trunk itself. */
  leafMinLevel: number;
  /** Maximum branching level. */
  maxLevel: number;
  /** Children per branch `[min, max]`. */
  children: [number, number];
  /** Children the trunk splits into `[min, max]`. */
  trunkChildren: [number, number];
  /** Total length of one branch's children (m) `[min, max]`. */
  childSpan: [number, number];
  /** Angle of every child off the parent's axis (degrees) `[min, max]`. */
  spreadDeg: [number, number];
  /** Sum of the children's rotations around the parent's axis (degrees). */
  whorlDeg: number;
  /** Extra random turn applied to each child (degrees, ±). */
  jitterDeg: number;
  /** Upward bias: the child direction is lerped toward world +Y (0..1). */
  upBias: number;
  /** Leaf-cluster blobs placed at a branch tip. */
  leafClusters: number;
  /** Radius of the cluster blob at `leafMinLevel` (m, before `height` scaling). */
  leafRadius: number;
  /** Radius multiplier per level above `leafMinLevel`. */
  leafRadiusRatio: number;
  /** Spacing of extra clusters along a branch (m; <= 0 disables the run). */
  leafRunSpacing: number;
  /** Minimum height a cluster must clear above the crown's lowest point, as a
   * fraction of the crown height (0..1). */
  crownFloor: number;
  /** Chance a candidate cluster is kept (0..1). */
  leafDensity: number;
  /** How far a tip cluster may drift off the branch axis, as a fraction of
   * its own radius. */
  leafSpread: number;
  /** Earliest point along a leafy branch where clusters may start, as a
   * fraction of its length. */
  leafStart: number;
  /** Longest straight run (as a fraction of `height`) a limb may keep. */
  maxSegment: number;
  /** Total bend of one limb in degrees (±). */
  limbCurveDeg: number;
  /** How much of a limb's outward tilt it sheds along its own length (0..1). */
  limbLift: number;
  /** How strongly a deeper generation turns away from the crown axis. */
  crownRounding: number;
  /** Overall height budget (m). */
  height: number;
  /** Overall width (m) — scales XZ only. */
  width: number;
}

/** The three species: aspen, street tree, broadleaf. */
export const TREE_PROFILES: readonly TreeProfile[] = [
  {
    // A poplar is a POLE with a crown on top: the bare trunk runs up to 38%
    // of the height before the first fork, so the crown sits high above the
    // street and closes over it. At 0.17 the crown started at 2.4 m and the
    // tree read as a bush on a stick.
    trunkLength: 0.42,
    trunkRadius: 0.045,
    radiusRatio: 0.56,
    // 0.86, up from 0.75: the per-level fan divides the height budget among
    // the children, so a taller tree needs longer limbs per level.
    childLenRatio: 0.86,
    leafMinLevel: 1,
    maxLevel: 5,
    children: [2, 3],
    trunkChildren: [2, 3],
    childSpan: [0.72, 0.85],
    // Narrow spread: a poplar's limbs climb almost vertically. At 16-44
    // degrees they splayed and the crown became a ball.
    spreadDeg: [10, 26],
    whorlDeg: 360,
    jitterDeg: 30,
    // 0.72, up from 0.62: the limbs bend up rather than out.
    upBias: 0.72,
    leafClusters: 1,
    leafRadius: 0.055,
    leafRadiusRatio: 0.88,
    leafRunSpacing: 0.62,
    crownFloor: 0.18,
    leafDensity: 0.78,
    leafSpread: 0.15,
    leafStart: 0.5,
    maxSegment: 0.05,
    limbCurveDeg: 22,
    limbLift: 0.2,
    // 0.4, down from 0.6: the outward push rounds the crown, and a rounded
    // crown is a ball. The narrow column is what makes a poplar a poplar.
    crownRounding: 0.4,
    height: 14,
    width: 4.2,
  },
  {
    trunkLength: 0.16,
    trunkRadius: 0.055,
    radiusRatio: 0.52,
    childLenRatio: 0.8,
    leafMinLevel: 1,
    maxLevel: 4,
    children: [3, 3],
    trunkChildren: [3, 4],
    childSpan: [0.72, 0.88],
    spreadDeg: [50, 64],
    whorlDeg: 360,
    jitterDeg: 26,
    upBias: 0.3,
    leafClusters: 1,
    leafRadius: 0.038,
    leafRadiusRatio: 0.9,
    leafRunSpacing: 0.5,
    crownFloor: 0.18,
    leafDensity: 0.95,
    leafSpread: 0.05,
    leafStart: 0.25,
    maxSegment: 0.055,
    limbCurveDeg: 22,
    limbLift: 0.3,
    crownRounding: 0.75,
    height: 16.5,
    width: 5.5,
  },
  {
    trunkLength: 0.19,
    trunkRadius: 0.07,
    radiusRatio: 0.52,
    childLenRatio: 0.82,
    leafMinLevel: 1,
    maxLevel: 4,
    children: [2, 3],
    trunkChildren: [3, 4],
    childSpan: [0.72, 0.88],
    spreadDeg: [26, 38],
    whorlDeg: 360,
    jitterDeg: 34,
    upBias: 0.22,
    leafClusters: 1,
    leafRadius: 0.045,
    leafRadiusRatio: 0.92,
    leafRunSpacing: 0.6,
    crownFloor: 0.24,
    leafDensity: 0.95,
    leafSpread: 0.12,
    leafStart: 0.25,
    maxSegment: 0.06,
    limbCurveDeg: 24,
    limbLift: 0.35,
    crownRounding: 0.35,
    height: 13,
    width: 8.4,
  },
];

/**
 * How tall each species stands in the world, and how wide its crown is.
 *
 * The profile's `height` is a GROWTH BUDGET: the per-level fan divides it
 * among the children, so the finished tree only reaches a fraction of it. A
 * 14 m aspen budget bakes a 10-13 m tree. These numbers are the sizes the
 * street actually shows, and they are what the placement hands the renderer.
 *
 * `crown` is the crown's WIDTH as a fraction of the tree's height: the bake
 * keeps the tree's own proportions when the instance is scaled, so this is
 * the footprint the tree covers (a poplar is a narrow column, a broadleaf a
 * low wide ball).
 */
export interface TreeSize {
  /** The height band of a street tree of this species (m). */
  street: [number, number];
  /** The height band of a forest tree of this species (m). */
  forest: [number, number];
  /** The crown's width as a fraction of the tree's height. */
  crown: number;
}

/** The three species' world sizes, in the order of `TREE_PROFILES`. */
export const TREE_SIZES: readonly TreeSize[] = [
  // The aspen is the poplar: a bare pole with a narrow crown on top, four to
  // five storeys tall. It is the tree that closes over the street.
  { street: [12, 15.5], forest: [14, 17], crown: 0.3 },
  // The street tree: a rounder crown, lower, over the sidewalk.
  { street: [9.5, 12.5], forest: [12, 15], crown: 0.8 },
  // The broadleaf: heavy limbs, a low wide crown.
  { street: [8.5, 11.5], forest: [11, 14], crown: 0.7 },
];

/** Extra clusters a branch carries along its run (0 when the run is off). */
function runClusters(profile: TreeProfile, lengthWithScale: number): number {
  if (profile.leafRunSpacing <= 0) return 0;
  return Math.min(RUN_CLUSTER_CAP, Math.floor(lengthWithScale / profile.leafRunSpacing));
}

/** Where the leaf blobs sit. */
export interface Foliage {
  /** World position of the cluster centre (x, y up, z). */
  center: [number, number, number];
  /** Blob radius (m). */
  radius: number;
  /** Unit vector the cluster grows along: from the branch out to the tips. */
  outward: [number, number, number];
}

/** One straight branch segment. */
export interface Branch {
  /** Start / end in world units (x, y up, z); `start.y` is above ground. */
  start: [number, number, number];
  end: [number, number, number];
  /** Radius at the start (m). */
  radius: number;
  /** Radius at the end (m). */
  endRadius: number;
  /** Branching level (0 = trunk). */
  level: number;
  /** Which growth step (limb) this segment belongs to. */
  limb: number;
}

/** A generated tree: branches first, then foliage. */
export interface TreeSkeleton {
  branches: Branch[];
  foliage: Foliage[];
  /** Species index into `TREE_PROFILES`. */
  species: number;
  /** Total skeleton length (m). */
  totalLength: number;
}

/** The height of the tallest branch tip / foliage blob (m). */
export function crownHeight(tree: TreeSkeleton): number {
  let h = 0;
  for (const b of tree.branches) h = Math.max(h, b.end[1]);
  for (const f of tree.foliage) h = Math.max(h, f.center[1] + f.radius);
  return h;
}

/** The widest horizontal extent (m), including the leaf blobs' radii. */
export function crownWidth(tree: TreeSkeleton): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const b of tree.branches) {
    for (const p of [b.start, b.end]) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[2]);
      maxZ = Math.max(maxZ, p[2]);
    }
  }
  for (const f of tree.foliage) {
    minX = Math.min(minX, f.center[0] - f.radius);
    maxX = Math.max(maxX, f.center[0] + f.radius);
    minZ = Math.min(minZ, f.center[2] - f.radius);
    maxZ = Math.max(maxZ, f.center[2] + f.radius);
  }
  if (!Number.isFinite(minX)) return 0;
  return Math.max(maxX - minX, maxZ - minZ);
}

/** Distance between two points. */
function distance(a: [number, number, number], b: [number, number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  return Math.hypot(dx, dy, dz);
}

/** Unit vector helpers, kept dependency-free so the module stays pure data. */
function normalize(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-6) return [0, 1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function add(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(v: [number, number, number], s: number): [number, number, number] {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function lerp(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Unit vector `angle` radians away from `axis`, rotated `roll` radians around
 * it. Building children this way (rather than sampling a random direction)
 * is what makes the crown read as a branching structure.
 */
function tilt(
  axis: [number, number, number],
  angle: number,
  roll: number,
): [number, number, number] {
  const a = normalize(axis);
  const reference: [number, number, number] = Math.abs(a[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(a, reference));
  const w = cross(a, u);
  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  const sinR = Math.sin(roll);
  const cosR = Math.cos(roll);
  return normalize([
    a[0] * cosA + (u[0] * cosR + w[0] * sinR) * sinA,
    a[1] * cosA + (u[1] * cosR + w[1] * sinR) * sinA,
    a[2] * cosA + (u[2] * cosR + w[2] * sinR) * sinA,
  ]);
}

/**
 * Drains a branch's length into `children` children and returns the per-child
 * length. The weights are narrow (0.8..1.2) so a branch never grows longer
 * than its parent's ratio allows, and no sibling outgrows the others by much:
 * an off-centre crown is exactly the "two brushes on one side" look.
 */
function splitLengths(rng: Rng, total: number, children: number): number[] {
  if (children === 0) return [];
  const weights: number[] = [];
  let sum = 0;
  for (let i = 0; i < children; i++) {
    const w = rng.range(0.8, 1.2);
    weights.push(w);
    sum += w;
  }
  return weights.map((w) => (total * w) / sum);
}

/** A branch waiting to be grown (breadth-first; keeps output order stable). */
interface Pending {
  start: [number, number, number];
  dir: [number, number, number];
  length: number;
  radius: number;
  level: number;
}

/**
 * The most straight runs one limb may be cut into.
 *
 * A limb is split so that no straight run is longer than `maxSegment`: a
 * long tube carries no foliage on its middle, or wraps the cards around it
 * like a cylinder. The cap is only a backstop for the long limbs (a poplar's
 * trunk is 42% of the tree and needs more runs than a short limb); raising
 * it does not add segments to the short limbs, they already fit.
 */
const MAX_SEGMENTS = 12;

/** Splits one pending limb into short segments along a shallow arc. */
function buildChain(
  rng: Rng,
  pending: Pending,
  endRadius: number,
  limb: number,
  profile: TreeProfile,
): Branch[] {
  const maxSegment = Math.max(profile.maxSegment * profile.height, 0.3);
  const count = Math.min(Math.max(Math.ceil(pending.length / maxSegment), 1), MAX_SEGMENTS);
  const step = pending.length / count;
  // One arc per limb, in a random plane: no two limbs curve alike. The TRUNK
  // is exempt: a leaning trunk moves the whole crown off its own axis.
  const bend =
    pending.level === 0 ? 0 : ((profile.limbCurveDeg * Math.PI) / 180) * rng.range(-1, 1);
  const roll = rng.range(0, Math.PI * 2);
  const segments: Branch[] = [];
  let cursor = pending.start;
  for (let index = 0; index < count; index++) {
    let dir = tilt(pending.dir, (bend * (index + 1)) / count, roll);
    // Gravitropism: the far end of the limb sheds part of its outward tilt,
    // so limbs curve up into a dome instead of running straight out. Only the
    // scaffolds get the full effect; the twigs are what fill the envelope.
    const t = (index + 1) / count;
    const lift = profile.limbLift * (pending.level <= 1 ? 1 : 0.3);
    if (lift > 0) dir = normalize(lerp(dir, [0, 1, 0], lift * t));
    const end = add(cursor, scale(dir, step));
    const from = index / count;
    const to = (index + 1) / count;
    segments.push({
      start: cursor,
      end,
      radius: pending.radius + (endRadius - pending.radius) * from,
      endRadius: pending.radius + (endRadius - pending.radius) * to,
      level: pending.level,
      limb,
    });
    cursor = end;
  }
  return segments;
}

/** Point and forward direction at fraction `t` along a segment chain. */
function alongChain(
  chain: Branch[],
  t: number,
): { center: [number, number, number]; dir: [number, number, number] } {
  const total = chain.reduce((sum, b) => sum + distance(b.start, b.end), 0);
  let target = total * Math.min(Math.max(t, 0), 1);
  for (let index = 0; index < chain.length; index++) {
    const branch = chain[index];
    const len = distance(branch.start, branch.end);
    if (target <= len || index + 1 === chain.length) {
      const local = len > 1e-6 ? Math.min(Math.max(target / len, 0), 1) : 0;
      return {
        center: lerp(branch.start, branch.end, local),
        dir: normalize(sub(branch.end, branch.start)),
      };
    }
    target -= len;
  }
  return {
    center: chain[0].start,
    dir: normalize(sub(chain[0].end, chain[0].start)),
  };
}

/** Position of `y` inside the crown's height range (0 at the base, 1 at the top). */
function heightFraction(y: number, base: number, span: number): number {
  if (span <= 0) return 0;
  return Math.min(Math.max((y - base) / span, 0), 1);
}

/**
 * Grows one tree of `species` from `seed`. `id` only salts the stream so two
 * nearby trees of the same species look different.
 */
export function growTree(seed: number, species: number, id: number): TreeSkeleton {
  const profile = TREE_PROFILES[species] ?? TREE_PROFILES[0];
  return growTreeWith(seed, species, id, profile);
}

/**
 * `growTree` with an explicit profile.
 *
 * Grows TWICE. `height` is a growth budget, and the per-level fan divides it
 * among the children, so the finished tree only reaches a fraction of it.
 * Shaping the crown envelope against the budget put every branch below 0.4 of
 * the height fraction, which permanently switched off the "twigs turn inward
 * near the top" term. The first pass measures how tall the tree actually
 * grows; the second shapes it against that height.
 */
export function growTreeWith(
  seed: number,
  species: number,
  id: number,
  profile: TreeProfile,
): TreeSkeleton {
  const base = profile.trunkLength * profile.height;
  const first = growPass(seed, species, id, profile, Math.max(profile.height - base, 0.1));
  const realized = Math.max(crownHeight(first) - base, 0.5);
  return growPass(seed, species, id, profile, realized * 0.9);
}

/** One growth pass, with the crown's height range given explicitly. */
function growPass(
  seed: number,
  species: number,
  id: number,
  profile: TreeProfile,
  crownSpan: number,
): TreeSkeleton {
  const rng = speciesRng(seed ^ Math.imul(id, 0x2545f491), species);
  // Foliage draws from its own stream, so retuning a foliage knob does not
  // reshape every branch of the tree.
  const leafRng = speciesRng(seed ^ Math.imul(id, 0x2545f491), species + 0x80);

  const skeleton: TreeSkeleton = {
    branches: [],
    foliage: [],
    species,
    totalLength: 0,
  };
  const queue: Pending[] = [];
  let limb = 0;

  const rootLength = profile.trunkLength * profile.height;
  const rootDir = normalize([rng.range(-0.03, 0.03), 1, rng.range(-0.03, 0.03)]);
  queue.push({
    start: [0, 0, 0],
    dir: rootDir,
    length: rootLength,
    radius: profile.trunkRadius * Math.max(profile.width, profile.height) * 0.35,
    level: 0,
  });

  let head = 0;
  while (head < queue.length) {
    const branch = queue[head++];
    const endRadius = branch.radius * profile.radiusRatio;
    const chain = buildChain(rng, branch, endRadius, limb, profile);
    limb += 1;
    skeleton.totalLength += branch.length;
    skeleton.branches.push(...chain);

    // Foliage: clusters at the limb tip plus an optional run along it. The
    // clusters sit ON the limb (a short step back from the tip) rather than
    // orbiting it, so a thinned field does not read as debris in the air.
    if (branch.level >= profile.leafMinLevel) {
      const levelAbove = branch.level - profile.leafMinLevel;
      const radius =
        profile.leafRadius * Math.pow(profile.leafRadiusRatio, levelAbove) * profile.height;
      const start = Math.min(Math.max(profile.leafStart, 0), 0.95);
      const clusters = Math.max(profile.leafClusters, 1);
      for (let index = 0; index < clusters; index++) {
        const t =
          clusters <= 1
            ? (start + 1) * 0.5
            : start + ((1 - start) * index) / (clusters - 1);
        const { center, dir } = alongChain(chain, t);
        const drift = radius * profile.leafSpread;
        const offset: [number, number, number] = [
          leafRng.range(-drift, drift),
          leafRng.range(-drift, drift),
          leafRng.range(-drift, drift),
        ];
        skeleton.foliage.push({
          center: add(center, offset),
          radius: radius * leafRng.range(0.75, 1.15),
          outward: dir,
        });
      }
      const runs = runClusters(profile, branch.length);
      for (let run = 1; run <= runs; run++) {
        const t = start + ((1 - start) * run) / (runs + 1);
        const { center, dir } = alongChain(chain, t);
        const side = tilt(dir, Math.PI / 2, leafRng.range(0, Math.PI * 2));
        skeleton.foliage.push({
          center: add(center, scale(side, radius * profile.leafSpread)),
          radius: radius * leafRng.range(0.8, 1.2),
          outward: side,
        });
      }
    }

    if (branch.level >= profile.maxLevel) continue;

    // The trunk rolls its own scaffold count: a street tree must never end up
    // as a two-limbed Y, while every deeper level stays low enough that the
    // branch count does not blow the instancing budget.
    const [minChildren, maxChildren] =
      branch.level === 0 ? profile.trunkChildren : profile.children;
    const count = rng.rangeInt(minChildren, maxChildren);
    if (count === 0) continue;

    const level = branch.level + 1;
    // The budget comes from the TREE's scale, not the parent's: a parent only
    // 30 cm long would otherwise hand out 20 cm twigs and the crown would
    // collapse into a stick.
    const levelShare = Math.pow(profile.childLenRatio, level) * profile.height;
    const jitter = rng.range(profile.childSpan[0], profile.childSpan[1]);
    let span = jitter * levelShare;

    // Total-budget check: `levelShare` is a per-LEVEL quantity, but a level
    // holds far more branches than the one above it. A real tree conserves
    // length, so the per-branch length is divided by the expected growth in
    // count (partially — the square root of it).
    const fanOut = Math.max((profile.children[0] + profile.children[1]) * 0.5, 1);
    const countGrowth = Math.pow(fanOut, Math.max(level - 1, 0) * 0.5);
    span /= Math.max(countGrowth, 1);
    const lengths = splitLengths(rng, span, count);
    const childRadius = branch.radius * profile.radiusRatio;
    let roll = rng.range(0, Math.PI * 2);
    const step = (profile.whorlDeg * Math.PI) / 180 / count;

    const crownBase = profile.trunkLength * profile.height;
    const rounding = Math.min(Math.max(profile.crownRounding, 0), 1);
    for (let index = 0; index < lengths.length; index++) {
      const length = lengths[index];
      // The trunk's first child is a LEADER: it continues the trunk nearly
      // vertically instead of fanning out with the scaffolds. Without one the
      // fork is a pure V and the space above the trunk stays empty.
      const leader = branch.level === 0 && index === 0;
      let spread = (rng.range(profile.spreadDeg[0], profile.spreadDeg[1]) * Math.PI) / 180;
      if (leader) spread *= 0.15;
      const jitterTurn = (rng.range(-profile.jitterDeg, profile.jitterDeg) * Math.PI) / 180;
      // Children leave from partway along the parent, not all from its tip:
      // that single detail removes the "scarecrow" look. The scaffolds leave
      // from a RANGE of heights, so the limbs layer vertically.
      const fork =
        branch.level === 0 ? rng.range(0.45, 1) : rng.range(0.3, 1);
      const { center: forkPoint, dir: chainDir } = alongChain(chain, fork);
      const start = forkPoint;
      let dir = tilt(chainDir, spread, roll + jitterTurn);
      if (rounding > 0) {
        // Horizontal direction away from the trunk axis. "Near" matters: the
        // first fork sits a few cm off the axis, and comparing against an
        // epsilon would pull every scaffold into the same sector.
        let radial: [number, number, number] = [start[0], 0, start[2]];
        if (Math.hypot(radial[0], radial[1], radial[2]) < Math.max(profile.width * 0.5 * 0.25, 0.05)) {
          radial = tilt([0, 1, 0], 1, roll);
        }
        const radialUnit = normalize(radial);
        const frac = heightFraction(start[1], crownBase, crownSpan);
        // Elevation of the fan: ~48 degrees at the crown base, climbing to ~65
        // near the top.
        const up = 1.1 + frac * 1.4;
        const outward = normalize([radialUnit[0], up, radialUnit[2]]);
        // Fade the push out as the branch approaches the crown's radius: a
        // constant push is a runaway that drifts the crown off the trunk.
        const r = Math.hypot(start[0], start[2]);
        const inside = Math.min(Math.max(1 - r / Math.max(profile.width * 0.5, 0.2), 0), 1);
        const push = leader ? 0 : rounding * inside;
        dir = normalize(lerp(dir, outward, push));
      }
      dir = normalize(lerp(dir, [0, 1, 0], profile.upBias * (1 - rounding)));
      queue.push({
        start,
        dir,
        length,
        radius: childRadius,
        level,
      });
      roll += step;
    }
  }

  pruneCrown(skeleton, profile);
  return skeleton;
}

/**
 * Two-pass crown shaping.
 *
 * Pass 1 drops every cluster below `crownFloor` of the crown's own height
 * range: a dense blob field naturally ends at a flat line where the tips
 * stop, and a floor cut at the real crown base removes that "skirt".
 *
 * Pass 2 thins the survivors by `leafDensity`: the knob that decides whether
 * the silhouette is a solid mass or a lacy one.
 */
function pruneCrown(skeleton: TreeSkeleton, profile: TreeProfile): void {
  if (skeleton.foliage.length === 0) return;
  let low = Infinity;
  let high = -Infinity;
  for (const f of skeleton.foliage) {
    low = Math.min(low, f.center[1]);
    high = Math.max(high, f.center[1]);
  }
  const span = Math.max(high - low, 1e-3);
  const floor = low + span * profile.crownFloor;
  const keep = Math.min(Math.max(profile.leafDensity, 0), 1);

  // Deterministic thinning keyed on the cluster position: the same skeleton
  // always thins identically, and neighbouring clusters thin independently.
  // Clusters in a dense neighbourhood win a density bonus: isolated blobs are
  // the ones that read as floating debris.
  const kept: Foliage[] = [];
  for (const f of skeleton.foliage) {
    if (f.center[1] < floor) continue;
    let neighbours = 0;
    for (const g of skeleton.foliage) {
      const dx = g.center[0] - f.center[0];
      const dy = g.center[1] - f.center[1];
      const dz = g.center[2] - f.center[2];
      if (dx * dx + dy * dy + dz * dz < f.radius * f.radius) neighbours += 1;
    }
    const support = Math.min(Math.max((neighbours - 1) / 4, 0), 1);
    const threshold = keep * (0.55 + 0.45 * support);
    if (hash3(f.center) > threshold) continue;
    kept.push(f);
  }
  skeleton.foliage = kept;
}

/** The 32-bit IEEE pattern of a float, the way Rust's `to_bits` sees it. */
const F32_BITS = new Float32Array(1);
const U32_VIEW = new Uint32Array(F32_BITS.buffer);

function f32Bits(value: number): number {
  F32_BITS[0] = value;
  return U32_VIEW[0] >>> 0;
}

/** Position hash in `[0, 1)`: a cheap deterministic selector for thinning. */
function hash3(p: [number, number, number]): number {
  const x = f32Bits(p[0]);
  const y = f32Bits(p[1]);
  const z = f32Bits(p[2]);
  let h = Math.imul(x, 0x9e3779b9) >>> 0;
  h = (h ^ (Math.imul(y, 0xc2b2ae3d) >>> 0)) >>> 0;
  h = (h ^ (Math.imul(z, 0x165667b1) >>> 0)) >>> 0;
  h = (h ^ (h >>> 31)) >>> 0;
  h = Math.imul(h, 0x2545f491) >>> 0;
  return (h & 0xffff) / 65535;
}

/** Seed mixing for `(world seed, species)`. */
function speciesRng(seed: number, species: number): Rng {
  const mixed =
    (Math.imul(seed, 0x9e3779b1) ^ Math.imul(species + 1, 0xc2b2ae3d)) >>> 0;
  return new Rng(mixed);
}
