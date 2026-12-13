/**
 * The game: the walk itself.
 *
 * The scene is the Rust build's world (the same layout, the same placement
 * rules, the same negative-space streets) rendered through the sky pipeline
 * the lab validates. The player is the Rust build's kinematic walker: the
 * body turns with A/D, the mouse only raises the view into the looking-up
 * band, and the collision is the same block polygon push-out.
 */

import * as THREE from 'three';

import { cutCovers, planBand } from '../core/band';
import { CollisionIndex } from '../core/collision';
import { chunkKey, ExploredBitmap } from '../core/explored';
import {
  DEV_SEASON_AUTUMN,
  DEV_SEASON_SPRING,
  DEV_SEASON_SUMMER,
  DEV_SEASON_WINTER,
  MINIMAP_TOGGLE,
  MOVE_BACKWARD,
  MOVE_FORWARD,
  SPEED_DOWN,
  SPEED_UP,
  TURN_LEFT,
  TURN_RIGHT,
} from '../core/input';
import { PlayerBody, EYE_HEIGHT } from '../core/player';
import { planOverhead } from '../core/overhead';
import { planBuildings, planTrees, treeSpecies, treeVariant } from '../core/placement';
import { planStreetFurniture, type StreetFurniture } from '../core/props';
import { generateWorld, spawnPoint } from '../core/pathNetwork';
import { applyRingCuts, planRingCuts } from '../core/ring';
import { type SaveData, captureSave } from '../core/save';
import { type Season, Season as SeasonEnum, seasonParams } from '../core/season';
import { buildCity } from '../render/city';
import { FrameClock } from '../render/frameClock';
import { OverheadProps } from '../render/overhead';
import { StreetProps } from '../render/props';
import { SkyRenderer } from '../render/sky';
import { TreeField } from '../render/trees';
import { detectQualityTier, qualitySettings, type QualitySettings, type QualityTier } from './quality';
import { MinimapHud } from './minimap';
import { TouchControls } from './touch';
import { GyroLook } from './gyro';

export interface GameOptions {
  /** World seed. */
  seed: number;
  /** Season of the run (fixed for the whole walk). */
  season: Season;
  /** Quality tier; detected from the device when it is not given. */
  tier?: QualityTier;
  /** Forces the sky LUT data type (`?luttype=`), for device diagnosis. */
  lutType?: 'float' | 'half' | 'byte';
  /** Initial camera pitch in radians; clamped to the looking-up band. */
  pitch?: number;
  /** Initial body yaw in radians. */
  yaw?: number;
  /** Initial position, overriding the spawn point (a debug hook). */
  at?: { x: number; z: number };
}

