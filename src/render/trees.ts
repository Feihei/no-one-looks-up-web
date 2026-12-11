/**
 * The trees: procedural skeletons baked into instanced geometry.
 *
 * The Bevy build ships alpha-carded glTF trees, which read as flat paper from
 * the shoulders-up view — the view this game is about. The web build instead
 * grows a skeleton (`src/core/treeShape.ts`) and bakes it: the branches become
 * tapered tubes, and every leaf cluster of the skeleton becomes a few
 * alpha-masked cards (the leaf atlas of `leafTexture.ts`) hung on the twigs
 * they belong to.
 *
 * The cards are the point: an opaque blob reads as a boulder, while a card
 * with a ragged, cut-out edge reads as leaves, and the dusk sky shows through
 * the gaps between them.
 *
 * One bake per (species, variant) pair and many instances of it, so a forest
 * of a thousand trees costs a handful of draw calls. A tree's SHAPE must not
 * depend on where it stands, or the bake cache would miss on every block; the
 * bake seed is fixed and only the placement varies.
 */

import * as THREE from 'three';

import type { PlacedTree } from '../core/placement';
import { Rng } from '../core/rng';
import {
  type SeasonParams,
  SILHOUETTE_BASE_COLOR_SRGB,
  foliageTint,
  srgbToLinear,
} from '../core/season';
import { type Branch, type TreeSkeleton, crownHeight, crownWidth, growTree } from '../core/treeShape';
import { cellRect } from '../core/leafMask';
import { leafAtlas } from './leafTexture';

/** The sides of one branch tube. */
export const BRANCH_SIDES = 5;

/** The leaf cards one cluster is drawn with at full detail. */
const CARDS_PER_CLUSTER = 6;

/** The options a tree field is baked with. */
export interface TreeOptions {
  /**
   * The single cards one leaf cluster is drawn with.
   *
   * The leaf cards are the heaviest part of the city: a forest of a thousand
   * trees draws a few million triangles. A phone gets fewer cards per
   * cluster, which thins the crown instead of dropping the trees.
   */
  cardsPerCluster?: number;
}

/** How wide a card is, relative to the cluster's own radius. */
const CARD_SCALE = 1.0;

/** The foliage colour of a season, as a linear multiplier over the silhouette. */
export function foliageLinearColor(season: SeasonParams): THREE.Color {
  const tint = foliageTint(season);
  const linear = SILHOUETTE_BASE_COLOR_SRGB.map((c, i) => srgbToLinear(c) * tint[i]);
  const srgb = linear.map((c) =>
    c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055,
  );
  return new THREE.Color().setRGB(srgb[0], srgb[1], srgb[2], THREE.SRGBColorSpace);
}

/**
 * One cross-section of a branch tube: a centre, a radius, and the frame its
 * points are laid out in.
 *
 * The frame is what makes a chain of branches one tube. A tube that was built
 * per branch measured its frame from the branch's own axis, and the axis of
 * one branch is not the axis of the next: at a joint the two cross-sections
 * came out rotated against each other, and the sliver of sky between them
 * showed straight through the branch.
 */
interface TubeRing {
  /** The centre of the ring. */
  center: THREE.Vector3;
  /** The radius of the ring. */
  radius: number;
  /** The ring's first axis. */
  u: THREE.Vector3;
  /** The ring's second axis, perpendicular to the first. */
  w: THREE.Vector3;
}

/**
 * The frame of a tube's first ring.
 *
 * The reference is chosen so it is never parallel to the axis, which is the
 * whole reason the old per-branch frame had a seam: the reference flipped
 * between (0,1,0) and (1,0,0) as a branch tipped past vertical, and the
 * frame turned with it.
 */
function firstFrame(axis: THREE.Vector3): { u: THREE.Vector3; w: THREE.Vector3 } {
  const reference =
    Math.abs(axis.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, reference).normalize();
  const w = new THREE.Vector3().crossVectors(axis, u).normalize();
  return { u, w };
}

/**
 * The frame of the next ring: the current one, turned by the least rotation
 * that carries the old axis onto the new one.
 *
 * Carrying the frame is what keeps a chain watertight: every ring after the
 * first is the one before it, rotated a little, so the pentagons of two
 * branches that meet share their ring exactly.
 */
