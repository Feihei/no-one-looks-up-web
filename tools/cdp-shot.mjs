// Art-regression screenshot for the sky lab.
//
//   node tools/cdp-shot.mjs
//
// Drives the long-lived Edge over CDP: the MCP browser drops its WebGL
// context after a handful of navigations, which makes shader iteration
// miserable. The Edge instance is started on demand and reused after that.
//
//   LAB_URL=http://localhost:5173/ SHOT_OUT=.tmp/lab.png node tools/cdp-shot.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.LAB_URL ?? 'http://localhost:5173/?lab=1';
const out = resolve(process.env.SHOT_OUT ?? '.tmp/shot.png');
const waitMs = Number(process.env.SHOT_WAIT ?? 6000);

const edge = await openEdge('.tmp/edge-profile');
const tab = await openTab(edge.base, 'about:blank');

try {
  await tab.send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, waitMs));

  const boot = await tab.evaluate(`document.getElementById('boot')?.textContent ?? ''`);
  const hud = await tab.evaluate(`document.getElementById('hud')?.textContent ?? ''`);
  const lut = await tab.evaluate(`JSON.stringify(window.lut ?? null)`);
  const probe = await tab.evaluate(process.env.SHOT_PROBE ?? 'null');

  const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
  if (shot?.data) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
  }

  console.log(
    JSON.stringify(
      { boot, hud, lut: lut ? JSON.parse(lut) : null, probe, out, logs: tab.logs.slice(-15) },
      null,
      2,
    ),
  );
} finally {
  await tab.close();
  await edge.stop();
}
