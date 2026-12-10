// Frames one chosen building from the street, so the building model -- the
// roof, the gable ends, the wall props -- can be checked by eye.
//
//   node tools/building-shot.mjs out.png
//
// The target is picked by environment variables, all optional:
//
//   STYLE=old_city|urban_village|apartment|factory   the facade style
//   END=1                                            frame a gable end instead of the facade
//   PROP=external_stair                                it must carry this prop
//   NO_PROP=external_stair                             it must NOT carry this prop
//   MAX_HEIGHT=6                                      at most this tall (m)
//   PICK=0                                            the n-th match, to look at another one
//   PITCH=25                                          the upward look angle (degrees)
//   GAP=9                                             the distance from the facade (m)
//   SEED=1
//   CLIP=x,y,w,h                                      a screenshot crop (css px)
//
// The world is planned in the page itself, like props-shot.mjs does: the dev
// server serves the core modules, so the page can import them and ask where
// the buildings and their props are.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { openEdge, openTab } from './edge-cdp.mjs';

const url = process.env.GAME_URL ?? 'http://localhost:5173/?debug=1';
const out = resolve(process.argv[2] ?? '.tmp/building.png');
const seed = process.env.SEED ?? '1';
const pitch = Number(process.env.PITCH ?? 25);
const gapWanted = Number(process.env.GAP ?? 9);
const pick = Number(process.env.PICK ?? 0);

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

      const want = {
        style: ${JSON.stringify(process.env.STYLE ?? '')},
        prop: ${JSON.stringify(process.env.PROP ?? '')},
        noProp: ${JSON.stringify(process.env.NO_PROP ?? '')},
        maxHeight: Number(${JSON.stringify(process.env.MAX_HEIGHT ?? '')}) || 1e9,
        pick: ${pick},
      };
      const styleOf = { OldCity: 'old_city', Apartment: 'apartment', Factory: 'factory', UrbanVillage: 'urban_village' };
      const buildings = place.planBuildings(net.generateWorld(${Number(seed)}).graph, ${Number(seed)});
      // The side of a building whose end has no neighbour built against it,
      // so the end wall can be seen: +1, -1, or 0 when both are party walls.
      const freeEnd = (b, all) => {
        for (const side of [1, -1]) {
          const blocked = all.some((o) => {
            if (o === b) return false;
            const dx = o.x - b.x;
            const dz = o.z - b.z;
            const along = dx * Math.cos(b.yaw) + dz * Math.sin(b.yaw);
            const across = -dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw);
            return Math.abs(along - side * ((b.width + o.width) * 0.5 + 0.3)) < 0.6 && Math.abs(across) < 0.8;
          });
          if (!blocked) return side;
        }
        return 0;
      };
      let seen = 0;
      let best = null;
      for (const b of buildings) {
        if (want.style && styleOf[b.kind] !== want.style) continue;
        if (b.height > want.maxHeight) continue;
        const props = bprops.planBuildingProps(b);
        const kinds = new Set(props.map((p) => p.kind));
        if (want.prop && !kinds.has(want.prop)) continue;
        if (want.noProp && kinds.has(want.noProp)) continue;
        const end = ${process.env.END ? 'true' : 'false'} ? freeEnd(b, buildings) : 0;
        if (${process.env.END ? 'true' : 'false'} && end === 0) continue;
        // The camera looks along (sin yaw, -cos yaw), and the facade faces
        // the street along -out = (sin yaw, -cos yaw); the gable ends face
        // along the facade. An end view looks straight at the end wall.
        const facing = end
          ? {
              x: Math.cos(b.yaw) * end,
              z: Math.sin(b.yaw) * end,
              yaw: Math.atan2(-Math.cos(b.yaw) * end, Math.sin(b.yaw) * end),
            }
          : { x: Math.sin(b.yaw), z: -Math.cos(b.yaw), yaw: Math.PI - b.yaw };
        const nx = facing.x;
        const nz = facing.z;
        const reach = end ? b.width * 0.5 : b.depth * 0.5;
        let spot = null;
        for (const gap of [${gapWanted}, ${gapWanted} + 2, ${gapWanted} - 2, ${gapWanted} + 4, ${gapWanted} + 6, 16, 20]) {
          const distance = reach + gap;
          const cx = b.x + nx * distance;
          const cz = b.z + nz * distance;
          // The camera has to stand in the street, not inside a block.
          const free = g.collision.resolve({ x: cx, z: cz }, 0.45);
          if (Math.hypot(free.x - cx, free.z - cz) > 0.05) continue;
          spot = { x: cx, z: cz, gap };
          break;
        }
        if (!spot) continue;
        if (end) {
          // The end wall has to be in view from the spot: a wall-to-wall
          // terrace hides its gable ends behind the neighbours, whatever the
          // plan says about who stands next to whom.
          const target = { x: b.x + nx * reach, z: b.z + nz * reach };
          let visible = true;
          for (const t of [0.25, 0.5, 0.75]) {
            const probe = { x: spot.x + (target.x - spot.x) * t, z: spot.z + (target.z - spot.z) * t };
            const free = g.collision.resolve(probe, 0.1);
            if (Math.hypot(free.x - probe.x, free.z - probe.z) > 0.05) visible = false;
          }
          if (!visible) continue;
        }
        if (seen < want.pick) { seen++; continue; }
        const focus = props.find((p) => p.kind === want.prop);
        best = {
          x: +spot.x.toFixed(2),
          z: +spot.z.toFixed(2),
          yaw: +facing.yaw.toFixed(4),
          end,
          kind: b.kind,
          width: +b.width.toFixed(2),
          depth: +b.depth.toFixed(2),
          height: +b.height.toFixed(2),
          floors: Math.round(b.height / 3),
          gap: spot.gap,
          props: props.reduce((m, p) => ({ ...m, [p.kind]: (m[p.kind] ?? 0) + 1 }), {}),
          // Where the wanted prop sits along the facade, so the look can aim at it.
          propAlong: focus ? +focus.along.toFixed(2) : null,
        };
        break;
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
    throw new Error('no building matches');
  }
  const p = parsed.best;
  console.log('pose', JSON.stringify(p));

  // Aim a little towards the wanted prop when it sits off the facade's centre.
  let yaw = p.yaw;
  if (!p.end && p.propAlong !== null && Math.abs(p.propAlong) > 0.5) {
    yaw = yaw - Math.atan2(p.propAlong, p.depth / 2 + p.gap);
  }
  await tab.evaluate(`(() => {
    const g = window.game;
    g.body.position = { x: ${p.x}, z: ${p.z} };
    g.body.yaw = ${yaw};
    g.body.pitch = ${pitch} * Math.PI / 180;
    return 'posed';
  })()`);
  await new Promise((r) => setTimeout(r, 1800));

  const clip = process.env.CLIP;
  const rect = clip
    ? (() => {
        const [x, y, width, height] = clip.split(',').map(Number);
        return { clip: { x, y, width, height, scale: 2 } };
      })()
    : {};
  const shot = await tab.send('Page.captureScreenshot', { format: 'png', ...rect });
  if (shot?.data) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('out', out);
  }
} finally {
  await tab.close();
  await edge.stop();
}