function carriedFrame(
  u: THREE.Vector3,
  w: THREE.Vector3,
  from: THREE.Vector3,
  to: THREE.Vector3,
): { u: THREE.Vector3; w: THREE.Vector3 } {
  const step = new THREE.Quaternion().setFromUnitVectors(from, to);
  return {
    u: u.clone().applyQuaternion(step),
    w: w.clone().applyQuaternion(step),
  };
}

/**
 * The rings of one branch chain, from its root to its tip.
 *
 * A chain's branches meet end to end, so the ring at a joint belongs to the
 * branch below it and the branch above it alike: it is listed once.
 */
function chainRings(chain: readonly Branch[]): TubeRing[] {
  const rings: TubeRing[] = [];
  const axes: THREE.Vector3[] = [];
  for (const branch of chain) {
    const start = new THREE.Vector3(...branch.start);
    const end = new THREE.Vector3(...branch.end);
    const delta = end.clone().sub(start);
    // A branch of no length has no axis of its own: it keeps the one before
    // it, so the ring stays finite instead of turning the whole bake into
    // NaNs.
    const axis =
      delta.length() < 1e-6
        ? axes.length
          ? axes[axes.length - 1].clone()
          : new THREE.Vector3(0, 1, 0)
        : delta.normalize();
    axes.push(axis);
    if (rings.length === 0) {
      rings.push({ center: start, radius: branch.radius, u: new THREE.Vector3(), w: new THREE.Vector3() });
    }
    rings.push({
      center: end,
      radius: branch.endRadius,
      u: new THREE.Vector3(),
      w: new THREE.Vector3(),
    });
  }

  // The frames: the first is measured, the rest are carried along the chain.
  const first = firstFrame(axes[0]);
  rings[0].u = first.u;
  rings[0].w = first.w;
  for (let index = 1; index < rings.length; index++) {
    // The last ring has no axis of its own: it is the tip of the last
    // branch, so it keeps the frame it was carried to.
    const from = axes[index - 1];
    const to = index < axes.length ? axes[index] : axes[index - 1];
    const carried = carriedFrame(rings[index - 1].u, rings[index - 1].w, from, to);
    rings[index].u = carried.u;
    rings[index].w = carried.w;
  }
  return rings;
}

/**
 * Lays one chain of branches out as a single tube.
 *
 * The branches of a chain are one limb, so they are drawn as one tube: the
 * ring at a joint is a single set of vertices that both of its branches
 * share. Drawn per branch, every joint was a seam.
 */
function pushChain(
  positions: number[],
  normals: number[],
  indices: number[],
  chain: readonly Branch[],
): void {
  const rings = chainRings(chain);
  const base = positions.length / 3;

  for (const ring of rings) {
    for (let side = 0; side < BRANCH_SIDES; side++) {
      const angle = (side / BRANCH_SIDES) * Math.PI * 2;
      const normal = ring.u
        .clone()
        .multiplyScalar(Math.cos(angle))
        .addScaledVector(ring.w, Math.sin(angle));
      positions.push(
        ring.center.x + normal.x * ring.radius,
        ring.center.y + normal.y * ring.radius,
        ring.center.z + normal.z * ring.radius,
      );
      normals.push(normal.x, normal.y, normal.z);
    }
  }

  for (let index = 0; index + 1 < rings.length; index++) {
    const from = base + index * BRANCH_SIDES;
    const to = from + BRANCH_SIDES;
    for (let side = 0; side < BRANCH_SIDES; side++) {
      const a = from + side;
      const b = from + ((side + 1) % BRANCH_SIDES);
      const c = to + side;
      const d = to + ((side + 1) % BRANCH_SIDES);
      // Wound counter-clockwise seen from outside the tube, so the trunk is
      // drawn where its normals point and not culled away from the camera.
      indices.push(a, b, c, b, d, c);
    }
  }
}

/**
 * The tube of one branch chain, on its own.
 *
 * Exported so the geometry can be checked by itself: a chain's tube is
 * watertight at every joint, and open only at its two ends.
 */
