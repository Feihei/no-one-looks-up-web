/**
 * Leaf alpha masks, baked in pure TypeScript.
 *
 * The leaf art used to be drawn with a 2D canvas at runtime. A canvas is a DOM
 * object: `src/core` may not touch it, and a headless metric run cannot decode
 * what the canvas drew. The mask is the same data either way — one coverage
 * byte per texel — so it is baked here, where it stays deterministic and can be
 * measured without a GPU.
 *
 * One mask cell is one botanical unit, not one leaf. A single leaf on a card
 * has to be a metre across to be visible at street distance, and a metre-wide
 * leaf is a sticker. A twig of three to six leaves (poplar) or two to three
 * compound leaves (sophora) puts leaf-sized gaps on the card, which is what
 * cuts the sky into pieces. Willow keeps the older clump art until its drooping
 * habit gets its own growth pass.
 */

/** One baked coverage mask: one byte per texel, 0 = transparent. */
export interface Mask {
  width: number;
  height: number;
  /** Row-major, `width * height`, 0..255. */
  alpha: Uint8Array;
}

/** The species rows of the atlas, in row order. */
export const LEAF_SPECIES = ['poplar', 'sophora', 'willow'] as const;

/** The size of one sprig cell, in texels. */
export const SPRIG_CELL = 128;

/** Four variants per species: one mask per row would be a wallpaper repeat. */
export const LEAF_VARIANTS = 4;

/** The atlas is a 4 x 4 grid: one row per species, plus a spare. */
export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 4;

/** The atlas edge, in texels. */
export const ATLAS_SIZE = SPRIG_CELL * ATLAS_COLS;

/** Half a texel, in UV space: keeps a cell's bilinear tap off its neighbour. */
const CELL_INSET = 0.5 / ATLAS_SIZE;

/** Supersampling factor used while rasterising: 2 x 2 samples per texel. */
const SUPERSAMPLE = 2;

/**
 * Even-odd scanline polygon fill into a coverage buffer.
 *
 * The mask art is polygons, so this is the whole rasteriser. Coverage is binary
 * before the supersample downsample; the box filter is what produces the
 * antialiased edge, exactly like a canvas fill would.
 */
export function fillPolygon(
  alpha: Uint8Array,
  width: number,
  height: number,
  points: readonly (readonly [number, number])[],
): void {
  if (points.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const firstRow = Math.max(0, Math.ceil(minY - 0.5));
  const lastRow = Math.min(height - 1, Math.floor(maxY - 0.5));
  const xs: number[] = [];
  for (let y = firstRow; y <= lastRow; y++) {
    const scan = y + 0.5;
    xs.length = 0;
    for (let index = 0; index < points.length; index++) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      if ((a[1] <= scan && b[1] > scan) || (b[1] <= scan && a[1] > scan)) {
        const t = (scan - a[1]) / (b[1] - a[1]);
        xs.push(a[0] + (b[0] - a[0]) * t);
      }
    }
    xs.sort((left, right) => left - right);
    for (let span = 0; span + 1 < xs.length; span += 2) {
      const from = Math.max(0, Math.ceil(xs[span] - 0.5));
      const to = Math.min(width - 1, Math.floor(xs[span + 1] - 0.5));
      for (let x = from; x <= to; x++) alpha[y * width + x] = 255;
    }
  }
}

