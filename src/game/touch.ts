/**
 * Touch controls: a thumb stick and a look area.
 *
 * The desktop build walks with W/S, turns with A/D and raises the view with
 * the mouse. A phone has none of those, so the left half of the screen
 * becomes a thumb stick (up/down walk, left/right turn — the design has no
 * strafing) and the right half becomes the look area (vertical drag only,
 * the same pitch-only rule the mouse follows).
 *
 * The stick is a fixed-position pad that recentres on the first touch, so the
 * player never has to find it.
 */

/** The stick's axes, both in -1..1. */
export interface TouchState {
  /** Forward intent: +1 walks ahead, -1 walks back. */
  forward: number;
  /** Turn intent: +1 turns left, -1 turns right. */
  turn: number;
}

/** What the touch overlay reports to the game. */
export interface TouchOptions {
  /** The look area was dragged: the delta, in degrees. */
  onLook: (deltaDegrees: number) => void;
  /** The speed buttons were pressed: -1 is slower, +1 is faster. */
  onSpeed?: (steps: number) => void;
  /** The gyroscope button was pressed. */
  onGyro?: () => void;
  /** The minimap button was pressed: the map shows or hides. */
  onMinimap?: () => void;
}

/** How far the thumb may travel, in CSS pixels, before the stick is full. */
const STICK_RADIUS = 64;
/** Below this fraction of the radius the stick reads as centred. */
const DEAD_ZONE = 0.14;
/** Degrees of pitch per pixel of drag. */
const LOOK_DEG_PER_PX = 0.12;

export class TouchControls {
  /** The current stick state, read by the game every frame. */
  readonly state: TouchState = { forward: 0, turn: 0 };

  /** When the look area was last dragged, in milliseconds. */
  lastLookAt = 0;

  private stickPointer: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private lookPointer: number | null = null;
  private lookLastY = 0;

  private readonly pad: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly onLook: (deltaDegrees: number) => void;

  constructor(
    private readonly surface: HTMLElement,
    options: TouchOptions,
  ) {
    this.onLook = options.onLook;
    this.pad = document.createElement('div');
    this.pad.className = 'touch-pad';
    this.knob = document.createElement('div');
    this.knob.className = 'touch-knob';
    this.pad.appendChild(this.knob);
    document.body.appendChild(this.pad);

    this.tools = document.createElement('div');
    this.tools.className = 'touch-tools';
    this.tools.appendChild(this.makeButton('慢', () => options.onSpeed?.(-1)));
    this.tools.appendChild(this.makeButton('快', () => options.onSpeed?.(1)));
    this.tools.appendChild(this.makeButton('地图', () => options.onMinimap?.()));
    this.tools.appendChild(this.makeButton('陀螺仪', () => options.onGyro?.()));
    document.body.appendChild(this.tools);

    surface.addEventListener('pointerdown', this.onDown);
    surface.addEventListener('pointermove', this.onMove);
    surface.addEventListener('pointerup', this.onUp);
    surface.addEventListener('pointercancel', this.onUp);
    surface.addEventListener('contextmenu', this.onContextMenu);
  }

  /** One of the small buttons of the touch overlay. */
  private makeButton(label: string, action: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.className = 'touch-button';
    button.textContent = label;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      action();
    });
    return button;
  }

  /** Removes the pad and unbinds the listeners. */
  dispose(): void {
    this.surface.removeEventListener('pointerdown', this.onDown);
    this.surface.removeEventListener('pointermove', this.onMove);
    this.surface.removeEventListener('pointerup', this.onUp);
    this.surface.removeEventListener('pointercancel', this.onUp);
    this.surface.removeEventListener('contextmenu', this.onContextMenu);
    this.pad.remove();
    this.tools.remove();
  }

  /**
   * Whether the device is driven by touch rather than by a mouse.
   *
   * The *primary* pointer decides, not whether the device can be touched: a
   * laptop with a touchscreen still has a mouse, and the overlay would sit
   * on top of the very sky the player came to look at. The touch points are
   * only the fallback, for the browsers without the pointer media query.
   */
  static isTouchDevice(): boolean {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
    if (coarse !== undefined) return coarse;
    return (navigator.maxTouchPoints ?? 0) > 0;
  }

  private readonly onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private readonly onDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse') return;
    const half = window.innerWidth * 0.5;
    if (event.clientX < half) {
      if (this.stickPointer !== null) return;
      this.stickPointer = event.pointerId;
      this.stickOrigin = { x: event.clientX, y: event.clientY };
      this.place(event.clientX, event.clientY);
    } else {
      if (this.lookPointer !== null) return;
      this.lookPointer = event.pointerId;
      this.lookLastY = event.clientY;
    }
    this.surface.setPointerCapture(event.pointerId);
  };

  private readonly onMove = (event: PointerEvent): void => {
    if (event.pointerId === this.stickPointer) {
      this.place(event.clientX, event.clientY);
    } else if (event.pointerId === this.lookPointer) {
      const delta = event.clientY - this.lookLastY;
      this.lookLastY = event.clientY;
      if (delta !== 0) {
        this.lastLookAt = performance.now();
        this.onLook(delta * LOOK_DEG_PER_PX);
      }
    }
  };

  private readonly onUp = (event: PointerEvent): void => {
    if (event.pointerId === this.stickPointer) {
      this.stickPointer = null;
      this.state.forward = 0;
      this.state.turn = 0;
      this.knob.style.transform = 'translate(0px, 0px)';
      this.pad.classList.remove('active');
    } else if (event.pointerId === this.lookPointer) {
      this.lookPointer = null;
    }
  };

  /** Moves the knob and reads the stick's axes. */
  private place(x: number, y: number): void {
    const dx = x - this.stickOrigin.x;
    const dy = y - this.stickOrigin.y;
    const distance = Math.hypot(dx, dy);
    const scale = distance > STICK_RADIUS ? STICK_RADIUS / distance : 1;
    const knobX = this.stickOrigin.x + dx * scale;
    const knobY = this.stickOrigin.y + dy * scale;

    this.pad.style.left = `${this.stickOrigin.x}px`;
    this.pad.style.top = `${this.stickOrigin.y}px`;
    this.knob.style.transform = `translate(${knobX - this.stickOrigin.x}px, ${
      knobY - this.stickOrigin.y
    }px)`;
    this.pad.classList.add('active');

    const nx = (dx * scale) / STICK_RADIUS;
    const ny = (dy * scale) / STICK_RADIUS;
    const dead = (value: number): number =>
      Math.abs(value) < DEAD_ZONE ? 0 : (value - Math.sign(value) * DEAD_ZONE) / (1 - DEAD_ZONE);
    // Up on the screen is forward; left is a left turn.
    this.state.forward = -dead(ny);
    this.state.turn = -dead(nx);
  }
}