export function buildChainTube(chain: readonly Branch[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  pushChain(positions, normals, indices, chain);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The branches of a skeleton, grouped into the limbs they grow along.
 *
 * A limb is one run of segments from the root to a tip: the branches that
 * share a `limb` meet end to end, so they are one tube. Exported so the
 * geometry can be checked limb by limb.
 */
export function limbChains(skeleton: TreeSkeleton): Branch[][] {
  const chains = new Map<number, Branch[]>();
  for (const branch of skeleton.branches) {
    const chain = chains.get(branch.limb);
    if (chain) chain.push(branch);
    else chains.set(branch.limb, [branch]);
  }
  return [...chains.values()];
}

/**
 * Bakes the branches of a skeleton into one geometry.
 *
 * The branches of a chain are one limb, so a chain is one tube: a joint's
 * ring is shared by the two branches that meet there, and no seam opens
 * between them.
 *
 * `minRadius` is the LOD cut: the far tiers drop every twig below it, which is
 * most of the wood's triangle count and invisible at that distance.
 */
function bakeWood(skeleton: TreeSkeleton, minRadius = 0.004): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const chain of limbChains(skeleton)) {
    // Sub-millimetre twigs contribute nothing at any viewing distance. The
    // radius only shrinks along a chain, so the thin ones are at its tip.
    let usable = chain.length;
    while (usable > 0 && chain[usable - 1].radius < minRadius) usable--;
    if (usable === 0) continue;
    pushChain(positions, normals, indices, chain.slice(0, usable));
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/** One quad of a leaf card. */
function pushCard(
  positions: number[],
  normals: number[],
  uvs: number[],
  indices: number[],
  center: THREE.Vector3,
  u: THREE.Vector3,
  v: THREE.Vector3,
  halfU: number,
  halfV: number,
  normal: THREE.Vector3,
  uv0: [number, number],
  uv1: [number, number],
): void {
  const base = positions.length / 3;
  const corners: THREE.Vector3[] = [
    center.clone().addScaledVector(u, -halfU).addScaledVector(v, -halfV),
    center.clone().addScaledVector(u, halfU).addScaledVector(v, -halfV),
    center.clone().addScaledVector(u, halfU).addScaledVector(v, halfV),
    center.clone().addScaledVector(u, -halfU).addScaledVector(v, halfV),
  ];
  for (const corner of corners) {
    positions.push(corner.x, corner.y, corner.z);
    normals.push(normal.x, normal.y, normal.z);
  }
  uvs.push(uv0[0], uv0[1], uv1[0], uv0[1], uv1[0], uv1[1], uv0[0], uv1[1]);
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Bakes the foliage of a skeleton into alpha-masked cards.
 *
 * Every cluster of the skeleton becomes a few SINGLE cards lying near
 * horizontal, each carrying a twig of leaves (see `src/core/leafMask`). The
 * cards fan around the cluster on a flattened shell, and their long axis
 * follows the cluster's `outward` direction — the way the sprig grows out of
 * the twig — so a crown seen from below shows blade faces rather than a third
 * of the cards edge-on.
 *
 * This replaced a pair of randomly oriented crossed cards per sample. The
 * crossing guaranteed *something* faced the camera, but random orientation
 * meant half of it was always edge-on and the rest read as a solid disc, which
 * is why the crown looked like a ball of leaves.
 */
export function bakeLeaves(
  skeleton: TreeSkeleton,
  density: number,
  seed: number,
  cardsPerCluster: number,
  species: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  if (density <= 0) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('uv', new THREE.Float32BufferAttribute([], 2));
    return empty;
  }

  const random = new Rng(seed);
  // The density collapses the leaves toward the twigs, the way the Bevy
  // build's vertex shader collapses them.
  const collapse = Math.sqrt(density);
  const worldUp = new THREE.Vector3(0, 1, 0);
  // The golden angle spreads one cluster's cards without a visible ring.
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));

  skeleton.foliage.forEach((cluster) => {
    const center = new THREE.Vector3(...cluster.center);
    const outward = new THREE.Vector3(...cluster.outward);
    const size = cluster.radius * CARD_SCALE * collapse;
    const phase = random.f32() * Math.PI * 2;

    for (let card = 0; card < cardsPerCluster; card++) {
      // One spray of compound leaves: every card hangs from the same branch
      // tip (the cluster centre) and fans out in its own azimuth. Scattering
      // each card's centre around the cluster made the foliage read as
      // randomly rotated cards; a spray has a gathered base and a fan.
      //
      // The fan is rotated to the branch's own bearing, but the azimuths stay
      // evenly spaced: adding a constant vector to each tip would bunch the
      // fan on one side instead of rotating it.
      const horizontal = Math.hypot(outward.x, outward.z);
      const bearing = horizontal > 0.05 ? Math.atan2(outward.z, outward.x) : 0;
      const turn = bearing + phase + card * GOLDEN;
      const tip = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
      tip.y = 0.1;
      tip.normalize();

      // A tiny jitter gives the gathered knot thickness without scattering the
      // bases: every card's petiole edge still sits at the branch tip.
      const jitter = new THREE.Vector3(
        Math.cos(turn + 1.7),
        (random.f32() - 0.5) * 0.6,
        Math.sin(turn + 1.7),
      ).normalize();
      const attach = center
        .clone()
        .addScaledVector(jitter, cluster.radius * collapse * 0.12 * random.f32());

      // A frame whose normal starts vertical: the blade lies flat, then rolls
      // a little around its own long axis.
      let normal = worldUp.clone().addScaledVector(tip, -tip.y);
      if (normal.lengthSq() < 1e-6) normal.set(0, 0, 1);
      normal.normalize();
      let side = new THREE.Vector3().crossVectors(tip, normal).normalize();

      // Roll about the tip by a narrow bell (sigma 24 degrees): leaves droop
      // and tilt, but a blade in a vertical plane is invisible from below.
      const bell = (random.f32() + random.f32() + random.f32() - 1.5) * 2;
      const roll = bell * ((24 * Math.PI) / 180);
      side = side.clone().applyAxisAngle(tip, roll);
      normal = new THREE.Vector3().crossVectors(side, tip).normalize();

      // One of the species' four outlines, half mirrored: a crown that samples
      // a single mask on every card is a wallpaper repeat.
      const cell = cellRect(species, random.rangeInt(0, 3));
      const flip = random.bool(0.5);
      const u0 = flip ? cell[1] : cell[0];
      const u1 = flip ? cell[0] : cell[1];

      const halfV = size * random.range(0.8, 1.15) * 0.5;
      // The sprig cells are square, so the card keeps the mask's proportions.
      const halfU = halfV;
      // The card grows outward from the tip: its -tip edge is the cell's
      // bottom (the petiole base), its +tip edge the cell's top (the leaf
      // tips). The UV order carries that: `pushCard` puts uv0 on -v.
      const at = attach.clone().addScaledVector(tip, halfV);
      pushCard(
        positions,
        normals,
        uvs,
        indices,
        at,
        side,
        tip,
        halfU,
        halfV,
        normal,
        [u0, cell[3]],
        [u1, cell[2]],
      );
    }
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * One LOD tier: how much of the tree survives at a distance.
 *
 * Foliage dominates the triangle count, so the tiers differ mostly in how many
 * leaf cards survive. A dusk silhouette is a flat dark shape, so dropping
 * cards and twigs costs little visually while cutting the frame cost of the
 * far field sharply.
 */
interface TierSpec {
  /** Branches thinner than this (m) are dropped from the wood. */
  minBranchRadius: number;
  /** Keep every nth cluster. */
  clusterStride: number;
  /** Fatten the survivors so the crown still fills its silhouette. */
  clusterScale: number;
  /** Distance at which this tier hands over to the next (m). */
  distance: number;
}

/**
 * Near / mid / far. One tree's cards are a few thousand triangles, and the
 * whole world holds nearly a thousand trees, so drawing them all at full detail
 * submits millions of triangles for crowns that are a smudge.
 */
const TIERS: readonly TierSpec[] = [
  { minBranchRadius: 0.004, clusterStride: 1, clusterScale: 1, distance: 25 },
  { minBranchRadius: 0.06, clusterStride: 1, clusterScale: 1.12, distance: 110 },
  { minBranchRadius: 0.12, clusterStride: 2, clusterScale: 1.3, distance: 260 },
];

/** Cards per cluster at one tier, from the quality tier's base count. */
function cardsForTier(base: number, tier: number): number {
  if (tier === 0) return base;
  if (tier === 1) return Math.max(2, Math.round(base * 0.75));
  return 2;
}

/**
 * Distance slack (m) before a tree changes tier.
 *
 * Without it, a tree standing exactly on a tier boundary would flip between
 * two card counts every frame as the player breathes, and the crown would
 * visibly pulse. Walking past costs one switch, not a flicker.
 */
const TIER_HYSTERESIS = 4;

/** One baked tree: the wood geometry and the leaf cards hanging on it. */
interface BakedTree {
  skeleton: TreeSkeleton;
  /** Wood geometry per tier, the thin twigs already dropped. */
  woods: THREE.BufferGeometry[];
  /** The crown's height and width, for scaling the instance. */
  height: number;
  width: number;
}

/** Grows and bakes one variant of one species. */
function bakeTree(species: number, variant: number): BakedTree {
  const skeleton = growTree(0x48454144, species, variant);
  return {
    skeleton,
    woods: TIERS.map((spec) => bakeWood(skeleton, spec.minBranchRadius)),
    height: Math.max(crownHeight(skeleton), 0.5),
    width: Math.max(crownWidth(skeleton), 0.5),
  };
}

/** The foliage of one tier: a subset of the clusters, fattened. */
function lodSkeleton(base: TreeSkeleton, tier: number): TreeSkeleton {
  const spec = TIERS[tier];
  if (spec.clusterStride <= 1 && spec.clusterScale === 1) return base;
  const foliage = base.foliage
    .filter((_, index) => index % spec.clusterStride === 0)
    .map((cluster) => ({ ...cluster, radius: cluster.radius * spec.clusterScale }));
  return { ...base, foliage };
}

/** One tier's pair of instanced meshes. */
interface TierMeshes {
  wood: THREE.InstancedMesh;
  leaves: THREE.InstancedMesh;
}

/** One instanced mesh group: the trees of one (species, variant) pair. */
interface TreeBatch {
  baked: BakedTree;
  species: number;
  variant: number;
  trees: PlacedTree[];
  tiers: TierMeshes[];
}

/** The bake seed of one batch's leaf cards; stable across seasons. */
function leafSeed(species: number, variant: number): number {
  return 0x1eaf0000 + species * 97 + variant;
}

/**
 * How long one `update()` may spend rebaking leaves, in milliseconds.
 *
 * One (species, variant) batch takes 1–3 ms on a desktop, so a swap of the
 * whole world is spread over a dozen frames instead of landing as a single
 * 25 ms stall. The budget is checked after each batch, so progress never
 * stalls on a slow machine.
 */
const REBAKE_BUDGET_MS = 3.0;

/** The trees of one world, baked and instanced. */
export class TreeField {
  private readonly group = new THREE.Group();
  private readonly batches: TreeBatch[] = [];
  private readonly leafMaterial: THREE.MeshBasicMaterial;
  private readonly woodMaterial: THREE.MeshBasicMaterial;
  /** The cards one leaf cluster is drawn with at full detail. */
  private readonly cardsPerCluster: number;
  /** The leaf density in force; winter hides every crown. */
  private leafDensity: number;
  /** Leaf geometry already baked, keyed by (batch, density, tier). */
  private readonly leafCache = new Map<string, THREE.BufferGeometry>();
  /** The leaves still to rebake for the current swap. */
  private pending: { batch: TreeBatch; density: number; swap: number; tier: number }[] = [];
  /** Bumped on every swap, so a queued bake from an older swap is dropped. */
  private swap = 0;
  /** The tier each tree is currently drawn at, for the hysteresis band. */
  private readonly tierOf = new WeakMap<PlacedTree, number>();

  // Per-frame scratch: the walk must not allocate.
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly sphere = new THREE.Sphere();
  private readonly frustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();

  constructor(trees: readonly PlacedTree[], season: SeasonParams, options: TreeOptions = {}) {
    this.group.name = 'trees';
    this.cardsPerCluster = options.cardsPerCluster ?? CARDS_PER_CLUSTER;
    this.leafDensity = season.leafDensity;

    this.woodMaterial = new THREE.MeshBasicMaterial({
      // The branches are part of the same silhouette as the leaves: the crown
      // has to read as one dark shape against the dusk sky.
      color: 0x0a0806,
    });
    // The leaves are a silhouette, not a lit surface: the crown is a shape
    // against the dusk sky, so it is drawn unlit and tinted by the season.
    //
    // A hard alpha cut, not alpha-to-coverage. A2C reads better in isolation
    // (soft, see-through foliage), but the resolve derives each pixel's aerial
    // haze from its depth, and at a partially covered contour the depth is the
    // far plane — so every leaf picks up a rim of clear-sky colour, gold when
    // the sun side is gold. A hard cut keeps the silhouette black.
    this.leafMaterial = new THREE.MeshBasicMaterial({
      color: foliageLinearColor(season),
      map: leafAtlas(),
      alphaToCoverage: false,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
    });

    // Group the trees by their baked variant, so each group shares geometry.
    const groups = new Map<string, { species: number; variant: number; trees: PlacedTree[] }>();
    trees.forEach((tree) => {
      const species = tree.species;
      const variant = tree.variant;
      const key = `${species}:${variant}`;
      const entry = groups.get(key);
      if (entry) entry.trees.push(tree);
      else groups.set(key, { species, variant, trees: [tree] });
    });

    for (const { species, variant, trees: batch } of groups.values()) {
      const baked = bakeTree(species, variant);
      const tiers: TierMeshes[] = TIERS.map((_, tier) => {
        const wood = new THREE.InstancedMesh(baked.woods[tier], this.woodMaterial, batch.length);
        wood.name = `wood_${species}_${variant}_${tier}`;
        // Culling is per instance in `update()`; three's own bounds would treat
        // a tier's whole world as one lump and never cull it.
        wood.frustumCulled = false;
        wood.count = 0;
        const leaves = new THREE.InstancedMesh(
          this.leafGeometry(baked.skeleton, species, variant, season.leafDensity, tier),
          this.leafMaterial,
          batch.length,
        );
        leaves.name = `leaves_${species}_${variant}_${tier}`;
        leaves.frustumCulled = false;
        leaves.count = 0;
        leaves.visible = season.leafDensity > 0;
        return { wood, leaves };
      });
      this.batches.push({ baked, species, variant, trees: batch, tiers });
      for (const tier of tiers) this.group.add(tier.wood, tier.leaves);
    }
  }

  /** The group holding every tree. */
  get object(): THREE.Group {
    return this.group;
  }

  /**
   * Swaps the season.
   *
   * The tint is a material uniform and lands immediately. The leaf geometry is
   * the expensive half (each batch is a few thousand cards of a fresh skeleton),
   * so it is queued: `update()` bakes a few batches per frame out of a small
   * time budget. The player sees the new tint at once and the crowns thinning
   * over the next frames, instead of one 25 ms freeze.
   *
   * The density, not the season name, decides the geometry: two seasons that
   * collapse the crown the same way share one bake, and the cache makes
   * swapping back and forth free.
   */
  setSeason(season: SeasonParams): void {
    this.swap++;
    this.leafMaterial.color.copy(foliageLinearColor(season));
    this.leafMaterial.needsUpdate = true;
    const density = season.leafDensity;
    this.leafDensity = density;
    const swap = this.swap;
    const pending: { batch: TreeBatch; density: number; swap: number; tier: number }[] = [];
    this.batches.forEach((batch) => {
      batch.tiers.forEach((tier, index) => {
        // Winter wants no cards at all: hide them now and skip the bake.
        if (density <= 0) {
          tier.leaves.visible = false;
          return;
        }
        const cached = this.leafCache.get(this.cacheKey(batch, density, index));
        if (cached) {
          this.applyLeafGeometry(tier.leaves, cached);
          return;
        }
        // No bake for this density yet. The old crown stays on screen (the tint
        // already changed) until its batch is rebaked: a few frames of the old
        // density is far less visible than a crown vanishing and growing back.
        pending.push({ batch, density, swap, tier: index });
      });
    });
    this.pending = pending;
  }

  /**
   * Advances a pending season swap, then places every visible tree.
   *
   * The placement half is the per-instance LOD: each tree is frustum-tested
   * against its own crown sphere, assigned a distance tier and written into
   * that tier's instance buffer. The whole world holds nearly a thousand trees
   * at a few thousand triangles each, so drawing them all at full detail
   * submits millions of triangles for crowns a few pixels wide.
   *
   * Call once per frame from the game loop, after the camera has moved.
   */
  update(camera: THREE.PerspectiveCamera): void {
    this.rebake();
    camera.updateMatrixWorld();
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    const eye = camera.position;
    const maxDistance = TIERS[TIERS.length - 1].distance;

    for (const batch of this.batches) {
      const counts = [0, 0, 0];
      for (const tree of batch.trees) {
        const distance = Math.hypot(tree.x - eye.x, tree.z - eye.z);
        if (distance > maxDistance) continue;
        // The crown's own volume, not a point: a narrow sphere culls a tree
        // whose trunk is just off screen but whose canopy fills the corner.
        this.sphere.center.set(tree.x, tree.height * 0.5, tree.z);
        this.sphere.radius = Math.max(tree.height * 0.55, tree.radius);
        if (!this.frustum.intersectsSphere(this.sphere)) continue;

        const tier = this.tierFor(tree, distance);
        const size = tree.height / batch.baked.height;
        this.position.set(tree.x, 0, tree.z);
        this.scale.set(size, size, size);
        this.matrix.compose(this.position, this.quaternion, this.scale);
        const slot = counts[tier]++;
        batch.tiers[tier].wood.setMatrixAt(slot, this.matrix);
        batch.tiers[tier].leaves.setMatrixAt(slot, this.matrix);
      }
      batch.tiers.forEach((tier, index) => {
        tier.wood.count = counts[index];
        tier.leaves.count = counts[index];
        tier.wood.visible = counts[index] > 0;
        tier.leaves.visible = counts[index] > 0 && this.leafDensity > 0;
        tier.wood.instanceMatrix.needsUpdate = true;
        tier.leaves.instanceMatrix.needsUpdate = true;
      });
    }
  }

  /** Whether a season swap is still baking its leaf geometry. */
  get rebaking(): boolean {
    return this.pending.length > 0;
  }

  /** The tier a tree should use, with a band around each boundary. */
  private tierFor(tree: PlacedTree, distance: number): number {
    const previous = this.tierOf.get(tree);
    let tier: number;
    if (previous === undefined) {
      tier = distance < TIERS[0].distance ? 0 : distance < TIERS[1].distance ? 1 : 2;
    } else {
      tier = previous;
      if (tier < 2 && distance > TIERS[tier].distance + TIER_HYSTERESIS) tier++;
      else if (tier > 0 && distance < TIERS[tier - 1].distance - TIER_HYSTERESIS) tier--;
    }
    this.tierOf.set(tree, tier);
    return tier;
  }

  /** Swaps one tier's leaf geometry. */
  private applyLeafGeometry(mesh: THREE.InstancedMesh, geometry: THREE.BufferGeometry): void {
    mesh.geometry = geometry;
    mesh.visible = this.leafDensity > 0;
  }

  /** Bakes any queued leaf geometry, a few batches per frame. */
  private rebake(): void {
    if (this.pending.length === 0) return;
    const deadline = performance.now() + REBAKE_BUDGET_MS;
    while (this.pending.length > 0) {
      const next = this.pending[0];
      this.pending.shift();
      // A newer swap landed while this one was queued: its density is the one
      // the player asked for, so the stale batch is dropped, not applied.
      if (next.swap !== this.swap) continue;
      const geometry = this.leafGeometry(
        next.batch.baked.skeleton,
        next.batch.species,
        next.batch.variant,
        next.density,
        next.tier,
      );
      this.applyLeafGeometry(next.batch.tiers[next.tier].leaves, geometry);
      if (performance.now() >= deadline) break;
    }
  }

  /** The cache key of one batch's leaves at one density and tier. */
  private cacheKey(batch: TreeBatch, density: number, tier: number): string {
    return `${batch.species}:${batch.variant}:${density}:${tier}`;
  }

  /** The leaf geometry of one batch at one density and tier, baked once. */
  private leafGeometry(
    skeleton: TreeSkeleton,
    species: number,
    variant: number,
    density: number,
    tier: number,
  ): THREE.BufferGeometry {
    const key = `${species}:${variant}:${density}:${tier}`;
    const cached = this.leafCache.get(key);
    if (cached) return cached;
    const geometry = bakeLeaves(
      lodSkeleton(skeleton, tier),
      density,
      leafSeed(species, variant),
      cardsForTier(this.cardsPerCluster, tier),
      species,
    );
    this.leafCache.set(key, geometry);
    return geometry;
  }
}
