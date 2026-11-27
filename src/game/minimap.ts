/**
 * The minimap HUD (the browser build's port of the Rust
 * `src/plugins/minimap.rs`).
 *
 * The Rust build draws the map with `bevy_ui` nodes; the browser build has
 * no UI tree, so the map is a small 2D canvas over the view. The geometry
 * (which streets are drawn, where the player arrow points) lives in
 * `src/core/minimap.ts`; this file only paints it.
 *
 * The map has no panel of its own -- the street lines sit straight on the
 * dusk sky, in the top-left corner under the status text, the way the
 * original does.
 */

import type { ExploredBitmap } from '../core/explored';
import { EdgeKind, type LayoutGraph } from '../core/layoutGraph';
import {
  MAP_SIZE,
  MARKER_THICKNESS,
  PLAYER_COLOR,
  ROAD_COLOR,
  ROAD_THICKNESS,
  exploredSegments,
  playerArrow,
  worldToMap,
} from '../core/minimap';

/** Road tiers, in the order they are painted (quietest first). */
const TIERS: readonly EdgeKind[] = [EdgeKind.Lane, EdgeKind.Street, EdgeKind.Arterial];

export class MinimapHud {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** The street pieces of the current explored set, one path per tier. */
  private readonly layers = new Map<EdgeKind, Path2D>();
  /** Explored-chunk count the current street paths were built for. */
  private builtFor = -1;
  private visible = true;
  /** Device pixels per design pixel (device ratio times the css scale). */
  private scale = 1;

  constructor(private readonly graph: LayoutGraph) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'minimap';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('the minimap needs a 2D canvas');
    this.ctx = ctx;
    const stack = document.getElementById('hud-stack');
    // Only one map at a time: a second game instance would otherwise leave
    // two canvases with the same id in the same corner.
    document.getElementById('minimap')?.remove();
    (stack ?? document.body).appendChild(this.canvas);
    this.resize();
  }

  /** Whether the map is on screen. */
  get isVisible(): boolean {
    return this.visible;
  }

  /** Shows or hides the map. */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.canvas.classList.toggle('hidden', !visible);
    if (visible) this.resize();
  }

  /** Flips the map's visibility (the `M` key). */
  toggle(): void {
    this.setVisible(!this.visible);
  }

  /** Forces the streets to be rebuilt on the next update (after a load). */
  invalidate(): void {
    this.builtFor = -1;
  }

  /** Matches the backing store to the canvas' css size. */
  resize(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const css = this.canvas.clientWidth || MAP_SIZE;
    this.canvas.width = Math.round(css * ratio);
    this.canvas.height = Math.round(css * ratio);
    this.scale = ratio * (css / MAP_SIZE);
  }

  /**
   * Draws the map for the current pose.
   *
   * The streets are rebuilt only when a new chunk was explored; the player
   * arrow moves every frame.
   */
  update(x: number, z: number, yaw: number, explored: ExploredBitmap): void {
    if (!this.visible) return;
    if (explored.length !== this.builtFor) {
      this.rebuild(explored);
      this.builtFor = explored.length;
    }

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // Everything below is drawn in the map's own 240 x 240 design space.
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.lineCap = 'butt';

    for (const tier of TIERS) {
      const path = this.layers.get(tier);
      if (!path) continue;
      ctx.lineWidth = ROAD_THICKNESS[tier];
      ctx.strokeStyle = ROAD_COLOR[tier];
      ctx.stroke(path);
    }

    ctx.beginPath();
    for (const stroke of playerArrow(x, z, yaw)) {
      ctx.moveTo(stroke.from.x, stroke.from.y);
      ctx.lineTo(stroke.to.x, stroke.to.y);
    }
    ctx.lineWidth = MARKER_THICKNESS;
    ctx.strokeStyle = PLAYER_COLOR;
    ctx.stroke();
  }

  /** Rebuilds the street paths from the explored set. */
  private rebuild(explored: ExploredBitmap): void {
    const layers = new Map<EdgeKind, Path2D>();
    for (const tier of TIERS) layers.set(tier, new Path2D());
    for (const segment of exploredSegments(this.graph, explored)) {
      const from = worldToMap(segment.from.x, segment.from.y);
      const to = worldToMap(segment.to.x, segment.to.y);
      const path = layers.get(segment.tier);
      if (!path) continue;
      path.moveTo(from.x, from.y);
      path.lineTo(to.x, to.y);
    }
    this.layers.clear();
    for (const [tier, path] of layers) this.layers.set(tier, path);
  }
}
