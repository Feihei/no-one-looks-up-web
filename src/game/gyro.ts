/**
 * The gyroscope look.
 *
 * The phone's look area is a drag, which means the view only moves while a
 * thumb is down. Tilting the phone is the other half of the same intent, and
 * it needs no screen space: the device's front-back tilt drives the pitch at
 * a rate, so the view follows the phone the way it follows the mouse.
 *
 * iOS asks for the motion permission before the first event, and only from a
 * user gesture, so the enable call is async and the button that calls it is
 * the gesture.
 */

/** The tilt beyond which the view starts to move, in degrees. */
const DEAD_ZONE = 6;

/** How fast the view follows the tilt, in degrees of view per degree of tilt. */
const GAIN = 0.6;

/** The fastest the tilt can move the view, in degrees per second. */
const MAX_RATE = 45;

export class GyroLook {
  private enabled = false;
  /** The device's front-back tilt, in degrees. */
  private beta = 0;
  /** The tilt the phone was held at when it was enabled. */
  private reference = 0;
  /** Whether an event has arrived at all. */
  private seen = false;

  /** Whether the device can report its orientation. */
  static supported(): boolean {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  /** Whether the gyroscope is currently driving the view. */
  get active(): boolean {
    return this.enabled;
  }

  /**
   * Asks for the motion permission and starts listening.
   *
   * Returns false when the device has no orientation sensor or the user
   * refused the permission.
   */
  async request(): Promise<boolean> {
    if (!GyroLook.supported()) return false;
    const api = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof api.requestPermission === 'function') {
      const answer = await api.requestPermission();
      if (answer !== 'granted') return false;
    }
    window.addEventListener('deviceorientation', this.onOrientation);
    this.enabled = true;
    this.seen = false;
    return true;
  }

  /** Stops listening and leaves the view where it is. */
  stop(): void {
    window.removeEventListener('deviceorientation', this.onOrientation);
    this.enabled = false;
  }

  /**
   * The rate the view should move at, in degrees per second.
   *
   * Positive raises the view. The reference follows the tilt whenever the
   * phone is held still, so the view does not drift away over a long walk.
   */
  rate(): number {
    if (!this.enabled || !this.seen) return 0;
    const delta = this.beta - this.reference;
    if (Math.abs(delta) < DEAD_ZONE) {
      // Held still: the reference catches up, slowly.
      this.reference += (this.beta - this.reference) * 0.05;
      return 0;
    }
    const over = delta - Math.sign(delta) * DEAD_ZONE;
    // Tilting the top of the phone away lowers beta, and that is looking up.
    return Math.max(-MAX_RATE, Math.min(MAX_RATE, -over * GAIN));
  }

  private readonly onOrientation = (event: DeviceOrientationEvent): void => {
    if (event.beta === null) return;
    this.beta = event.beta;
    if (!this.seen) {
      // The first event is the reference pose.
      this.reference = event.beta;
      this.seen = true;
    }
  };
}