/** The small deterministic PRNG the original canvas art used. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A disc as a 24-gon. */
function discPolygon(cx: number, cy: number, radius: number): [number, number][] {
  const points: [number, number][] = [];
  for (let index = 0; index < 24; index++) {
    const angle = (index / 24) * Math.PI * 2;
    points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  return points;
}

/** An ellipse as a 12-gon, used for the rounded sophora leaflets. */
function ellipsePolygon(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angle: number,
): [number, number][] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const points: [number, number][] = [];
  for (let index = 0; index < 12; index++) {
    const t = (index / 12) * Math.PI * 2;
    const lx = Math.cos(t) * rx;
    const ly = Math.sin(t) * ry;
    points.push([cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
  }
  return points;
}

/**
 * A poplar blade: a deltoid outline with a sawtooth margin.
 *
 * Local space: the petiole is `(0, 0)` and the tip is `(0, length)`. The widest
 * point sits at a fifth of the blade, which is what makes it a triangle rather
 * than an oval. Every other margin sample is pulled in, so the silhouette has
 * teeth at any size the card is drawn.
 */
function poplarBlade(length: number, width: number, teeth: number, depth: number): [number, number][] {
  const half = width * 0.5;
  const samples = teeth * 2;
  const halfWidthAt = (t: number): number => {
    if (t < 0.2) return 0.76 + 0.24 * (t / 0.2);
    return Math.pow(1 - (t - 0.2) / 0.8, 0.72);
  };
  const right: [number, number][] = [];
  const left: [number, number][] = [];
  for (let index = 0; index <= samples; index++) {
    const t = index / samples;
    const tooth = index % 2 === 0 ? 1 : 1 - depth;
    const x = half * halfWidthAt(t) * tooth;
    right.push([x, t * length]);
    left.push([-x, t * length]);
  }
  left.reverse();
  return [[0, 0], ...right, ...left];
}

/** Rotates a local polygon and moves it to `(ox, oy)`. */
function place(
  points: readonly (readonly [number, number])[],
  ox: number,
  oy: number,
  angle: number,
): [number, number][] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return points.map(([x, y]) => [ox + x * cos - y * sin, oy + x * sin + y * cos]);
}

/** A thin quad from `(x0, y0)` to `(x1, y1)`, `width` across. */
function twigQuad(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
): [number, number][] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = Math.hypot(dx, dy) || 1;
  const nx = (-dy / length) * width * 0.5;
  const ny = (dx / length) * width * 0.5;
  return [
    [x0 + nx, y0 + ny],
    [x1 + nx, y1 + ny],
    [x1 - nx, y1 - ny],
    [x0 - nx, y0 - ny],
  ];
}

/** Box-downsamples a supersampled buffer into the final antialiased mask. */
function downsample(
  source: Uint8Array,
  sourceWidth: number,
  width: number,
  height: number,
  factor: number,
): Mask {
  const alpha = new Uint8Array(width * height);
  const samples = factor * factor;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let sy = 0; sy < factor; sy++) {
        for (let sx = 0; sx < factor; sx++) {
          sum += source[(y * factor + sy) * sourceWidth + x * factor + sx];
        }
      }
      alpha[y * width + x] = Math.round(sum / samples);
    }
  }
  return { width, height, alpha };
}

/**
 * Poplar (杨): a twig carrying three to six deltoid leaves.
 *
 * The leaves alternate along the twig and fan outward, so adjacent blades leave
 * a wedge of sky between them — the gaps are what the silhouette is made of.
 */
function poplarSprigMask(variant: number): Mask {
  const scaled = SPRIG_CELL * SUPERSAMPLE;
  const buffer = new Uint8Array(scaled * scaled);
  const random = mulberry32(0x70f11a4 + variant * 37);

  // The twig: nearly vertical, with a slight lean so it is not a ruler line.
  const baseX = scaled * (0.46 + random() * 0.08);
  const topX = baseX + scaled * (random() - 0.5) * 0.12;
  fillPolygon(
    buffer,
    scaled,
    scaled,
    twigQuad(baseX, scaled * 0.99, topX, scaled * 0.04, scaled * 0.014),
  );

  const leaves = 4 + Math.floor(random() * 4);
  for (let index = 0; index < leaves; index++) {
    const t = leaves <= 1 ? 0.6 : 0.1 + (0.74 * index) / (leaves - 1);
    const attachX = baseX + (topX - baseX) * t;
    const attachY = scaled * (0.99 - t * 0.95);
    const side = index % 2 === 0 ? -1 : 1;
    // Blades climb away from the twig at 50-72 degrees off vertical. The
    // rotation carries +Math.PI because mask rows run downward while the
    // blade's local +y is its tip: without the flip the spray grows toward the
    // bottom of the cell.
    const spread = ((50 + random() * 22) * Math.PI) / 180;
    const angle = Math.PI + side * spread;
    const length = scaled * (0.3 + random() * 0.1);
    const width = length * 0.78;
    fillPolygon(
      buffer,
      scaled,
      scaled,
      place(poplarBlade(length, width, 7, 0.18), attachX, attachY, angle),
    );
  }

  return downsample(buffer, scaled, SPRIG_CELL, SPRIG_CELL, SUPERSAMPLE);
}

