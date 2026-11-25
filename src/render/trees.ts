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
import { leafAtlas } from './leafTexture';

/** How many shape variants each species has. */
const VARIANTS = 4;

/** The sides of one branch tube. */
const BRANCH_SIDES = 5;

/** The crossed cards one leaf cluster is drawn with. */
const CARDS_PER_CLUSTER = 6;

/** The options a tree field is baked with. */
export interface TreeOptions {
  /**
   * The crossed cards one leaf cluster is drawn with.
   *
   * The leaf cards are the heaviest part of the city: a forest of a thousand
   * trees draws a few million triangles. A phone gets fewer cards per
   * cluster, which thins the crown instead of dropping the trees.
   */
  cardsPerCluster?: number;
}

/** How wide a card is, relative to the cluster's own radius. */
const CARD_SCALE = 1.0;

/**
 * The species a tree is drawn as.
 *
 * The street trees are mostly street trees, with a few aspens and broadleaves
 * mixed in so a street does not read as one species repeated; the forest
 * blocks take all three.
 */
function speciesOf(tree: PlacedTree, index: number): number {
  const hash =
    (Math.imul(Math.round(tree.x * 73856093) ^ Math.round(tree.z * 19349663) ^ index, 0x9e3779b9) >>> 0);
  const pick = hash % 100;
  if (tree.forest) return pick % 3;
  if (pick < 15) return 0;
  if (pick < 35) return 2;
  return 1;
}

/** The variant of the species a tree is drawn as. */
function variantOf(tree: PlacedTree, index: number): number {
  const hash =
    (Math.imul(Math.round(tree.z * 83492791) ^ Math.round(tree.x * 29838417) ^ index, 0x85ebca6b) >>> 0);
  return hash % VARIANTS;
}

/** The foliage colour of a season, as a linear multiplier over the silhouette. */
export function foliageLinearColor(season: SeasonParams): THREE.Color {
  const tint = foliageTint(season);
  const linear = SILHOUETTE_BASE_COLOR_SRGB.map((c, i) => srgbToLinear(c) * tint[i]);
  const srgb = linear.map((c) =>
    c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055,
  );
  return new THREE.Color().setRGB(srgb[0], srgb[1], srgb[2], THREE.SRGBColorSpace);
}

/** A tapered tube from `branch.start` to `branch.end`. */
function pushBranch(
  positions: number[],
  normals: number[],
  indices: number[],
  branch: Branch,
): void {
  const start = new THREE.Vector3(...branch.start);
  const end = new THREE.Vector3(...branch.end);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length < 1e-3) return;

  const dir = delta.clone().divideScalar(length);
  // A reference vector that is not parallel to the tube's axis.
  const reference = Math.abs(dir.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(dir, reference).normalize();
  const w = new THREE.Vector3().crossVectors(dir, u).normalize();

  const base = positions.length / 3;
  const rings: [THREE.Vector3, number][] = [
    [start, branch.radius],
    [end, branch.endRadius],
  ];
  for (const [center, radius] of rings) {
    for (let side = 0; side < BRANCH_SIDES; side++) {
      const angle = (side / BRANCH_SIDES) * Math.PI * 2;
      const normal = u
        .clone()
        .multiplyScalar(Math.cos(angle))
        .addScaledVector(w, Math.sin(angle));
      positions.push(
        center.x + normal.x * radius,
        center.y + normal.y * radius,
        center.z + normal.z * radius,
      );
      normals.push(normal.x, normal.y, normal.z);
    }
  }
  for (let side = 0; side < BRANCH_SIDES; side++) {
    const a = base + side;
    const b = base + ((side + 1) % BRANCH_SIDES);
    const c = base + BRANCH_SIDES + side;
    const d = base + BRANCH_SIDES + ((side + 1) % BRANCH_SIDES);
    // Wound counter-clockwise seen from outside the tube, so the trunk is
    // drawn where its normals point and not culled away from the camera.
    indices.push(a, b, c, b, d, c);
  }
}

