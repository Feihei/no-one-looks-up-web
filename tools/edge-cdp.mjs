// Shared DevTools-protocol plumbing for the screenshot tools.
//
// The art-regression workflow needs a browser that stays alive between
// captures: the MCP browser drops its WebGL context after a handful of
// navigations, and a fresh Edge per shot is slow and flaky. So each tool
// keeps one Edge instance per profile and talks to it over CDP.
//
//   const edge = await openEdge('.tmp/edge-profile');
//   const tab = await openTab(edge.base, 'http://localhost:5173/?lab=1');
//   ...
//   await tab.close();
//   await edge.stop();
//
// openEdge reuses an Edge that is already up on that profile and starts one
// otherwise, so the tools work from a cold checkout without a separate
// "launch the browser first" step.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const EDGE =
  process.env.EDGE_PATH ??
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

/** Whether something answers the DevTools handshake on the port. */
async function alive(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The port Edge wrote into the profile, if that Edge is still running. */
async function livePort(profileDir) {
  const file = resolve(profileDir, 'DevToolsActivePort');
  if (!existsSync(file)) return null;
  const port = readFileSync(file, 'utf8').split('\n')[0].trim();
  return (await alive(port)) ? port : null;
}

/** Starts Edge on the profile and waits for it to publish its port. */
async function launch(profileDir) {
  if (!existsSync(EDGE)) {
    throw new Error(`Edge not found at ${EDGE}; set EDGE_PATH to its path`);
  }
  const child = spawn(
    EDGE,
    [
      // The port is picked by Edge, so two profiles never collide.
      '--remote-debugging-port=0',
      `--user-data-dir=${resolve(profileDir)}`,
      '--headless=new',
      '--window-size=1280,760',
      '--hide-scrollbars',
      // The clouds need a real GL backend, not the software one.
      '--use-angle=d3d11',
      '--enable-gpu',
      '--disable-features=CalculateNativeWinOcclusion',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  for (let attempt = 0; attempt < 80; attempt++) {
    await new Promise((done) => setTimeout(done, 250));
    const port = await livePort(profileDir);
    if (port) return { port, child };
  }
  child.kill();
  throw new Error(`Edge published no DevTools port for ${profileDir}`);
}

/**
 * A DevTools endpoint for the profile's Edge: the running one if it is
 * still up, a fresh one otherwise.
 */
export async function openEdge(profileDir) {
  const existing = await livePort(profileDir);
  if (existing) {
    return { base: `http://127.0.0.1:${existing}`, stop: async () => {} };
  }
  const { port, child } = await launch(profileDir);
  return {
    base: `http://127.0.0.1:${port}`,
    stop: async () => {
      child.kill();
    },
  };
}

/**
 * Opens a tab on the DevTools endpoint and speaks CDP to it.
 *
 * The tab starts on about:blank so the caller can set the viewport before
 * the page loads: the device metrics override only applies to the pages
 * opened after it, and a game that renders at the wrong size is not worth
 * a screenshot.
 */
export async function openTab(base, url = 'about:blank') {
  const res = await fetch(`${base}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
  });
  if (!res.ok) throw new Error(`cannot open a tab on ${base}: HTTP ${res.status}`);
  const target = await res.json();

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => {
    ws.onopen = ok;
    ws.onerror = () => bad(new Error(`cannot reach ${target.webSocketDebuggerUrl}`));
  });

  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      logs.push(
        `[${msg.params.type}] ` +
          msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '),
      );
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails;
      logs.push(
        '[exception] ' +
          (details?.exception?.description ?? details?.text ?? 'unknown error'),
      );
    }
  };

  const send = (method, params = {}) =>
    new Promise((ok) => {
      const n = ++id;
      pending.set(n, (m) => ok(m.result ?? m.error));
      ws.send(JSON.stringify({ id: n, method, params }));
    });

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return r?.result?.value ?? r;
  };

  await send('Runtime.enable');
  await send('Page.enable');

  return {
    send,
    evaluate,
    logs,
    close: async () => {
      await send('Page.close');
      ws.close();
    },
  };
}