/** One pinnate compound leaf: a rachis with rounded leaflets and a terminal one. */
function drawPinnate(
  buffer: Uint8Array,
  size: number,
  ox: number,
  oy: number,
  length: number,
  angle: number,
  pairs: number,
  random: () => number,
): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  /** A point on the rachis, `lateral` metres across it. */
  const along = (s: number, lateral: number): [number, number] => {
    const alongAxis = length * s;
    return [ox + lateral * cos - alongAxis * sin, oy + lateral * sin + alongAxis * cos];
  };

  const [tipX, tipY] = along(1, 0);
  fillPolygon(buffer, size, size, twigQuad(ox, oy, tipX, tipY, size * 0.008));

  // A leaflet sits at the end of a very short stalk, so its centre is offset
  // from the rachis by most of its own length. (Centring it ON the rachis
  // collapses the whole compound leaf into a stick.)
  const leafletLength = length * (0.21 + random() * 0.05);
  for (let pair = 0; pair < pairs; pair++) {
    const s = 0.12 + (0.76 * pair) / Math.max(pairs - 1, 1);
    for (const side of [-1, 1]) {
      const offset = leafletLength * (0.55 + random() * 0.15);
      const [ax, ay] = along(s, side * offset);
      // The blade trails toward the tip: almost perpendicular to the rachis,
      // bent forward by about 25 degrees.
      const bladeAngle = angle + side * (Math.PI / 2 - 0.45);
      const halfLength = leafletLength * (0.5 + random() * 0.16);
      fillPolygon(
        buffer,
        size,
        size,
        ellipsePolygon(ax, ay, halfLength * 0.58, halfLength, bladeAngle),
      );
    }
  }

  // Terminal leaflet: along the rachis, so the compound leaf ends in a point.
  const [tx, ty] = along(1.0, 0);
  fillPolygon(
    buffer,
    size,
    size,
    ellipsePolygon(tx, ty, leafletLength * 0.34, leafletLength * 0.62, angle),
  );
}

/**
 * Sophora (槐): a short shoot carrying two or three pinnate compound leaves.
 *
 * A whole compound leaf is the botanical unit: one rachis with pairs of
 * rounded leaflets. Putting two of them on the card (rather than eight pairs
 * crammed into one) is what keeps the units apart and the sky visible.
 */
function sophoraSprigMask(variant: number): Mask {
  const scaled = SPRIG_CELL * SUPERSAMPLE;
  const buffer = new Uint8Array(scaled * scaled);
  const random = mulberry32(0x50f0a4 + variant * 53);

  const baseX = scaled * (0.48 + random() * 0.04);
  const baseY = scaled * 0.99;
  const shootX = baseX + scaled * (random() - 0.5) * 0.06;
  fillPolygon(
    buffer,
    scaled,
    scaled,
    twigQuad(baseX, baseY, shootX, scaled * 0.18, scaled * 0.012),
  );

  const leaves = 2 + (random() < 0.5 ? 0 : 1);
  for (let index = 0; index < leaves; index++) {
    const spread = leaves <= 1 ? 0 : -0.55 + (1.1 * index) / (leaves - 1);
    const attachY = scaled * (0.86 - index * 0.14);
    const length = scaled * (0.5 + random() * 0.16) * (index === 0 ? 1 : 0.86);
    drawPinnate(
      buffer,
      scaled,
      shootX + scaled * (random() - 0.5) * 0.03,
      attachY,
      length,
      Math.PI + spread + (random() - 0.5) * 0.18,
      6 + Math.floor(random() * 2),
      random,
    );
  }

  return downsample(buffer, scaled, SPRIG_CELL, SPRIG_CELL, SUPERSAMPLE);
}