/** The options the game runs with, after the defaults are filled in. */
interface ResolvedOptions {
  seed: number;
  season: Season;
  quality: QualitySettings;
  pitch: number | undefined;
  yaw: number | undefined;
}

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sky: SkyRenderer;

  private readonly body = new PlayerBody();
  private readonly collision: CollisionIndex;
  private readonly explored = new ExploredBitmap();
  private readonly keys = new Set<string>();
  private touch: TouchControls | null = null;
  private gyro: GyroLook | null = null;

  private readonly clock = new FrameClock();
  private frames = 0;
  private fpsAccum = 0;
  private fps = 0;
  private complete = false;

  private readonly hud: HTMLElement;
  private readonly options: ResolvedOptions;
  private readonly props: StreetProps;
  private readonly overhead: OverheadProps;
  private readonly furniture: StreetFurniture;
  private readonly trees: TreeField;
  private readonly minimap: MinimapHud;

  constructor(canvas: HTMLCanvasElement, hud: HTMLElement, options: GameOptions) {
    this.hud = hud;
    const tier = options.tier ?? detectQualityTier();
    const quality = qualitySettings(tier);
    this.options = {
      seed: options.seed,
      season: options.season,
      quality,
      pitch: options.pitch,
      yaw: options.yaw,
    };

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, quality.pixelRatio) * quality.resolutionScale,
    );
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;

    // The Bevy build's default vertical field of view; the looking-up band
    // was tuned against it.
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 80000);

    this.sky = new SkyRenderer(this.renderer, {
      steps: quality.steps,
      lightSteps: quality.lightSteps,
      marchScale: quality.marchScale,
      volumetric: quality.volumetricClouds,
      lutType: options.lutType,
      cover: 0.5,
      // The ozone layer eats a good part of the green out of the sunlight on
      // its long way in, so the physical sky comes out darker than the
      // scattering-only one did. The exposure puts the brightness back where
      // the street was tuned for.
      exposure: 1.5,
      // The environment is rebaked on a cover change, and the rebake hands
      // back a new texture; the scene has to follow it or the light stays
      // frozen at the previous bake.
      onEnvironment: (texture) => {
        this.scene.environment = texture;
      },
    });

    // The dusk sky is the street's main light: the sun rakes it from the
    // east, the sky fills the shadows. The environment map does the filling
    // once it is baked, so the hemisphere light only carries the ground
    // bounce.
    this.scene.add(new THREE.HemisphereLight(0x8ea4d8, 0x2a1c12, 0.5));
    // The sun sits 2.6 degrees above the horizon, so it is a grazing light:
    // it reaches the street almost sideways (N.L on the ground is sin 2.6
    // degrees) and only the facades that face it get the beam. A strong key
    // there turned those facades into a lit brown wash and the skyline
    // stopped reading as a silhouette, so the beam is kept low: the walls
    // keep a warm edge and the buildings stay a dark mass.
    //
    // It is lower than it used to be (1.2) because the sky's own light got
    // stronger when the scattering was integrated properly: with the ozone
    // layer in the atmosphere the dusk sky is a real source now, and a 1.2
    // beam on top of it put the lit facade at 15% of the sky instead of the
    // 13% the silhouette wants.
    const sun = new THREE.DirectionalLight(0xffb070, 0.6);
    sun.position.copy(this.sky.sunDirection).multiplyScalar(5000);
    this.scene.add(sun);

    const { graph } = generateWorld(this.options.seed);
    // Remove a few ring edges from the network, then let the band step forward
    // over the corridors they leave: the outer boundary is a recessed outline
    // (U stretches and an L corner), not four straight sides.
    const cuts = planRingCuts(graph, this.options.seed);
    applyRingCuts(graph, cuts);
    const band = planBand(this.options.seed, cuts);
    this.collision = new CollisionIndex(graph, band.squares, band.cuts);
    // The minimap reads the same graph the city is built from, so the streets
    // it draws are the streets the player walks.
    this.minimap = new MinimapHud(graph);
    const buildings = planBuildings(graph, this.options.seed);
    // Band trees (alley trees, corner groves, pocket-square trees) are part of
    // the band plan; merge them into the tree field so they actually render.
    const bandTrees = band.trees
      .filter((tree) => !cutCovers(tree.x, tree.z, band.cuts, 3))
      .map((tree, index) => ({
        x: tree.x,
        z: tree.z,
        height: tree.height,
        radius: tree.radius,
        species: treeSpecies(tree.x, tree.z, false, index),
        variant: treeVariant(tree.x, tree.z, index),
        forest: false,
      }));
    const streetTrees = planTrees(graph, this.options.seed).filter(
      (tree) => !cutCovers(tree.x, tree.z, band.cuts, 3),
    );
    const trees = [...streetTrees, ...bandTrees];
    buildCity(this.scene, {
      buildings,
      band,
      season: seasonParams(this.options.season),
    });
    this.trees = new TreeField(trees, seasonParams(this.options.season), {
      cardsPerCluster: quality.treeCards,
    });
    this.scene.add(this.trees.object);
    this.furniture = planStreetFurniture(graph, this.options.seed, (x, z) =>
      cutCovers(x, z, band.cuts, 1),
    );
    this.props = new StreetProps(this.furniture, this.scene);
    // The cross-street layer: the cables that cross a street and the gantries
    // thrown up over it. It reads the trees off the placement plan, so it is
    // planned after them.
    this.overhead = new OverheadProps(
      planOverhead(graph, this.options.seed, trees),
      this.scene,
    );

    const spawn = spawnPoint(graph, this.options.seed);
    this.body.position = options.at ? { ...options.at } : { x: spawn.pos.x, z: spawn.pos.y };
    this.body.yaw = options.yaw ?? spawn.yaw;
    if (options.pitch !== undefined) {
      this.body.pitch = PlayerBody.clampPitch(options.pitch);
    }

    this.bindInput(canvas);
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  /** Bakes the cloud volumes and the sky LUTs. */
  init(): void {
    this.sky.init();
    // The street is lit by the sky itself, the way the Bevy build's
    // atmosphere environment light lights it.
    this.scene.environment = this.sky.environment;
    // The sky's own radiance is dim, and the walls have to stay silhouette
    // dark: the Bevy build's look is dark facades with the lit windows
    // carrying themselves. The fill is kept close to the sky's own level.
    this.scene.environmentIntensity = 1.0;
  }

  /** The sky pipeline's per-pass health report, for a phone the tools cannot reach. */
  diagnoseSky(): Record<string, unknown> {
    return this.sky.diagnose();
  }

  private bindInput(canvas: HTMLCanvasElement): void {
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code === SPEED_UP) this.body.adjustSpeed(1);
      if (e.code === SPEED_DOWN) this.body.adjustSpeed(-1);
      if (e.code === MINIMAP_TOGGLE) this.minimap.toggle();
      if (
        e.code === DEV_SEASON_SPRING ||
        e.code === DEV_SEASON_SUMMER ||
        e.code === DEV_SEASON_AUTUMN ||
        e.code === DEV_SEASON_WINTER
      ) {
        this.setSeason(e.code);
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    // The mouse only raises the view; the body turns with A/D.
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.body.look(e.movementY);
    });
    canvas.addEventListener('click', () => {
      if (document.pointerLockElement !== canvas) void canvas.requestPointerLock();
    });

    // The phone has no keys: the left half of the screen is the thumb stick,
    // the right half raises the view, and the toolbar carries the speed and
    // the gyroscope.
    if (TouchControls.isTouchDevice()) {
      this.touch = new TouchControls(canvas, {
        onLook: (deltaDegrees) => this.body.lookDegrees(deltaDegrees),
        onSpeed: (steps) => this.body.adjustSpeed(steps),
        onGyro: () => void this.toggleGyro(),
        onMinimap: () => this.minimap.toggle(),
      });
      this.gyro = new GyroLook();
    }
  }

  /**
   * Turns the gyroscope look on and off.
   *
   * The permission prompt only appears on a user gesture, so this runs from
   * the button that the player pressed.
   */
  private async toggleGyro(): Promise<void> {
    if (!this.gyro) return;
    if (this.gyro.active) {
      this.gyro.stop();
      return;
    }
    await this.gyro.request();
  }

  /** Swaps the season (development shortcut): the tint follows the trees. */
  private setSeason(code: string): void {
    const map: Record<string, Season> = {
      [DEV_SEASON_SPRING]: SeasonEnum.Spring,
      [DEV_SEASON_SUMMER]: SeasonEnum.Summer,
      [DEV_SEASON_AUTUMN]: SeasonEnum.Autumn,
      [DEV_SEASON_WINTER]: SeasonEnum.Winter,
    };
    const season = map[code];
    if (!season) return;
    this.options.season = season;
    this.trees.setSeason(seasonParams(season));
  }

  private resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.sky.resize();
    // The wires keep a screen-space minimum width, so they need the size of a
    // device pixel: the drawing buffer's height, not the CSS one.
    const buffer = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.props.setViewport(buffer.y, this.camera.fov);
    this.overhead.setViewport(buffer.y, this.camera.fov);
    this.minimap.resize();
  }

  /** The walker's state, for the HUD and the save. */
  get state(): {
    position: { x: number; z: number };
    yaw: number;
    pitch: number;
    speed: number;
    explored: number;
    total: number;
    complete: boolean;
  } {
    return {
      position: { ...this.body.position },
      yaw: this.body.yaw,
      pitch: this.body.pitch,
      speed: this.body.walkSpeed,
      explored: this.explored.length,
      total: this.explored.total,
      complete: this.complete,
    };
  }

  /** The scene, so the screenshot tools can look at what was built. */
  get world(): THREE.Scene {
    return this.scene;
  }

  /** The draw-call and triangle counters, for the screenshot tools. */
  get renderInfo(): { calls: number; triangles: number; programs: number } {
    const info = this.renderer.info;
    return {
      calls: info.render.calls,
      triangles: info.render.triangles,
      programs: info.programs?.length ?? 0,
    };
  }

  /** The street furniture plan, for the screenshot tools. */
  get streetFurniture(): StreetFurniture {
    return this.furniture;
  }

  /** The save payload of the current run. */
  snapshot(): SaveData {    return captureSave(
      this.options.seed,
      this.options.season,
      this.explored,
      [this.body.position.x, this.body.position.z],
      this.body.cameraYaw(),
    );
  }

  /** Restores a save: the pose and the exploration bitmap. */
  restore(data: SaveData): void {
    this.body.position = { x: data.playerPos[0], z: data.playerPos[1] };
    this.body.yaw = data.playerYaw;
    this.explored.load(data.explored.map(([x, z]) => ({ x, z })));
    // The loaded map replaces the walked one, so the streets are drawn again.
    this.minimap.invalidate();
  }

  start(): void {
    this.clock.start();
    const loop = () => {
      requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.1);

      this.body.step(
        dt,
        {
          forward:
            (this.keys.has(MOVE_FORWARD) ? 1 : 0) -
            (this.keys.has(MOVE_BACKWARD) ? 1 : 0) +
            (this.touch?.state.forward ?? 0),
          turn:
            (this.keys.has(TURN_LEFT) ? 1 : 0) -
            (this.keys.has(TURN_RIGHT) ? 1 : 0) +
            (this.touch?.state.turn ?? 0),
        },
        this.collision,
      );

      // Exploration follows the walker, not the camera: a chunk counts once
      // it has been inside the active window.
      const key = chunkKey(this.body.position.x, this.body.position.z);
      this.explored.mark(key);
      if (!this.complete && this.explored.isComplete) this.complete = true;

      this.camera.position.set(this.body.position.x, EYE_HEIGHT, this.body.position.z);
      this.camera.rotation.set(this.body.pitch, this.body.cameraYaw(), 0, 'YXZ');
      this.camera.updateMatrixWorld();

      this.props.update(this.camera.position);
      // The minimap draws the streets walked so far plus the player's arrow.
      this.minimap.update(
        this.body.position.x,
        this.body.position.z,
        this.body.yaw,
        this.explored,
      );
      // Places the trees for this frame (per-instance frustum cull + distance
      // tier), then bakes a few batches if a season swap is in flight.
      this.trees.update(this.camera);

      // The gyroscope drives the view while the look area is idle: a drag
      // always wins, and it suspends the tilt for a moment afterwards.
      if (this.gyro?.active && this.touch) {
        const sinceLook = performance.now() - this.touch.lastLookAt;
        if (sinceLook > 1200) {
          const rate = this.gyro.rate();
          if (rate !== 0) this.body.lookDegrees(-rate * dt);
        }
      }

      this.sky.render(this.scene, this.camera, dt);

      this.frames++;
      this.fpsAccum += dt;
      if (this.fpsAccum >= 0.5) {
        this.fps = this.frames / this.fpsAccum;
        this.frames = 0;
        this.fpsAccum = 0;
      }
      this.updateHud();
    };
    loop();
  }

  private updateHud(): void {
    const s = this.state;
    const lines = [
      `${this.fps.toFixed(0)} fps`,
      `位置 ${s.position.x.toFixed(0)}  ${s.position.z.toFixed(0)}`,
      `探索 ${s.explored}/${s.total}  ${((s.explored / s.total) * 100).toFixed(1)}%`,
      `季节 ${this.options.season}  速度 ${s.speed.toFixed(1)} m/s`,
      `仰角 ${((s.pitch * 180) / Math.PI).toFixed(1)}°`,
    ];
    if (this.complete) lines.push('这一片天你已经走完了。');
    this.hud.textContent = lines.join('\n');
  }
}
