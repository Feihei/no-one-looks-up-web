// Whole-world map renderer.
//
//   node tools/world-map.mjs out.png [seed] [scale]
//
// Draws the generated world from the top: the blocks by style, the street
// network by tier, every building and tree, plus a legend. The geometry is
// the game's own -- the page imports the project's core modules straight
// from the dev server, so the map cannot drift from what the walk uses.
//
//   GAME_URL=http://127.0.0.1:5173/ node tools/world-map.mjs .tmp/world-map.png 1
//
// The dev server has to be up (npm run dev); the tool reuses the long-lived
// Edge over CDP, the same way the art tools do.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://127.0.0.1:5173/';
const out = resolve(process.argv[2] ?? '.tmp/world-map.png');
const seed = Number(process.argv[3] ?? 1) >>> 0;
const scale = Number(process.argv[4] ?? 2);

// MAP_CROP=village|oldcity|apartment draws the 100 m close-up the Rust
// `world_map` example draws, on the densest district of that kind.
// MAP_PALETTE=rust switches to the Rust example's colours, so the two
// close-ups can be put side by side.
const cropKind = process.env.MAP_CROP ?? null;
const palette = process.env.MAP_PALETTE ?? 'web';
const cropWidthM = Number(process.env.MAP_CROP_WIDTH ?? 100);
const cropScale = Number(process.env.MAP_CROP_SCALE ?? 12);

// The viewport has to fit the canvas, so the close-ups get their own size.
const drawScript = readFileSync(resolve('tools/world-map-draw.js'), 'utf8');

const WORLD_SIZE = 800;
const mapSize = WORLD_SIZE * scale;
const originX = 24;
const originY = 60;
const legendWidth = 250;
const width = originX + mapSize + legendWidth;
const height = originY + mapSize + 36;

const viewW = cropKind ? Math.round(cropWidthM * cropScale) : width;
const viewH = cropKind ? Math.round(cropWidthM * cropScale) : height;

const edge = await openEdge('.tmp/edge-map-profile');
const tab = await openTab(edge.base, 'about:blank');

try {
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: viewW,
    height: viewH,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await tab.send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, 2500));

  await tab.evaluate(`window.__MAP_CONFIG = ${JSON.stringify({
    seed,
    scale,
    worldSize: WORLD_SIZE,
    originX,
    originY,
    width,
    height,
    cropKind,
    palette,
    cropWidthM,
    cropScale,
  })}; 'cfg'`);

  const summary = await tab.evaluate(drawScript);
  await new Promise((r) => setTimeout(r, 400));

  // A close-up draws a canvas of its own size; the whole map uses the frame.
  const clipW = summary?.canvas?.width ?? width;
  const clipH = summary?.canvas?.height ?? height;
  const shot = await tab.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: clipW, height: clipH, scale: 1 },
  });
  if (!shot?.data) throw new Error('no screenshot data');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));

  console.log(JSON.stringify({ out, summary, logs: tab.logs.slice(-10) }, null, 2));
} finally {
  await tab.close();
  await edge.stop();
}