/**
 * Willow (柳): the older clump art, unchanged.
 *
 * Its real unit is a hanging shoot, which needs a growth-model change (the
 * droop) rather than a different card. Until that pass, this art keeps the
 * species present without pretending the shape is right.
 */
function willowSprigMask(variant: number): Mask {
  const size = SPRIG_CELL;
  const scaled = size * SUPERSAMPLE;
  const buffer = new Uint8Array(scaled * scaled);
  const random = mulberry32(0x1eaf0000 + variant);
  const cx = scaled * 0.5;
  const cy = scaled * 0.5;

  fillPolygon(buffer, scaled, scaled, discPolygon(cx, cy, scaled * 0.24));

  const leaves = 46;
  for (let index = 0; index < leaves; index++) {
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * scaled * 0.38;
    const length = scaled * (0.1 + random() * 0.09);
    const width = length * (0.55 + random() * 0.25);
    const spin = angle + Math.PI * 0.5 + (random() - 0.5) * 1.6;
    fillPolygon(
      buffer,
      scaled,
      scaled,
      place(poplarBlade(length, width, 3, 0.1), cx + Math.cos(angle) * distance, cy + Math.sin(angle) * distance, spin),
    );
  }

  return downsample(buffer, scaled, size, size, SUPERSAMPLE);
}

/** The mask of one species and variant. */
export function speciesSprigMask(species: number, variant: number): Mask {
  const slot = ((variant % LEAF_VARIANTS) + LEAF_VARIANTS) % LEAF_VARIANTS;
  if (species === 1) return sophoraSprigMask(slot);
  if (species === 2) return willowSprigMask(slot);
  return poplarSprigMask(slot);
}

/** Blits a mask into an atlas at `(ox, oy)`. */
function blit(destination: Mask, source: Mask, ox: number, oy: number): void {
  for (let y = 0; y < source.height; y++) {
    const from = y * source.width;
    const to = (oy + y) * destination.width + ox;
    destination.alpha.set(source.alpha.subarray(from, from + source.width), to);
  }
}

let cachedAtlas: Mask | null = null;

/**
 * The leaf atlas: one row per species, four variants across.
 *
 * Row 0 is the top of the texture in the sampler's `v` direction: the renderer
 * uploads the mask without flipping, so a cell's `v = 0` edge is its first row.
 */
export function atlasMask(): Mask {
  if (cachedAtlas) return cachedAtlas;
  const atlas: Mask = {
    width: ATLAS_SIZE,
    height: ATLAS_SIZE,
    alpha: new Uint8Array(ATLAS_SIZE * ATLAS_SIZE),
  };
  for (let species = 0; species < LEAF_SPECIES.length; species++) {
    for (let variant = 0; variant < LEAF_VARIANTS; variant++) {
      blit(
        atlas,
        speciesSprigMask(species, variant),
        variant * SPRIG_CELL,
        species * SPRIG_CELL,
      );
    }
  }
  cachedAtlas = atlas;
  return atlas;
}

/**
 * The UV rectangle of one species/variant cell, inset by half a texel.
 *
 * Returned as `[u0, u1, v0, v1]`; `v0` is the cell's top edge.
 */
export function cellRect(species: number, variant: number): [number, number, number, number] {
  const col = ((variant % LEAF_VARIANTS) + LEAF_VARIANTS) % LEAF_VARIANTS;
  const row = Math.min(Math.max(species, 0), LEAF_SPECIES.length - 1);
  return [
    col / ATLAS_COLS + CELL_INSET,
    (col + 1) / ATLAS_COLS - CELL_INSET,
    row / ATLAS_ROWS + CELL_INSET,
    (row + 1) / ATLAS_ROWS - CELL_INSET,
  ];
}

