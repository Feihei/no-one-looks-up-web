import { Game, type GameOptions } from './game/app';
import { isQualityTier, type QualityTier } from './game/quality';
import { TouchControls } from './game/touch';
import { SkyLab } from './lab/app';
import { type SaveData, parseSave, serializeSave } from './core/save';
import { type Season, Season as SeasonEnum, SEASONS } from './core/season';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLElement;
const hint = document.getElementById('hint') as HTMLElement;
const boot = document.getElementById('boot') as HTMLElement;
const menu = document.getElementById('menu') as HTMLElement;

const params = new URLSearchParams(location.search);

// Shader compile failures on a phone reach neither vConsole nor a remote
// inspector; three.js reports every one through console.error, so a small
// ring buffer around it lets the ?diag=1 overlay carry the actual error
// text back as a screenshot. three resolves console.error at call time, so
// patching it after the imports have run still catches them.
const consoleErrors: string[] = [];
const nativeConsoleError = console.error.bind(console);
console.error = (...args: unknown[]): void => {
  const text = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
  // The compile report embeds the whole shader source; the diagnostic lines
  // ("ERROR: 0:42: …") are the only part worth a phone screenshot.
  const lines = text.split('\n').filter((line) => /ERROR|Info Log|Metal|GLSL|(shader|program)/i.test(line));
  const report = (lines.length > 0 ? lines : [text])
    .slice(0, 8)
    .map((line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line))
    .join('\n');
  consoleErrors.push(report);
  if (consoleErrors.length > 8) consoleErrors.shift();
  nativeConsoleError(...args);
};

