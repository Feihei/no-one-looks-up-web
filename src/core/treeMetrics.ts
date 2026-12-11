/**
 * Crown silhouette metrics: how finely a tree cuts the sky.
 *
 * The design goal (ADR-0001) is a crown that reads as leaves against the dusk
 * sky, not as a solid ball. "Looks better" is not a measurement, so this module
 * rasterises the baked cards and the branch tubes into an orthographic view and
 * reports the numbers the art is tuned against:
 *
 * - `opening`: the fraction of the crown's projected rectangle no geometry
 *   covers. Comparable to the Rust `tree_stats` opening rate.
 * - `holeBins`: the areas of the sky patches fully enclosed by the silhouette,
 *   binned by equivalent diameter (5 / 20 / 50 cm). A coarse crown produces a
 *   few big holes; a leafy one produces many leaf-sized ones. This is the
 *   metric that separates "lacy" from "one big gap".
 *
 * Everything is pure data: cards are flat position/uv arrays and the mask is a
 * coverage buffer, so the metrics run headless in a test or a tool. `src/core`
 * must not import three.js, which is why the geometry crosses the boundary as
 * plain arrays.
 */

import type { Mask } from './leafMask';

/** The leaf-card geometry, as the baker's own vertex arrays. */
export interface LeafGeometryData {
  /** Flat xyz. */
  positions: ArrayLike<number>;
  /** Flat uv, in atlas space. */
  uvs: ArrayLike<number>;
  /** Flat triangle indices. */
  indices: ArrayLike<number>;
}

/** One branch segment: a tapered tube approximated by its root radius. */
export interface WoodSegment {
  start: readonly [number, number, number];
  end: readonly [number, number, number];
  radius: number;
}

/** Where the sky patches are, by equivalent diameter. */
export interface HoleBins {
  /** Diameter below 5 cm. */
  small: number;
  /** 5 cm to 20 cm. */
  medium: number;
  /** 20 cm to 50 cm. */
  large: number;
  /** 50 cm and up. */
  huge: number;
}

/** What one view of one crown measures. */
export interface CrownMetrics {
  /** Raster width in pixels. */
  width: number;
  /** Raster height in pixels. */
  height: number;
  /** Raster scale (pixels per metre). */
  pxPerMeter: number;
  /** Fraction of the projected leaf rectangle that geometry covers. */
  covered: number;
  /** 1 - covered. */
  opening: number;
  /** Fraction of the rectangle the sky reaches from the border (outer gaps). */
  background: number;
  /** Number of sky components fully enclosed by the silhouette. */
  holes: number;
  /** Area of those components, as a fraction of the rectangle. */
  holeArea: number;
  /** Enclosed-hole area split by equivalent diameter. */
  holeBins: HoleBins;
  /** Median equivalent diameter of the enclosed holes (m, 0 when none). */
  medianHoleDiameter: number;
  /** The coverage raster: 1 = silhouette. Row-major, `width * height`. */
  raster: Uint8Array;
}

/** Options for one crown measurement. */
export interface CrownOptions {
  /** Camera elevation above the horizon: 0 = side view, 60 = the game's limit. */
  elevationDeg: number;
  /** Raster width in pixels (the height follows the crown's aspect). */
  widthPx?: number;
  /** Alpha test cutoff, matching the material's `alphaTest`. */
  alphaCutoff?: number;
}

/** A projected point: screen position and source uv. */
interface Projected {
  x: number;
  y: number;
  u: number;
  v: number;
  depth: number;
}

/** Projection basis for an elevation angle, in metres. */
function projectionBasis(elevationDeg: number): { cos: number; sin: number } {
  const radians = (elevationDeg * Math.PI) / 180;
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

/**
 * The sky components: flood the border through uncovered pixels, then collect
 * whatever uncovered pixels remain. Those are the holes the eye reads as "the
 * crown has gaps in it" rather than "the crown ends here".
 */
function analyse(
  covered: Uint8Array,
  width: number,
  height: number,
  pxPerMeter: number,
): Pick<CrownMetrics, 'background' | 'holes' | 'holeArea' | 'holeBins' | 'medianHoleDiameter'> {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const push = (index: number): void => {
    if (covered[index] || visited[index]) return;
    visited[index] = 1;
    queue[tail++] = index;
  };

  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }

  let background = 0;
  while (head < tail) {
    const index = queue[head++];
    background++;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) push(index - 1);
    if (x + 1 < width) push(index + 1);
    if (y > 0) push(index - width);
    if (y + 1 < height) push(index + width);
  }

  const pixelArea = 1 / (pxPerMeter * pxPerMeter);
  const diameters: number[] = [];
  const bins: HoleBins = { small: 0, medium: 0, large: 0, huge: 0 };
  let holes = 0;
  let holePixels = 0;

  for (let seed = 0; seed < total; seed++) {
    if (covered[seed] || visited[seed]) continue;
    holes++;
    let area = 0;
    head = 0;
    tail = 0;
    visited[seed] = 1;
    queue[tail++] = seed;
    while (head < tail) {
      const index = queue[head++];
      area++;
      const x = index % width;
      const y = (index - x) / width;
      if (x > 0) push(index - 1);
      if (x + 1 < width) push(index + 1);
      if (y > 0) push(index - width);
      if (y + 1 < height) push(index + width);
    }
    holePixels += area;
    const squareMetres = area * pixelArea;
    const diameter = 2 * Math.sqrt(squareMetres / Math.PI);
    diameters.push(diameter);
    if (diameter < 0.05) bins.small += squareMetres;
    else if (diameter < 0.2) bins.medium += squareMetres;
    else if (diameter < 0.5) bins.large += squareMetres;
    else bins.huge += squareMetres;
  }

  diameters.sort((left, right) => left - right);
  const median =
    diameters.length === 0
      ? 0
      : diameters.length % 2 === 1
        ? diameters[(diameters.length - 1) / 2]
        : (diameters[diameters.length / 2 - 1] + diameters[diameters.length / 2]) * 0.5;

  return {
    background: background / total,
    holes,
    holeArea: holePixels / total,
    holeBins: bins,
    medianHoleDiameter: median,
  };
}

