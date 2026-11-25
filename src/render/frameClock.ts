/**
 * The frame clock: how long the last frame took.
 *
 * THREE.Clock is deprecated in three r187, and the replacement it points at
 * (THREE.Timer) is not part of the core module in this version. The loop
 * keeps its own timestamp instead: performance.now() is the same clock the
 * browser schedules the frame against, so the delta is what it was, without
 * the deprecation warning on every load.
 */
export class FrameClock {
  private last = performance.now();

  /** Restarts the clock, so the next frame measures a full frame. */
  start(): void {
    this.last = performance.now();
  }

  /** The seconds since the previous call. */
  getDelta(): number {
    const now = performance.now();
    const delta = (now - this.last) / 1000;
    this.last = now;
    return delta;
  }
}
