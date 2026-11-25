import { SkyLab } from './lab/app';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLElement;
const boot = document.getElementById('boot') as HTMLElement;

const params = new URLSearchParams(location.search);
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
