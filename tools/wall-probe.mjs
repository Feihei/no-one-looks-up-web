// Diagnostic probe for how bright the building walls read against the sky.
//
//   node tools/wall-probe.mjs
//
// Opens the game page once, then for every configuration in CONFIGS applies the
// snippet, captures the frame and prints the luminance statistics of each
// named region. The regions are rectangles in viewport pixels.
//
//   CONFIGS='[{"name":"base"},{"name":"sun-off","eval":"..."}]' node tools/wall-probe.mjs
//   REGIONS='{"wall":[380,200,140,450],"sky":[820,120,300,240]}' node tools/wall-probe.mjs
//   POSE='g.body.position={x:51,z:332};' node tools/wall-probe.mjs
//
// The point is the *ratio*: a facade that reads as a silhouette has to be much
// darker than the sky behind it. The absolute numbers matter less than how
// they move between two configurations.

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const outDir = resolve(process.env.OUT_DIR ?? '.tmp');
const seed = process.env.SEED ?? '7';
const width = Number(process.env.WIDTH ?? 1280);
const height = Number(process.env.HEIGHT ?? 760);
const pose =
  process.env.POSE ??
  'g.body.position={x:51,z:332}; g.body.yaw=0.35; g.body.pitch=22.5*Math.PI/180;';

const configs = JSON.parse(
  process.env.CONFIGS_FILE
    ? readFileSync(resolve(process.env.CONFIGS_FILE), 'utf8')
    : process.env.CONFIGS ?? '[{"name":"base"}]',
);

// "name": [x, y, w, h] in viewport pixels.
const regions = JSON.parse(
  process.env.REGIONS_FILE
    ? readFileSync(resolve(process.env.REGIONS_FILE), 'utf8')
    : process.env.REGIONS ?? '{"wall":[380,200,140,450],"sky":[820,120,300,240]}',
);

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

  let up = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    up = await tab.evaluate(`!!window.game`);
    if (up) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) {
    console.log(tab.logs.slice(-20).join('\n'));
    throw new Error('window.game missing');
  }
  await new Promise((r) => setTimeout(r, 1500));
  await tab.evaluate(`(() => { const g = window.game; ${pose}; return 'posed'; })()`);
  await new Promise((r) => setTimeout(r, 1500));

  // The state each configuration starts from: the lights and the facade
  // materials back at the values the game ships with.
  //
  // The light values are read off the running game rather than written down
  // here, so the probe cannot silently measure the wrong thing after the
  // game's lighting is retuned — a hard-coded sun intensity that no longer
  // matches the game reads as a facade that is too bright or too dark, and
  // there is nothing in the output to say so.
  //
  // The facade meshes live inside the `city` group, not directly on the
  // scene, so they are reached through the group.
  const base = JSON.parse(
    await tab.evaluate(`(() => {
      const g = window.game;
      const sun = g.scene.children.find((c) => c.isDirectionalLight);
      const hemi = g.scene.children.find((c) => c.isHemisphereLight);
      return JSON.stringify({
        sun: sun ? sun.intensity : null,
        hemi: hemi ? hemi.intensity : null,
        env: g.scene.environmentIntensity,
        exposure: g.sky.resolveMat.uniforms.uExposure.value,
      });
    })()`),
  );

  const reset = `
    for (const child of g.scene.children) {
      if (child.isDirectionalLight && ${JSON.stringify(base.sun)} !== null) child.intensity = ${JSON.stringify(base.sun)};
      if (child.isHemisphereLight && ${JSON.stringify(base.hemi)} !== null) child.intensity = ${JSON.stringify(base.hemi)};
    }
    g.scene.environmentIntensity = ${JSON.stringify(base.env)};
    g.sky.resolveMat.uniforms.uExposure.value = ${JSON.stringify(base.exposure)};
    // The temporal resolve blends the previous frame in, so a configuration
    // that starts right after a brighter one would inherit its history.
    g.sky.hasHistory = false;
    const city = g.scene.getObjectByName('city');
    if (city) {
      for (const child of city.children) {
        if (child.name && child.name.startsWith('facades_')) {
          child.material.color.setScalar(1);
          child.material.emissiveIntensity = 1.6;
        }
      }
    }
  `;

  const summary = {};

  for (const config of configs) {
    const resetResult = await tab.evaluate(
      `(() => { const g = window.game; ${reset}; return 'reset'; })()`,
    );
    if (resetResult !== 'reset') {
      console.log(`  ! reset returned ${JSON.stringify(resetResult)}`);
      throw new Error('the reset snippet did not run');
    }
    if (config.eval) {
      const applied = await tab.evaluate(`(() => {
        const g = window.game;
        ${config.eval}
        return 'applied';
      })()`);
      if (applied !== 'applied') console.log(`  ! eval returned ${JSON.stringify(applied)}`);
    }
    await new Promise((r) => setTimeout(r, Number(config.wait ?? 1200)));

    const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, `wall-${config.name}.png`), Buffer.from(shot.data, 'base64'));

    const stats = await tab.evaluate(`(async () => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + ${JSON.stringify(shot.data)};
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const out = {};
      for (const [name, r] of Object.entries(${JSON.stringify(regions)})) {
        const [x, y, w, h] = r;
        const d = ctx.getImageData(x, y, w, h).data;
        const luma = [];
        let rs = 0, gs = 0, bs = 0;
        for (let i = 0; i < d.length; i += 4) {
          rs += d[i]; gs += d[i + 1]; bs += d[i + 2];
          luma.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
        }
        const n = luma.length;
        luma.sort((a, b) => a - b);
        const q = (p) => luma[Math.min(n - 1, Math.floor(p * n))];
        out[name] = {
          rgb: [rs / n, gs / n, bs / n].map((v) => +v.toFixed(1)),
          luma: +(luma.reduce((a, b) => a + b, 0) / n).toFixed(1),
          p50: +q(0.5).toFixed(1),
          p95: +q(0.95).toFixed(1),
        };
      }
      return JSON.stringify(out);
    })()`);

    summary[config.name] = JSON.parse(stats);
  }

  const names = Object.keys(summary);
  const regionNames = Object.keys(regions);
  console.log('\nname'.padEnd(14) + regionNames.map((r) => r.padEnd(28)).join(''));
  for (const name of names) {
    let line = name.padEnd(14);
    for (const region of regionNames) {
      const s = summary[name][region];
      line += `rgb ${String(s.rgb.join('/')).padEnd(12)} L ${String(s.luma).padEnd(5)} p50 ${String(s.p50).padEnd(5)} p95 ${String(s.p95).padEnd(4)}`;
    }
    console.log(line);
  }
  if (regionNames.includes('sky')) {
    console.log('\nregion/sky luma ratio:');
    const sky = summary[names[0]].sky.luma;
    for (const name of names) {
      for (const region of regionNames) {
        if (region === 'sky') continue;
        const v = summary[name][region].luma;
        console.log(`  ${name.padEnd(14)} ${region.padEnd(12)} ${(v / sky).toFixed(3)}`);
      }
    }
  }
} finally {
  await tab.close();
  await edge.stop();
}
