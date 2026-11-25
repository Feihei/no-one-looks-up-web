// Diagnostic probe for the bright rim along the object/sky silhouette.
//
//   node tools/rim-probe.mjs
//
// Opens the game page once, then for every configuration in CONFIGS applies
// the snippet, captures the same crop and prints the pixel profile across the
// edge. The crop is measured from the composited canvas, so the profile is
// what the eye sees; the PNGs are saved for the visual check.
//
//   CONFIGS='[{"name":"base"},{"name":"no-cloud","eval":"..."}]' node tools/rim-probe.mjs
//   SHOT_CLIP=x,y,w,h  PROBE_ROWS=y1,y2  POSE='...js...'

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const outDir = resolve(process.env.OUT_DIR ?? '.tmp');
const clip = (process.env.SHOT_CLIP ?? '600,200,240,360').split(',').map(Number);
const rows = (process.env.PROBE_ROWS ?? '260,280,300,430,470').split(',').map(Number);
const pose =
  process.env.POSE ??
  'g.body.position={x:51,z:332}; g.body.yaw=0.35; g.body.pitch=22.5*Math.PI/180;';
const configs = JSON.parse(
  process.env.CONFIGS_FILE
    ? readFileSync(resolve(process.env.CONFIGS_FILE), 'utf8')
    : process.env.CONFIGS ?? '[{"name":"base"}]',
);
const seed = process.env.SEED ?? '7';

// The column window each probe row reports: "row:x0:x1" per row, or a single
// "x0:x1" used for every row. The columns are relative to the crop.
const windows = (process.env.PROBE_X ?? '')
  .split(';')
  .filter(Boolean)
  .map((entry) => entry.split(':').map(Number));

function probeWindow(row) {
  const match = windows.find((w) => w.length === 3 && w[0] === row);
  if (match) return [match[1], match[2]];
  const shared = windows.find((w) => w.length === 2);
  if (shared) return [shared[0], shared[1]];
  return [0, 20];
}

const edge = await openEdge('.tmp/edge-game-profile');
const tab = await openTab(edge.base, 'about:blank');

try {
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 760,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await tab.send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, 2500));

  // The dev server may still be bundling on the first request, so wait for
  // the menu rather than for a fixed delay.
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = await tab.evaluate(`!!document.getElementById('start')`);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  await tab.evaluate(`(() => {
    const input = document.getElementById('seed');
    if (input) input.value = ${JSON.stringify(seed)};
    document.getElementById('start')?.click();
    return 'started';
  })()`);

  // The world bakes its cloud volumes before the first frame.
  let up = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    up = await tab.evaluate(`!!window.game`);
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) {
    console.log('the game never came up; console log:');
    console.log(tab.logs.slice(-20).join('\n'));
    throw new Error('window.game missing');
  }
  await new Promise((r) => setTimeout(r, 1500));
  await tab.evaluate(`(() => { const g = window.game; ${pose}; return 'posed'; })()`);
  await new Promise((r) => setTimeout(r, 1500));

  // Every configuration starts from the same pipeline state; only the one
  // knob it names is changed.
  const reset = `
    const m = g.sky.resolveMat;
    if (!m.__orig) m.__orig = m.fragmentShader;
    m.fragmentShader = m.__orig;
    m.customProgramCacheKey = () => 'probe-default';
    m.needsUpdate = true;
    m.uniforms.uDebug.value = 0;
    const cm = g.sky.cloudMat;
    if (!cm.__orig) cm.__orig = cm.fragmentShader;
    cm.fragmentShader = cm.__orig;
    cm.customProgramCacheKey = () => 'probe-default';
    cm.needsUpdate = true;
    g.sky.temporalMat.uniforms.uBlend.value = 0.5;
    g.sky.cloudMat.uniforms.uCover.value = 0.5;
    g.sky.weatherMat.uniforms.uCover.value = 0.5;
    g.scene.environment = g.sky.environment;
    g.sky.hasHistory = false;
  `;

  for (const config of configs) {
    {
      const result = await tab.evaluate(`(() => {
        const g = window.game;
        ${reset}
        return 'reset';
      })()`);
      if (result !== 'reset') console.log(`  ! reset returned ${JSON.stringify(result)}`);
    }
    if (config.eval) {
      const result = await tab.evaluate(`(() => {
        const g = window.game;
        ${config.eval}
        return 'applied';
      })()`);
      if (result !== 'applied') console.log(`  ! eval returned ${JSON.stringify(result)}`);
    }
    await new Promise((r) => setTimeout(r, Number(config.wait ?? 1500)));

    // One capture at 1:1 for the measurement, one at 4x for the eye.
    const flat = await tab.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 1 },
    });
    const zoom = await tab.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 4 },
    });

    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, `rim-${config.name}.png`), Buffer.from(flat.data, 'base64'));
    writeFileSync(
      resolve(outDir, `rim-${config.name}-4x.png`),
      Buffer.from(zoom.data, 'base64'),
    );

    const profile = await tab.evaluate(`(async () => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + ${JSON.stringify(flat.data)};
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const out = [];
      for (const y of ${JSON.stringify(rows)}.filter((v) => v >= 0 && v < img.height)) {
        const d = ctx.getImageData(0, y, img.width, 1).data;
        const line = [];
        for (let x = 0; x < img.width; x++) {
          line.push([d[x * 4], d[x * 4 + 1], d[x * 4 + 2]]);
        }
        out.push({ y, line });
      }
      return JSON.stringify(out);
    })()`);

    const parsed = JSON.parse(profile);
    console.log(`\n===== ${config.name} =====`);
    for (const { y, line } of parsed) {
      const window = probeWindow(y);
      const slice = line.slice(window[0], window[1] + 1);
      console.log(
        `row ${String(y).padStart(3)} (viewport y=${clip[1] + y}) ` +
          slice
            .map(
              (c, i) =>
                `${clip[0] + window[0] + i}:${c[0]},${c[1]},${c[2]}`,
            )
            .join('  '),
      );
    }

    if (config.after) {
      await tab.evaluate(`(() => { const g = window.game; ${config.after}; return 'after'; })()`);
      await new Promise((r) => setTimeout(r, 600));
    }
  }
} finally {
  await tab.close();
  await edge.stop();
}
