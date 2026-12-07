// Finds a building that carries wall props (awnings, condensers) and frames
// it from the street, so the facade clutter can be checked by eye.
//
//   node tools/props-shot.mjs [out.png]
//
// The world is planned in the page itself -- the dev server serves the core
// modules, so the page can import them and ask where the props ended up.
// The import and the wait for the running game share one async block: the
// import can trigger a reload, and a reload drops window.game.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const out = resolve(process.argv[2] ?? '.tmp/props.png');
const seed = process.env.SEED ?? '7';
const pitch = Number(process.env.PITCH ?? 25);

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
  await new Promise((r) => setTimeout(r, 3000));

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

  // One async block: import the core, wait for the game, and plan the pose.
  const pose = await tab.evaluate(`(async () => {
    try {
      const net = await import('/src/core/pathNetwork.ts');
      const place = await import('/src/core/placement.ts');
      const bprops = await import('/src/core/buildingProps.ts');
      let g = null;
      for (let attempt = 0; attempt < 80; attempt++) {
        g = window.game;
        if (g) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!g) return JSON.stringify({ error: 'the game never came up' });

      const graph = net.generateWorld(${Number(seed)}).graph;
      const buildings = place.planBuildings(graph, ${Number(seed)});
      let best = null;
      for (const b of buildings) {
        const props = bprops.planBuildingProps(b);
        const kinds = new Set(props.map((p) => p.kind));
        if (!kinds.has('ac_unit') || !kinds.has('awning')) continue;
        const nx = Math.sin(b.yaw);
        const nz = -Math.cos(b.yaw);
        // The facade faces the street along -out = (sin yaw, -cos yaw).
        for (const gap of [7, 9, 11, 13]) {
          const distance = b.depth / 2 + gap;
          const cx = b.x + nx * distance;
          const cz = b.z + nz * distance;
          // The camera has to stand in the street, not inside a block.
          const free = g.collision.resolve({ x: cx, z: cz }, 0.45);
          if (Math.hypot(free.x - cx, free.z - cz) > 0.05) continue;
          best = {
            x: +cx.toFixed(2),
            z: +cz.toFixed(2),
            yaw: +(Math.PI - b.yaw).toFixed(4),
            props: props.length,
            kind: b.kind,
          };
          break;
        }
        if (best) break;
      }
      return JSON.stringify({ best });
    } catch (e) {
      return JSON.stringify({ error: String(e) });
    }
  })()`);

  const parsed = typeof pose === 'string' ? JSON.parse(pose) : pose;
  if (!parsed || !parsed.best) {
    console.log('pose failed:', JSON.stringify(parsed));
    console.log('page log:', tab.logs.slice(-10).join('\n'));
    throw new Error('no building with an awning and a condenser');
  }
  const p = parsed.best;
  console.log('pose', JSON.stringify(p));

  await tab.evaluate(`(() => {
    const g = window.game;
    g.body.position = { x: ${p.x}, z: ${p.z} };
    g.body.yaw = ${p.yaw};
    g.body.pitch = ${pitch} * Math.PI / 180;
    return 'posed';
  })()`);
  await new Promise((r) => setTimeout(r, 1800));

  const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
  if (shot?.data) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('out', out);
  }
} finally {
  await tab.close();
  await edge.stop();
}
