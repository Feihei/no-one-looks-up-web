// Crown silhouette statistics (Stage 0 baseline + later comparisons).
//
//   node --import ./tools/ts-resolve-hook.mjs tools/tree-stats.mjs [outDir]
//
// Prints, per species and variant, the baked card count, the triangle count and
// the crown's silhouette metrics at a side view and at the game's 60-degree
// look-up limit. Also writes a black-on-white coverage preview per species.
//
// The raster is orthographic and alpha-tested against the same mask the GPU
// uses, so the numbers move with the art and not with the camera.

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

import { atlasMask } from '../src/core/leafMask';
import { crownMetrics } from '../src/core/treeMetrics';
import { TREE_PROFILES, TREE_SIZES, TREE_SHAPE_SEED, growTree } from '../src/core/treeShape';
import { bakeLeaves } from '../src/render/trees';

const outDir = resolve(process.argv[2] ?? '.tmp');
const CARDS = Number(process.env.TREE_CARDS ?? 6);
const WIDTH_PX = Number(process.env.TREE_RASTER ?? 480);
const SPECIES = (process.env.TREE_SPECIES ?? '0,1').split(',').map(Number);
const ELEVATIONS = (process.env.TREE_ELEVATIONS ?? '0,60').split(',').map(Number);

/** CRC32 table, for the PNG chunks. */
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** 8-bit greyscale PNG. */
function encodeGray(width, height, pixels) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    for (let x = 0; x < width; x++) {
      raw[y * (width + 1) + 1 + x] = pixels[y * width + x];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // greyscale
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return png;
}

const mask = atlasMask();
mkdirSync(outDir, { recursive: true });
writeFileSync(
  resolve(outDir, 'leaf-atlas.png'),
  encodeGray(mask.width, mask.height, mask.alpha),
);

const percent = (value) => `${(value * 100).toFixed(1)}%`;
const share = (part, whole) => (whole > 0 ? percent(part / whole) : '   -');

console.log(
  `cards/cluster=${CARDS}  raster=${WIDTH_PX}px  mask=${mask.width}x${mask.height}`,
);
console.log(
  'sp variant elev  cards    tris  crownW×H(m)   covered  opening  holes  medD(cm)  <5cm  5-20  20-50  >50',
);

for (const species of SPECIES) {
  const profile = TREE_PROFILES[species];
  const size = TREE_SIZES[species];
  for (let variant = 0; variant < 4; variant++) {
    const skeleton = growTree(TREE_SHAPE_SEED, species, variant);
    const geometry = bakeLeaves(skeleton, 1, 0x1eaf0000 + species * 97 + variant, CARDS, species);
    const positions = geometry.attributes.position.array;
    const uvs = geometry.attributes.uv.array;
    const indices = geometry.index.array;
    const tris = indices.length / 3;
    const wood = skeleton.branches
      .filter((branch) => branch.radius >= 0.004)
      .map((branch) => ({ start: branch.start, end: branch.end, radius: branch.radius }));

    for (const elevation of ELEVATIONS) {
      const metrics = crownMetrics(
        { positions, uvs, indices },
        wood,
        mask,
        { elevationDeg: elevation, widthPx: WIDTH_PX },
      );
      const crownW = metrics.width / metrics.pxPerMeter;
      const crownH = metrics.height / metrics.pxPerMeter;
      const bins = metrics.holeBins;
      const holeTotal = bins.small + bins.medium + bins.large + bins.huge;
      console.log(
        [
          String(species).padStart(2),
          String(variant).padStart(7),
          String(elevation).padStart(4),
          String(positions.length / 12).padStart(6),
          String(tris).padStart(7),
          `${crownW.toFixed(1)}×${crownH.toFixed(1)}`.padStart(13),
          percent(metrics.covered).padStart(9),
          percent(metrics.opening).padStart(8),
          String(metrics.holes).padStart(6),
          (metrics.medianHoleDiameter * 100).toFixed(1).padStart(9),
          share(bins.small, holeTotal).padStart(6),
          share(bins.medium, holeTotal).padStart(6),
          share(bins.large, holeTotal).padStart(6),
          share(bins.huge, holeTotal).padStart(5),
        ].join(' '),
      );

      if (variant === 0) {
        const pixels = new Uint8Array(metrics.width * metrics.height);
        for (let index = 0; index < pixels.length; index++) {
          pixels[index] = metrics.raster[index] ? 0 : 255;
        }
        const name = `tree-${species}-${elevation}.png`;
        writeFileSync(resolve(outDir, name), encodeGray(metrics.width, metrics.height, pixels));
      }
    }
    if (variant === 3) {
      console.log(
        `  ${profile.height}m budget, ${size.street[0]}-${size.street[1]}m street trees, crown ${size.crown}×height`,
      );
    }
  }
}
console.log(`previews: ${outDir}/tree-<species>-<elevation>.png`);
