import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const PROFILE = resolve('.tmp/edge-profile/DevToolsActivePort');
const port = readFileSync(PROFILE, 'utf8').split('\n')[0].trim();
const base = `http://127.0.0.1:${port}`;

const url = process.env.LAB_URL ?? 'http://localhost:5173/';
const out = resolve(process.env.SHOT_OUT ?? '.tmp/shot.png');
const waitMs = Number(process.env.SHOT_WAIT ?? 6000);

const res = await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
const target = await res.json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok, bad) => {
  ws.onopen = ok;
  ws.onerror = bad;
});

let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(`[${msg.params.type}] ` + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push('[exception] ' + (msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text));
  }
};
const send = (method, params = {}) =>
  new Promise((ok) => {
    const n = ++id;
    pending.set(n, (m) => ok(m.result ?? m.error));
    ws.send(JSON.stringify({ id: n, method, params }));
  });

await send('Runtime.enable');
await send('Page.enable');
await new Promise((r) => setTimeout(r, waitMs));

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r?.result?.value ?? r;
};

const boot = await evaluate(`document.getElementById('boot')?.textContent ?? ''`);
const hud = await evaluate(`document.getElementById('hud')?.textContent ?? ''`);
const lut = await evaluate(`JSON.stringify(window.lut ?? null)`);
const probe = await evaluate(process.env.SHOT_PROBE ?? 'null');

const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot?.data) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
}

console.log(JSON.stringify({ boot, hud, lut: lut ? JSON.parse(lut) : null, probe, out, logs: logs.slice(-15) }, null, 2));
await send('Page.close');
ws.close();
