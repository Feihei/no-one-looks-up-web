// Scripted screenshot driver.
//
// The MCP browser keeps dropping its WebGL context ("context loss and was
// blocked") after a handful of navigations, which makes shader iteration
// miserable. This drives a fresh Edge instance per run instead.
//
//   node tools/shot.mjs "?pitch=14&yaw=-25" out.png [waitMs]

import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.LAB_URL ?? 'http://localhost:5173/';

const query = process.argv[2] ?? '';
const out = process.argv[3] ?? '.tmp/shot.png';
const waitMs = Number(process.argv[4] ?? 3500);

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: process.env.LAB_HEADFUL ? false : true,
  userDataDir: '.tmp/edge-profile',
  args: [
    '--window-size=1280,760',
    '--hide-scrollbars',
    '--use-angle=d3d11',
    '--enable-gpu',
    '--disable-features=CalculateNativeWinOcclusion',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });

const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(BASE + query, { waitUntil: 'networkidle2', timeout: 30000 });
await new Promise((r) => setTimeout(r, waitMs));

const info = await page.evaluate(() => {
  const boot = document.getElementById('boot');
  const hud = document.getElementById('hud');
  return {
    boot: boot ? boot.textContent : '(removed)',
    hud: hud ? hud.textContent : '',
    lut: window.lut ?? null,
  };
});

await page.screenshot({ path: out });
await browser.close();

console.log(JSON.stringify(info, null, 2));
if (logs.length) console.log('--- console ---\n' + logs.slice(-20).join('\n'));