/** 2 x 2 box downsample of an alpha mask. */
function halve(mask: Mask): Mask {
  const width = Math.max(1, mask.width >> 1);
  const height = Math.max(1, mask.height >> 1);
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const oy = y * 2;
      const ox = x * 2;
      const a = mask.alpha[oy * mask.width + ox];
      const b = mask.alpha[oy * mask.width + Math.min(ox + 1, mask.width - 1)];
      const c = mask.alpha[Math.min(oy + 1, mask.height - 1) * mask.width + ox];
      const d = mask.alpha[Math.min(oy + 1, mask.height - 1) * mask.width + Math.min(ox + 1, mask.width - 1)];
      alpha[y * width + x] = Math.round((a + b + c + d) * 0.25);
    }
  }
  return { width, height, alpha };
}

/**
 * Grow every alpha region by one texel on the way down the mip chain.
 *
 * A box average keeps the mean alpha at ~0.21; a distant card only covers a
 * few dozen pixels, so those gaps make the crown a screen door. A real crown is
 * many leaves deep and its leaves merge, so each far level is fattened a texel.
 */
function dilate(mask: Mask): Mask {
  const { width, height, alpha } = mask;
  const grown = new Uint8Array(alpha.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = y + dy;
        if (row < 0 || row >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const col = x + dx;
          if (col < 0 || col >= width) continue;
          const a = alpha[row * width + col];
          if (a > best) best = a;
        }
      }
      grown[y * width + x] = best;
    }
  }
  return { width, height, alpha: grown };
}

/**
 * Tighten the alpha edge of a near level.
 *
 * The sprig art carries a one-texel anti-aliased edge, and a card is minified
 * about 2x at 5-15 m (a 128 px cell lands on 60-90 screen pixels). Every
 * leaflet is then a few pixels wide with a soft rim all around it, so the crown
 * reads as a grey, frosted mesh instead of black leaves. Pulling the mid alphas
 * apart keeps the leaves solid and the gaps crisp; 0 and 1 stay where they are.
 */
function sharpen(mask: Mask, lo = 0.3, hi = 0.7): Mask {
  const alpha = new Uint8Array(mask.alpha.length);
  for (let index = 0; index < alpha.length; index++) {
    const a = mask.alpha[index] / 255;
    const t = Math.min(1, Math.max(0, (a - lo) / (hi - lo)));
    alpha[index] = Math.round(255 * (t * t * (3 - 2 * t)));
  }
  return { width: mask.width, height: mask.height, alpha };
}

let cachedMips: Mask[] | null = null;

/**
 * The atlas mip chain, level 0 first.
 *
 * Hand-built because the atlas is an alpha mask and the cutoff is taken from
 * its fractional alpha. Levels 0 and 1 are sharpened: the art's one-texel soft
 * edge is a large share of a leaflet once the card is minified at 5-15 m, and
 * it turned the crown into a grey mesh. From level 2 down each level is a plain
 * box average (that keeps the leaf area) then dilated a texel — a distant crown
 * is many leaves deep, not a 21% screen door. The chain stays deterministic and
 * headless so the metrics can run on it.
 */
export function atlasMips(): Mask[] {
  if (cachedMips) return cachedMips;
  const levels: Mask[] = [sharpen(atlasMask())];
  let current = levels[0];
  while (current.width > 1 || current.height > 1) {
    let next = halve(current);
    if (levels.length >= 2) next = dilate(next);
    else next = sharpen(next);
    levels.push(next);
    current = next;
  }
  cachedMips = levels;
  return levels;
}

/** The fraction of a mask's texels that pass the coverage cutoff. */
export function maskCoverage(mask: Mask, cutoff = 0.4): number {
  const limit = cutoff * 255;
  let covered = 0;
  for (let index = 0; index < mask.alpha.length; index++) {
    if (mask.alpha[index] >= limit) covered++;
  }
  return covered / mask.alpha.length;
}
