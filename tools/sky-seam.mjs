// Diagnostic probe for elevation-locked seams in the sky.
//
//   node tools/sky-seam.mjs
//
// A ring in the sky is a hard step at a *constant elevation*: the same
// elevation in every azimuth. That is the fingerprint of a quantity that
// jumps as the ray tilts — in practice the march's step size, which grows
// with the elevation because the ray crosses the cloud layer for longer.
//
// The probe walks every column of the frame, finds the strongest vertical
// luminance step above the horizon, and converts it to the world elevation
// of that pixel. A seam shows up as a pile-up of columns at one elevation;
// a cloud edge wanders.
//
//   GAME_URL=http://localhost:5173/?debug=1&quality=high \
//   POSE='g.body.pitch=30*Math.PI/180;' node tools/sky-seam.mjs
//
// The city is hidden, so the only edges left in the frame are the sky's.

import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const seed = process.env.SEED ?? '7';
const width = Number(process.env.WIDTH ?? 1280);
const height = Number(process.env.HEIGHT ?? 760);
const pitch = Number(process.env.PITCH ?? 45);
const fov = Number(process.env.FOV ?? 45);
const out = resolve(process.env.OUT ?? '.tmp/sky-seam.png');
const pose =
  process.env.POSE ??
  'g.body.position = { x: 51, z: 332 }; g.body.yaw = 0.35;';

const edge = await openEdge('.tmp/edge-game-profile');
const tab = await openTab(edge.base, 'about:blank');

try {
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await tab.send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, 2500));

  for (let attempt = 0; attempt < 60; attempt++) {
    if (await tab.evaluate(`!!document.getElementById('start')`)) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  await tab.evaluate(`(() => {
    const input = document.getElementById('seed');
    if (input) input.value = ${JSON.stringify(seed)};
    document.getElementById('start')?.click();
    return 'started';
  })()`);

  let up = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    up = await tab.evaluate(`!!window.game`);
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error('window.game missing');
  await new Promise((r) => setTimeout(r, 2000));

  await tab.evaluate(`(() => {
    const g = window.game;
    g.body.pitch = ${(pitch * Math.PI) / 180};
    g.camera.fov = ${fov};
    g.camera.updateProjectionMatrix();
    ${pose}
    g.scene.traverse((o) => { if (o.isMesh) o.visible = false; });
    return 'posed';
  })()`);
  await new Promise((r) => setTimeout(r, 1000));

  // An optional snippet, for a before/after comparison of the pipeline.
  if (process.env.EVAL) {
    await tab.evaluate(`(() => { const g = window.game; ${process.env.EVAL}; return 'applied'; })()`);
  }
  await new Promise((r) => setTimeout(r, 1500));

  const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(resolve('.tmp'), { recursive: true });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));

  const report = await tab.evaluate(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + ${JSON.stringify(shot.data)};
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;

    const W = img.width, H = img.height;
    const PITCH = ${(pitch * Math.PI) / 180};
    const FOV = ${(fov * Math.PI) / 180};
    const tanV = Math.tan(FOV / 2);
    const aspect = W / H;

    // The elevation of a pixel: the camera is pitched up by PITCH, and the
    // pinhole ray is (ndcX * tanV * aspect, ndcY * tanV, -1) in camera space.
    function elevation(x, y) {
      const ndcX = ((x + 0.5) / W) * 2 - 1;
      const ndcY = 1 - ((y + 0.5) / H) * 2;
      const cx = ndcX * tanV * aspect;
      const cy = ndcY * tanV * Math.cos(PITCH) + Math.sin(PITCH);
      const cz = ndcY * tanV * Math.sin(PITCH) - Math.cos(PITCH);
      return (Math.asin(cy / Math.hypot(cx, cy, cz)) * 180) / Math.PI;
    }

    const lum = (x, y) => {
      const i = (y * W + x) * 4;
      return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    };

    const hits = [];
    // The HUD is DOM on top of the canvas, and its text is by far the
    // strongest edge in the frame. Skip its corner.
    const hudX = W * 0.22;
    const hudY = H * 0.14;
    for (let x = 0; x < W; x += 8) {
      let best = 0, bestY = -1;
      for (let y = 2; y < H - 60; y++) {
        if (x < hudX && y < hudY) continue;
        const step = Math.abs(lum(x, y + 1) - lum(x, y - 1));
        if (step > best) { best = step; bestY = y; }
      }
      if (bestY < 0) continue;
      hits.push({ x, y: bestY, elev: +elevation(x, bestY).toFixed(2), step: +best.toFixed(1) });
    }
    return JSON.stringify(hits);
  })()`);

  const hits = JSON.parse(report);
  const loud = [...hits].sort((a, b) => b.step - a.step).slice(0, 12);
  console.log('loudest steps: ' + loud.map((h) => `x${h.x}@${h.elev}°(${h.step})`).join(' '));

  // The pile-up is the seam: a ring puts many columns on one elevation.
  const hist = new Map();
  for (const h of hits) {
    if (h.step < 12) continue;
    const k = Math.round(h.elev / 2) * 2;
    hist.set(k, (hist.get(k) ?? 0) + 1);
  }
  console.log(
    'columns per elevation (steps > 12): ' +
      [...hist.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}°x${v}`)
        .join(' '),
  );
  console.log('frame written to ' + out);
} finally {
  await tab.close();
  await edge.stop();
}
