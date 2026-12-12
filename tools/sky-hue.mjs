// The sky's hue along the elevation, from the baked LUT.
//
//   node tools/sky-hue.mjs
//
// Reads the sky LUT and prints, for every 5 degrees of elevation, the colour
// the player actually sees: the linear radiance, the tone-mapped sRGB, and
// the hue angle.
//
// The hue column is the one that matters. A dusk wants the low sky to run
// rose -> purple -> violet and the sun's glare to stay orange; a hue that
// drifts the wrong way, or that jumps, is what makes the sky read as two
// colours instead of one. It also shows where the tonemap's shoulder eats
// the hue: the linear hue and the displayed hue are not the same, and the
// difference is the curve's doing, not the scattering model's.
//
//   GAME_URL='http://localhost:5173/?debug=1&quality=high' node tools/sky-hue.mjs
//   EVAL='...' node tools/sky-hue.mjs
//
// The tonemap below mirrors src/render/shaders/resolve.frag.glsl. If that
// shader changes, change this with it -- otherwise the tool measures a
// pipeline the game no longer runs.

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const seed = process.env.SEED ?? '7';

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
  await tab.evaluate(`(() => {
    const input = document.getElementById('seed');
    if (input) input.value = ${JSON.stringify(seed)};
    document.getElementById('start')?.click();
    return 'started';
  })()`);
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await tab.evaluate(`!!window.game`)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  await new Promise((r) => setTimeout(r, 2500));

  // An optional snippet, to look at the shader's internals.
  if (process.env.EVAL) {
    await tab.evaluate(`(() => { const g = window.game; ${process.env.EVAL}; return 'applied'; })()`);
    await new Promise((r) => setTimeout(r, 1200));
  }

  const out = await tab.evaluate(`(() => {
    const g = window.game;
    const rt = g.sky.skyMsRT;
    const W = 512, H = 256;
    // The target's data type moved with the mobile fallback (float → half
    // → byte); each type comes back in its own buffer, and the wrong one
    // fails or silently reads zeros.
    const data = new Float32Array(W * H * 4);
    if (rt.texture.type === 1016 /* HalfFloatType */) {
      const packed = new Uint16Array(W * H * 4);
      g.renderer.readRenderTargetPixels(rt, 0, 0, W, H, packed);
      const f32 = (h) => { const s = h & 0x8000, e = (h & 0x7c00) >> 10, m = h & 0x3ff; const v = e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15); return s ? -v : v; };
      for (let i = 0; i < packed.length; i++) data[i] = f32(packed[i]);
    } else if (rt.texture.type === 1009 /* UnsignedByteType */) {
      const bytes = new Uint8Array(W * H * 4);
      g.renderer.readRenderTargetPixels(rt, 0, 0, W, H, bytes);
      for (let i = 0; i < bytes.length; i++) data[i] = bytes[i] / 255;
    } else {
      g.renderer.readRenderTargetPixels(rt, 0, 0, W, H, data);
    }

    const aces = (x) => {
      const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
      return Math.min(1, Math.max(0, (x * (a * x + b)) / (x * (c * x + d) + e)));
    };
    const srgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
    const LUMA = [0.2126, 0.7152, 0.0722];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

    // The tonemap of resolve.frag.glsl: the peak channel carries the hue and
    // the result is scaled back to the luminance a per-channel curve would
    // have given, so the grade changes the colour and not the exposure.
    const tonemap = (x) => {
      const perChannel = x.map(aces);
      const peak = Math.max(x[0], x[1], x[2]);
      if (peak < 1e-6) return perChannel;
      const kept = x.map((v) => (v / peak) * aces(peak));
      const k = dot(perChannel, LUMA) / Math.max(dot(kept, LUMA), 1e-6);
      return kept.map((v) => Math.min(1, Math.max(0, v * k)));
    };
    // The resolve pass scales the radiance by the exposure before the curve,
    // and the curve is not linear, so the exposure changes the hue too.
    const exposure = g.sky.resolveMat.uniforms.uExposure.value;
    const hue = (r, gg, b) => {
      const max = Math.max(r, gg, b), min = Math.min(r, gg, b), d = max - min;
      if (d < 1e-6) return 0;
      let h;
      if (max === r) h = ((gg - b) / d) % 6;
      else if (max === gg) h = (b - r) / d + 2;
      else h = (r - gg) / d + 4;
      h *= 60;
      return h < 0 ? h + 360 : h;
    };

    // Three columns: towards the sun (lon 25 deg), away from it (lon 205),
    // and the side (lon 115).
    const cols = { sun: Math.round(((25 + 180) / 360) * W) % W,
                   side: Math.round(((115 + 180) / 360) * W) % W,
                   anti: Math.round(((205 + 180) / 360) * W) % W };

    const rows = [];
    for (let deg = 0; deg <= 90; deg += 5) {
      const lat = (deg * Math.PI) / 180;
      // The LUT's row for an elevation: v = lat/PI + 0.5, and the row's
      // centre is (r + 0.5)/H.
      const y = Math.min(H - 1, Math.max(0, Math.round((lat / Math.PI + 0.5) * H - 0.5)));
      const entry = { deg, y };
      for (const [name, x] of Object.entries(cols)) {
        const i = (y * W + x) * 4;
        const lin = [data[i], data[i + 1], data[i + 2]];
        const s = tonemap(lin.map((v) => v * exposure)).map((v) => srgb(v));
        entry[name] = {
          lin: lin.map((v) => +v.toFixed(4)),
          srgb: s.map((v) => Math.round(v * 255)),
          hue: Math.round(hue(s[0], s[1], s[2])),
        };
      }
      rows.push(entry);
    }
    return JSON.stringify(rows);
  })()`);

  const rows = JSON.parse(typeof out === 'string' ? out : JSON.stringify(out));
  if (!Array.isArray(rows)) {
    console.log('raw:', JSON.stringify(out).slice(0, 800));
    console.log('page log:', tab.logs.slice(-10).join('\n'));
    throw new Error('the profile did not come back');
  }
  console.log('deg | sun: lin / srgb / hue | side | anti');
  for (const r of rows) {
    const f = (k) =>
      `${r[k].lin.join('/').padEnd(22)} ${String(r[k].srgb.join('/')).padEnd(12)} h${String(r[k].hue).padStart(3)}`;
    console.log(`${String(r.deg).padStart(3)} | ${f('sun')} | ${f('side')} | ${f('anti')}`);
  }
} finally {
  await tab.close();
  await edge.stop();
}
