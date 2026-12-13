/**
 * The sky lab: an art tool for the dusk sky and the volumetric clouds.
 *
 * The pipeline itself lives in `src/render/sky.ts` so the game and the lab
 * share it; the lab keeps a placeholder city, a free camera and the readouts
 * that make a cloud change measurable instead of a matter of opinion.
 */

import * as THREE from 'three';

import { FrameClock } from '../render/frameClock';
import { SkyRenderer, type SkyOptions } from '../render/sky';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SkyLabOptions extends SkyOptions {
  /** Initial camera pitch, radians. */
  pitch?: number;
  /** Initial camera yaw, radians. */
  yaw?: number;
}

export class SkyLab {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sky: SkyRenderer;

  private readonly options: Required<Omit<SkyOptions, 'onEnvironment' | 'lutType' | 'volumetric'>>;
  private readonly pitch0: number;
  private readonly yaw0: number;

  private yaw: number;
  private pitch: number;
  private readonly position = new THREE.Vector3(0, 1.7, 0);
  private readonly keys = new Set<string>();

  private readonly clock = new FrameClock();
  private frames = 0;
  private fpsAccum = 0;
  private fps = 0;
  private readonly hud: HTMLElement;

  constructor(canvas: HTMLCanvasElement, hud: HTMLElement, options: SkyLabOptions = {}) {
    this.options = {
      steps: options.steps ?? 48,
      lightSteps: options.lightSteps ?? 6,
      cover: options.cover ?? 0.5,
      exposure: options.exposure ?? 1.0,
      ambient: options.ambient ?? 1.0,
      erosion: options.erosion ?? 0.2,
      marchScale: options.marchScale ?? 0.5,
      fogDistance: options.fogDistance ?? 2600,
      debugMode: options.debugMode ?? 0,
      classic: options.classic ?? true,
      temporalBlend: options.temporalBlend ?? 0.5,
      grade: options.grade ?? 0,
    };
    this.hud = hud;
    this.pitch0 = options.pitch ?? (38 * Math.PI) / 180;
    this.yaw0 = options.yaw ?? 0;
    this.yaw = this.yaw0;
    this.pitch = this.pitch0;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.5, 80000);
    // The dusk sky is the street's main light: the sun rakes it from the
    // east, the sky fills the shadows.
    this.scene.add(new THREE.HemisphereLight(0x8ea4d8, 0x2a1c12, 1.9));

    this.sky = new SkyRenderer(this.renderer, this.options);
    const sun = new THREE.DirectionalLight(0xffb070, 3.2);
    sun.position.copy(this.sky.sunDirection).multiplyScalar(5000);
    this.scene.add(sun);

    this.buildCity();
    this.bindInput(canvas);
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  private buildCity(): void {
    const rng = mulberry32(0x5eed);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(20000, 64),
      new THREE.MeshStandardMaterial({ color: 0x201b18, roughness: 0.95, metalness: 0.0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    this.scene.add(ground);

    const cells = 26;
    const cellSize = 72;
    const maxInstances = cells * cells * 2;
    const blocks = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0 }),
      maxInstances,
    );
    blocks.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const offset = new THREE.Vector3();
    const color = new THREE.Color();
    let i = 0;

    for (let gx = 0; gx < cells; gx++) {
      for (let gz = 0; gz < cells; gz++) {
        if (rng() < 0.1) continue;
        const count = 1 + Math.floor(rng() * 2);
        for (let k = 0; k < count; k++) {
          const w = 12 + rng() * 22;
          const d = 12 + rng() * 22;
          const tall = rng() < 0.06;
          const h = tall ? 40 + rng() * 50 : 6 + rng() * 26;
          const x = (gx - cells / 2) * cellSize + (rng() - 0.5) * 14;
          const z = (gz - cells / 2) * cellSize + (rng() - 0.5) * 14;
          offset.set(x, h / 2, z);
          scale.set(w, h, d);
          matrix.compose(offset, quat, scale);
          blocks.setMatrixAt(i, matrix);
          const v = 0.16 + rng() * 0.16;
          color.setRGB(v * 1.1, v, v * 1.05);
          blocks.setColorAt(i, color);
          i++;
        }
      }
    }
    blocks.count = i;
    blocks.instanceMatrix.needsUpdate = true;
    if (blocks.instanceColor) blocks.instanceColor.needsUpdate = true;
    this.scene.add(blocks);
  }

  private bindInput(canvas: HTMLCanvasElement): void {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointerup', (e) => {
      dragging = false;
      canvas.releasePointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw -= (e.clientX - lastX) * 0.003;
      this.pitch -= (e.clientY - lastY) * 0.003;
      this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch));
      lastX = e.clientX;
      lastY = e.clientY;
    });

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private updateCamera(dt: number): void {
    const speed = 12 * dt;
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    if (this.keys.has('KeyW')) this.position.addScaledVector(forward, speed);
    if (this.keys.has('KeyS')) this.position.addScaledVector(forward, -speed);
    if (this.keys.has('KeyA')) this.position.addScaledVector(right, -speed);
    if (this.keys.has('KeyD')) this.position.addScaledVector(right, speed);

    this.camera.position.copy(this.position);
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
  }

  private resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.sky.resize();
  }

  /** Reads the LUTs back and reports their ranges, for diagnosing the sky. */
  dumpLuts(): unknown {
    return this.sky.dumpLuts();
  }

  init(): void {
    this.sky.init();
  }

  start(): void {
    this.clock.start();
    const loop = () => {
      requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.updateCamera(dt);

      this.sky.render(this.scene, this.camera, dt);

      this.frames++;
      this.fpsAccum += dt;
      if (this.fpsAccum >= 0.5) {
        this.fps = this.frames / this.fpsAccum;
        this.frames = 0;
        this.fpsAccum = 0;
      }
      this.hud.textContent = [
        `${this.fps.toFixed(0)} fps`,
        `pos ${this.position.x.toFixed(0)} ${this.position.y.toFixed(1)} ${this.position.z.toFixed(0)}`,
        `yaw ${((this.yaw * 180) / Math.PI).toFixed(0)}°  pitch ${((this.pitch * 180) / Math.PI).toFixed(0)}°`,
        `steps ${this.options.steps}  cover ${this.options.cover.toFixed(2)}  march ${this.options.marchScale}`,
        'drag to look · WASD to move',
      ].join('\n');
    };
    loop();
  }
}
