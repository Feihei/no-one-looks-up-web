// Scripted screenshot driver for the game page.
//
//   node tools/game-shot.mjs out.png [waitMs] [seed]
//
// Drives the long-lived Edge over CDP, clicks the start button, waits for
// the world to bake and captures the frame together with the HUD text and
// the console log.
//
//   GAME_URL=http://localhost:5173/ node tools/game-shot.mjs .tmp/game.png 8000 7
//
// The Edge instance is started on demand and reused after that, so no
// separate "launch the browser first" step is needed.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

// ?debug=1 is what puts the scene on window.game, and the dump below reads
// it from there.
const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const out = resolve(process.argv[2] ?? '.tmp/game.png');
const waitMs = Number(process.argv[3] ?? 8000);
const seed = process.argv[4];

const edge = await openEdge('.tmp/edge-game-profile');
const tab = await openTab(edge.base, 'about:blank');

try {
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 760,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // The touch path: with touch emulation on, the device reports touch points
  // and the game binds its thumb stick instead of the keyboard.
  const touch = process.env.TOUCH === '1';
  if (touch) {
    await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await tab.send('Emulation.setEmitTouchEventsForMouse', {
      enabled: true,
      configuration: 'mobile',
    });
  }

  await tab.send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, 2500));

  if (seed) {
    await tab.evaluate(`(() => {
      const input = document.getElementById('seed');
      if (input) { input.value = ${JSON.stringify(seed)}; }
      return input ? input.value : 'no-seed-input';
    })()`);
  }

  await tab.evaluate(`(() => {
    const button = document.getElementById('start');
    if (button) button.click();
    return 'clicked';
  })()`);

  await new Promise((r) => setTimeout(r, waitMs));

  // An optional script to run in the page before the capture, for art checks.
  if (process.env.EVAL) {
    await tab.evaluate(process.env.EVAL);
    await new Promise((r) => setTimeout(r, Number(process.env.EVAL_WAIT ?? 2000)));
  }

  const hud = await tab.evaluate(`document.getElementById('hud')?.textContent ?? ''`);
  const boot = await tab.evaluate(`document.getElementById('boot')?.textContent ?? ''`);
  const menuHidden = await tab.evaluate(
    `document.getElementById('menu')?.classList.contains('hidden') ?? null`,
  );
  const scene = await tab.evaluate(`(() => {
    const game = window.game;
    if (!game || !game.world) return null;
    const props = game.world.getObjectByName('streetProps');
    const city = game.world.getObjectByName('city');
    return JSON.stringify({
      props: props ? props.children.map((c) => c.type + ':' + (c.count ?? c.geometry.attributes.position.count)) : null,
      city: city ? city.children.map((c) => c.name || c.type) : null,
      lamps: game.streetFurniture ? game.streetFurniture.lamps.slice(0, 3) : null,
      render: game.renderInfo ? game.renderInfo : null,
    });
  })()`);

  let touchResult = null;
  if (touch) {
    const before = hud;
    // The thumb stick: a drag up on the left half walks forward.
    await tab.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 300, y: 560, id: 1 }],
    });
    await tab.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 300, y: 470, id: 1 }],
    });
    await new Promise((r) => setTimeout(r, 1500));
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const walked = await tab.evaluate(`document.getElementById('hud')?.textContent ?? ''`);

    // The look area: a drag up on the right half raises the view.
    await tab.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 900, y: 560, id: 2 }],
    });
    await tab.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 900, y: 470, id: 2 }],
    });
    await new Promise((r) => setTimeout(r, 600));
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const looked = await tab.evaluate(`document.getElementById('hud')?.textContent ?? ''`);
    touchResult = { before, walked, looked };
  }

  /** The optional crop rectangle, from SHOT_CLIP="x,y,w,h". */
  function clipRect() {
    const raw = process.env.SHOT_CLIP;
    if (!raw) return {};
    const [x, y, width, height] = raw.split(',').map(Number);
    return { clip: { x, y, width, height, scale: 2 } };
  }

  const shot = await tab.send('Page.captureScreenshot', { format: 'png', ...clipRect() });
  if (shot?.data) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
  }

  console.log(
    JSON.stringify(
      { hud, boot, menuHidden, scene, touchResult, out, logs: tab.logs.slice(-25) },
      null,
      2,
    ),
  );
} finally {
  await tab.close();
  await edge.stop();
}