/** Stamps a filled disc into the coverage grid. */
function stampDisc(
  covered: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
): void {
  const r = Math.max(radius, 0.55);
  const fromX = Math.max(0, Math.floor(cx - r - 0.5));
  const toX = Math.min(width - 1, Math.ceil(cx + r - 0.5));
  const fromY = Math.max(0, Math.floor(cy - r - 0.5));
  const toY = Math.min(height - 1, Math.ceil(cy + r - 0.5));
  const limit = r * r;
  for (let y = fromY; y <= toY; y++) {
    for (let x = fromX; x <= toX; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= limit) covered[y * width + x] = 1;
    }
  }
}

/**
 * Rasterises one crown and measures it.
 *
 * Cards are drawn first, then the branch tubes on top: the union is what the
 * eye sees from that elevation, and the depth order never matters for a binary
 * coverage map.
 */
export function crownMetrics(
  leaves: LeafGeometryData,
  wood: readonly WoodSegment[],
  mask: Mask,
  options: CrownOptions,
): CrownMetrics {
  const widthPx = options.widthPx ?? 480;
  const cutoff = (options.alphaCutoff ?? 0.4) * 255;
  const basis = projectionBasis(options.elevationDeg);

  // Pass 1: project the leaf vertices and find the crown's rectangle. The
  // rectangle is the LEAVES' extent, not the whole tree's: the crown is what
  // the player judges, and including the bare trunk would flatter the number.
  const count = leaves.positions.length / 3;
  const projected: Projected[] = new Array(count);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < count; index++) {
    const x = leaves.positions[index * 3];
    const y = leaves.positions[index * 3 + 1];
    const z = leaves.positions[index * 3 + 2];
    const sy = y * basis.cos - z * basis.sin;
    const depth = y * basis.sin + z * basis.cos;
    projected[index] = {
      x,
      y: sy,
      u: leaves.uvs[index * 2],
      v: leaves.uvs[index * 2 + 1],
      depth,
    };
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;
  }

  const spanX = Math.max(maxX - minX, 1e-3);
  const spanY = Math.max(maxY - minY, 1e-3);
  const pxPerMeter = widthPx / spanX;
  const width = Math.max(1, Math.ceil(spanX * pxPerMeter));
  const height = Math.max(1, Math.ceil(spanY * pxPerMeter));
  const covered = new Uint8Array(width * height);

  const toPixelX = (x: number): number => (x - minX) * pxPerMeter;
  const toPixelY = (y: number): number => (y - minY) * pxPerMeter;

  // Cards: barycentric rasterisation with the uv interpolated, so the alpha
  // test sees the same texel the GPU would.
  const red = (value: number): number => {
    const col = Math.floor(value);
    return Math.min(mask.width - 1, Math.max(0, col));
  };
  const green = (value: number): number => {
    const row = Math.floor(value);
    return Math.min(mask.height - 1, Math.max(0, row));
  };
  for (let tri = 0; tri + 2 < leaves.indices.length; tri += 3) {
    const ia = leaves.indices[tri];
    const ib = leaves.indices[tri + 1];
    const ic = leaves.indices[tri + 2];
    const a = projected[ia];
    const b = projected[ib];
    const c = projected[ic];
    const ax = toPixelX(a.x);
    const ay = toPixelY(a.y);
    const bx = toPixelX(b.x);
    const by = toPixelY(b.y);
    const cx = toPixelX(c.x);
    const cy = toPixelY(c.y);
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    const fromX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const toX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const fromY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const toY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
    const inv = 1 / area;
    for (let y = fromY; y <= toY; y++) {
      const py = y + 0.5;
      for (let x = fromX; x <= toX; x++) {
        const px = x + 0.5;
        const wa = ((bx - px) * (cy - py) - (cx - px) * (by - py)) * inv;
        const wb = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) * inv;
        const wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const u = wa * a.u + wb * b.u + wc * c.u;
        const v = wa * a.v + wb * b.v + wc * c.v;
        const alpha = mask.alpha[green(v * mask.height) * mask.width + red(u * mask.width)];
        if (alpha >= cutoff) covered[y * width + x] = 1;
      }
    }
  }

  // Wood: a chain of discs along each projected segment. Radii are metres, so
  // a twig below a pixel still stamps one, which is what the eye sees too.
  for (const segment of wood) {
    const startX = toPixelX(segment.start[0]);
    const startY = toPixelY(segment.start[1] * basis.cos - segment.start[2] * basis.sin);
    const endX = toPixelX(segment.end[0]);
    const endY = toPixelY(segment.end[1] * basis.cos - segment.end[2] * basis.sin);
    const length = Math.hypot(endX - startX, endY - startY);
    const steps = Math.max(1, Math.ceil(length * 2));
    const radius = segment.radius * pxPerMeter;
    for (let step = 0; step <= steps; step++) {
      const t = step / steps;
      stampDisc(
        covered,
        width,
        height,
        startX + (endX - startX) * t,
        startY + (endY - startY) * t,
        radius,
      );
    }
  }

  let coveredPixels = 0;
  for (let index = 0; index < covered.length; index++) coveredPixels += covered[index];
  const total = width * height;

  return {
    width,
    height,
    pxPerMeter,
    covered: coveredPixels / total,
    opening: 1 - coveredPixels / total,
    ...analyse(covered, width, height, pxPerMeter),
    raster: covered,
  };
}