/** The key the browser build keeps its save under. */
const SAVE_KEY = 'no-one-web:save';
const number = (key: string, fallback: number): number => {
  const raw = params.get(key);
  const value = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

function fail(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  boot.textContent = `failed: ${message}`;
  boot.style.color = '#e0a0a0';
  console.error(error);
}

if (params.has('lab')) {
  startLab();
} else {
  startGame();
}

/** The sky lab: the art tool for the dusk sky and the volumetric clouds. */
function startLab(): void {
  try {
    const lab = new SkyLab(canvas, hud, {
      steps: number('steps', 48),
      lightSteps: number('lightSteps', 6),
      cover: number('coverage', 0.5),
      exposure: number('exposure', 1.0),
      ambient: number('ambient', 1.0),
      erosion: number('erosion', 0.2),
      marchScale: number('march', 0.5),
      fogDistance: number('fog', 2600),
      pitch: (number('pitch', 38) * Math.PI) / 180,
      yaw: (number('yaw', 0) * Math.PI) / 180,
      debugMode: number('dbg', 0),
      classic: !params.has('bevy'),
    });

    boot.textContent = 'baking cloud volumes…';
    lab.init();
    lab.start();

    if (params.has('debug')) {
      (window as unknown as { lut: unknown }).lut = lab.dumpLuts();
    }

    // A pixel probe, so the art can be judged by numbers and not by eye alone.
    (window as unknown as { px: unknown }).px = (x: number, y: number): number[] => {
      const probe = document.createElement('canvas');
      probe.width = canvas.width;
      probe.height = canvas.height;
      const ctx = probe.getContext('2d');
      if (!ctx) return [];
      ctx.drawImage(canvas, 0, 0);
      const data = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return [data[0], data[1], data[2]];
    };

    boot.classList.add('done');
    window.setTimeout(() => boot.remove(), 600);
  } catch (error) {
    fail(error);
  }
}

/** Reads the browser save, if there is a readable one. */
function readSave(): SaveData | null {
  const raw = localStorage.getItem(SAVE_KEY);
  if (!raw) return null;
  try {
    return parseSave(raw);
  } catch {
    return null;
  }
}

/** The game: the walk itself. */
function startGame(): void {
  const seedInput = document.getElementById('seed') as HTMLInputElement;
  const seasonsRow = document.getElementById('seasons') as HTMLElement;
  const startButton = document.getElementById('start') as HTMLButtonElement;
  const resumeButton = document.getElementById('resume') as HTMLButtonElement;
  const clearButton = document.getElementById('clear') as HTMLButtonElement;

  let season: Season = SeasonEnum.Summer;
  const saved = readSave();
  if (saved) {
    seedInput.value = String(saved.seed);
    season = saved.season;
  }

  const labels: Record<Season, string> = {
    [SeasonEnum.Spring]: '春',
    [SeasonEnum.Summer]: '夏',
    [SeasonEnum.Autumn]: '秋',
    [SeasonEnum.Winter]: '冬',
  };
  const buttons = new Map<Season, HTMLButtonElement>();
  for (const option of SEASONS) {
    const button = document.createElement('button');
    button.textContent = labels[option];
    button.addEventListener('click', () => {
      season = option;
      for (const [key, other] of buttons) other.classList.toggle('active', key === option);
    });
    buttons.set(option, button);
    seasonsRow.appendChild(button);
  }
  buttons.get(season)?.classList.add('active');

  resumeButton.disabled = saved === null;
  clearButton.disabled = saved === null;

  hint.textContent = TouchControls.isTouchDevice()
    ? '左半屏拖动：上下走 · 左右转身 · 右半屏拖动：抬头'
    : 'W / S 走 · A / D 转身 · 鼠标抬头 · E / Q 调速 · M 小地图';

  const launch = (restore: SaveData | null): void => {
    boot.textContent = '生成世界…';
    boot.classList.remove('done');
    try {
      const seed = restore ? restore.seed : Number(seedInput.value) >>> 0;
      const gameOptions: GameOptions = {
        seed,
        season: restore ? restore.season : season,
      };
      // The look angles are a debug hook, the way the lab takes them.
      if (params.has('pitch')) gameOptions.pitch = (number('pitch', 0) * Math.PI) / 180;
      if (params.has('yaw')) gameOptions.yaw = (number('yaw', 0) * Math.PI) / 180;
      const at = params.get('at');
      if (at !== null) {
        const [x, z] = at.split(',').map(Number);
        if (Number.isFinite(x) && Number.isFinite(z)) gameOptions.at = { x, z };
      }
      const tier = params.get('quality');
      if (tier !== null && isQualityTier(tier)) gameOptions.tier = tier as QualityTier;
      const lut = params.get('luttype');
      if (lut === 'float' || lut === 'half' || lut === 'byte') gameOptions.lutType = lut;
      const game = new Game(canvas, hud, gameOptions);
      boot.textContent = 'baking cloud volumes…';
      game.init();
      if (restore) game.restore(restore);
      game.start();
      if (params.has('debug')) {
        // A handle for the screenshot tools: the scene's contents are the
        // thing worth checking while the art is still moving.
        (window as unknown as { game: unknown }).game = game;
      }
      if (params.has('diag')) {
        // A phone the screenshot tools cannot reach reports its own health:
        // which LUT type the probe picked, whether each pass's framebuffer
        // is complete, what each pass's target reads. Sent back as a
        // screenshot, it pinpoints the dead link without guessing.
        const pre = document.createElement('pre');
        pre.style.cssText =
          'position:fixed;left:4px;bottom:4px;z-index:99;max-width:96vw;max-height:56vh;'
          + 'overflow:auto;margin:0;padding:4px;font:10px/1.35 monospace;color:#7f7;'
          + 'background:rgba(0,0,0,.65);pointer-events:none;white-space:pre;';
        document.body.appendChild(pre);
        // Every sky program has to have rendered once before the report
        // means anything.
        window.setTimeout(() => {
          try {
            const d = game.diagnoseSky() as {
              lutType?: string;
              fbo?: Record<string, string>;
              pixels?: Record<string, unknown>;
              canvas?: unknown;
            };
            const v = (x: unknown): string => (Array.isArray(x) ? x.join(',') : String(x));
            const px = d.pixels ?? {};
            // Compact and composite-chain first: a phone screenshot clips,
            // so the values that decide between the remaining hypotheses
            // come on the first lines.
            pre.textContent = [
              `v21 lut=${d.lutType} canvas=${v(d.canvas)}`,
              `cloud=${v(px.cloud)} resolve=${v(px.resolve)}`,
              `scene=${v(px.scene)} hist=${v(px.history)}`,
              `skyLut=${v(px.skyLut)} skyMs=${v(px.skyMs)}`,
              `sunLut=${v(px.sunLut)}`,
              `fbo=${Object.entries(d.fbo ?? {})
                .map(([k, s]) => `${k}:${s}`)
                .join(' ')}`,
              consoleErrors.length > 0 ? `err:\n${consoleErrors.join('\n')}` : 'err: none',
            ].join('\n');
          } catch (error) {
            pre.textContent = `diagnose failed: ${String(error)}`;
          }
        }, 4000);
      }
      menu.classList.add('hidden');
      boot.classList.add('done');
      window.setTimeout(() => boot.remove(), 600);

      // The autosave: the world regenerates from the seed, so the save only
      // carries the pose and the exploration.
      window.setInterval(() => {
        localStorage.setItem(SAVE_KEY, serializeSave(game.snapshot()));
      }, 10000);
      window.addEventListener('beforeunload', () => {
        localStorage.setItem(SAVE_KEY, serializeSave(game.snapshot()));
      });
    } catch (error) {
      fail(error);
    }
  };

  startButton.addEventListener('click', () => launch(null));
  resumeButton.addEventListener('click', () => {
    const data = readSave();
    if (data) launch(data);
  });
  clearButton.addEventListener('click', () => {
    localStorage.removeItem(SAVE_KEY);
    resumeButton.disabled = true;
    clearButton.disabled = true;
  });

  menu.classList.remove('hidden');
  boot.classList.add('done');
  window.setTimeout(() => boot.remove(), 600);
}