/** Bakes the branches of a skeleton into one geometry. */
function bakeWood(skeleton: TreeSkeleton): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const branch of skeleton.branches) {
    // Sub-millimetre twigs contribute nothing at any viewing distance.
    if (branch.radius < 0.004) continue;
    pushBranch(positions, normals, indices, branch);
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
  half: number,
  normal: THREE.Vector3,
  uv0: [number, number],
  uv1: [number, number],
): void {
  const base = positions.length / 3;
  const corners: THREE.Vector3[] = [
    center.clone().addScaledVector(u, -half).addScaledVector(v, -half),
    center.clone().addScaledVector(u, half).addScaledVector(v, -half),
    center.clone().addScaledVector(u, half).addScaledVector(v, half),
    center.clone().addScaledVector(u, -half).addScaledVector(v, half),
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
 * Every cluster of the skeleton becomes a few crossed cards: the crossing
 * keeps the leaf visible from any direction, which matters because the game
 * is played looking up at the crown from below.
 */
function bakeLeaves(
  skeleton: TreeSkeleton,
  density: number,
  seed: number,
  cardsPerCluster: number,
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

  skeleton.foliage.forEach((cluster) => {
    const center = new THREE.Vector3(...cluster.center);
    const size = cluster.radius * CARD_SCALE * collapse;
    for (let card = 0; card < cardsPerCluster; card++) {
      // A random frame for the crossed pair.
      const axis = new THREE.Vector3(
        random.range(-1, 1),
        random.range(-1, 1),
        random.range(-1, 1),
      );
      if (axis.lengthSq() < 1e-6) axis.set(0, 1, 0);
      axis.normalize();
      const u = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 1, 0));
      if (u.lengthSq() < 1e-6) u.set(1, 0, 0);
      u.normalize();
      const v = new THREE.Vector3().crossVectors(axis, u).normalize();

      // The card hangs a little off the twig it belongs to.
      const offset = new THREE.Vector3(
        random.range(-1, 1),
        random.range(-1, 1),
        random.range(-1, 1),
      )
        .normalize()
        .multiplyScalar(random.f32() * cluster.radius * 0.45 * collapse);
      const at = center.clone().add(offset);

      // One cell of the 2x2 atlas, flipped at random so the cards differ.
      const cell = random.rangeInt(0, 3);
      const col = cell % 2;
      const row = Math.floor(cell / 2);
      const flip = random.bool(0.5);
      const u0 = col * 0.5 + (flip ? 0.498 : 0.002);
      const v0 = row * 0.5 + 0.002;
      const u1 = col * 0.5 + (flip ? 0.002 : 0.498);
      const v1 = row * 0.5 + 0.498;

      const half = size * random.range(0.7, 1.05) * 0.5;
      pushCard(
        positions,
        normals,
        uvs,
        indices,
        at,
        u,
        v,
        half,
        new THREE.Vector3().crossVectors(u, v).normalize(),
        [u0, v0],
        [u1, v1],
      );
      pushCard(
        positions,
        normals,
        uvs,
        indices,
        at,
        v,
        u,
        half,
        axis,
        [u0, v0],
        [u1, v1],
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

/** One baked tree: the wood geometry and the leaf cards hanging on it. */
interface BakedTree {
  skeleton: TreeSkeleton;
  wood: THREE.BufferGeometry;
  /** The crown's height and width, for scaling the instance. */
  height: number;
  width: number;
}

/** Grows and bakes one variant of one species. */
function bakeTree(species: number, variant: number): BakedTree {
  const skeleton = growTree(0x48454144, species, variant);
  return {
    skeleton,
    wood: bakeWood(skeleton),
    height: Math.max(crownHeight(skeleton), 0.5),
    width: Math.max(crownWidth(skeleton), 0.5),
  };
}

/** One instanced mesh group: the trees of one (species, variant) pair. */
interface TreeBatch {
  baked: BakedTree;
  species: number;
  variant: number;
  trees: PlacedTree[];
  wood: THREE.InstancedMesh;
  leaves: THREE.InstancedMesh;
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
  /** The crossed cards one leaf cluster is drawn with. */
  private readonly cardsPerCluster: number;
  /** Leaf geometry already baked, keyed by (batch, density): a swap back is free. */
  private readonly leafCache = new Map<string, THREE.BufferGeometry>();
  /** The batches whose leaves still have to be rebaked for the current swap. */
  private pending: { batch: TreeBatch; density: number; swap: number }[] = [];
  /** Bumped on every swap, so a queued batch from an older swap can be dropped. */
  private swap = 0;

  constructor(trees: readonly PlacedTree[], season: SeasonParams, options: TreeOptions = {}) {
    this.group.name = 'trees';
    this.cardsPerCluster = options.cardsPerCluster ?? CARDS_PER_CLUSTER;

    this.woodMaterial = new THREE.MeshBasicMaterial({
      // The branches are part of the same silhouette as the leaves: the crown
      // has to read as one dark shape against the dusk sky.
      color: 0x0a0806,
    });
    // The leaves are a silhouette, not a lit surface: the crown is a shape
    // against the dusk sky, so it is drawn unlit and tinted by the season.
    this.leafMaterial = new THREE.MeshBasicMaterial({
      color: foliageLinearColor(season),
      map: leafAtlas(),
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
    });

    // Group the trees by their baked variant, so each group is one draw call.
    const groups = new Map<string, { species: number; variant: number; trees: PlacedTree[] }>();
    trees.forEach((tree, index) => {
      const species = speciesOf(tree, index);
      const variant = variantOf(tree, index);
      const key = `${species}:${variant}`;
      const entry = groups.get(key);
      if (entry) entry.trees.push(tree);
      else groups.set(key, { species, variant, trees: [tree] });
    });

    for (const { species, variant, trees: batch } of groups.values()) {
      const baked = bakeTree(species, variant);
      const wood = new THREE.InstancedMesh(baked.wood, this.woodMaterial, batch.length);
      wood.name = `wood_${species}_${variant}`;
      const leaves = new THREE.InstancedMesh(
        this.leafGeometry(baked.skeleton, species, variant, season.leafDensity),
        this.leafMaterial,
        batch.length,
      );
      leaves.name = `leaves_${species}_${variant}`;
      leaves.visible = season.leafDensity > 0;

      this.batches.push({ baked, species, variant, trees: batch, wood, leaves });
      this.group.add(wood, leaves);
      this.writeBatch(this.batches[this.batches.length - 1]);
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
    const swap = this.swap;
    this.batches.forEach((batch) => {
      // Winter wants no cards at all: hide them now and skip the bake.
      if (density <= 0) {
        batch.leaves.visible = false;
        return;
      }
      const cached = this.leafCache.get(this.cacheKey(batch, density));
      if (cached) {
        this.applyLeafGeometry(batch, cached);
        return;
      }
      // No bake for this density yet. The old crown stays on screen (the tint
      // already changed) until its batch is rebaked: a few frames of the old
      // density is far less visible than a crown vanishing and growing back.
    });
    this.pending = this.batches
      .filter((batch) => density > 0 && !this.leafCache.has(this.cacheKey(batch, density)))
      .map((batch) => ({ batch, density, swap }));
  }

  /**
   * Advances a pending season swap by one frame's worth of baking.
   *
   * Call once per frame from the game loop. It does nothing unless a swap is
   * still in flight, and it stops after `REBAKE_BUDGET_MS` so the frame that
   * carries a rebake stays close to the steady-state frame time.
   */
  update(): void {
    if (this.pending.length === 0) return;
    const deadline = performance.now() + REBAKE_BUDGET_MS;
    while (this.pending.length > 0) {
      const next = this.pending[0];
      this.pending.shift();
      // A newer swap landed while this one was queued: its density is the one
      // the player asked for, so the stale batch is dropped, not applied.
      if (next.swap !== this.swap) continue;
      this.applyLeafGeometry(
        next.batch,
        this.leafGeometry(
          next.batch.baked.skeleton,
          next.batch.species,
          next.batch.variant,
          next.density,
        ),
      );
      // The instance matrices do not depend on the season (the bake already
      // collapsed to this density), so they are untouched here.
      if (performance.now() >= deadline) break;
    }
  }

  /** Whether a season swap is still baking its leaf geometry. */
  get rebaking(): boolean {
    return this.pending.length > 0;
  }

  /** Swaps one batch's leaf geometry and re-fits its instance bounds. */
  private applyLeafGeometry(batch: TreeBatch, geometry: THREE.BufferGeometry): void {
    batch.leaves.geometry = geometry;
    batch.leaves.visible = true;
    // The instance bounding sphere is derived from the geometry's, so an
    // unrefitted batch would be culled against last season's crown.
    batch.leaves.computeBoundingSphere();
  }

  /** The cache key of one batch's leaves at one density. */
  private cacheKey(batch: TreeBatch, density: number): string {
    return `${batch.species}:${batch.variant}:${density}`;
  }

  /** The leaf geometry of one batch at one density, baked once. */
  private leafGeometry(
    skeleton: TreeSkeleton,
    species: number,
    variant: number,
    density: number,
  ): THREE.BufferGeometry {
    const key = `${species}:${variant}:${density}`;
    const cached = this.leafCache.get(key);
    if (cached) return cached;
    const geometry = bakeLeaves(
      skeleton,
      density,
      leafSeed(species, variant),
      this.cardsPerCluster,
    );
    this.leafCache.set(key, geometry);
    return geometry;
  }

  /**
   * Writes one batch's instance matrices.
   *
   * The instance is scaled to the tree's own size: the bake is one shape,
   * the placement decides how big this one is.
   */
  private writeBatch(batch: TreeBatch): void {
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();

    batch.trees.forEach((tree, index) => {
      const up = tree.height / batch.baked.height;
      const across = (tree.radius * 2) / batch.baked.width;
      position.set(tree.x, 0, tree.z);
      scale.set(across, up, across);
      matrix.compose(position, quaternion, scale);
      batch.wood.setMatrixAt(index, matrix);
      batch.leaves.setMatrixAt(index, matrix);
    });

    batch.wood.instanceMatrix.needsUpdate = true;
    batch.leaves.instanceMatrix.needsUpdate = true;
    batch.wood.computeBoundingSphere();
    batch.leaves.computeBoundingSphere();
  }
}
