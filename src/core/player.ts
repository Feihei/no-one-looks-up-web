/**
 * Kinematic player controller (port of the Rust `src/player/mod.rs`).
 *
 * The walker is a point with a circle of `PLAYER_RADIUS`, moved
 * kinematically and then pushed out of the solid blocks. Godot's
 * `move_and_slide` becomes "substep the move, resolve each substep", which
 * is what keeps a fast walker from tunnelling through a block edge thinner
 * than one frame's step.
 *
 * Design constraints (ADR-0001) that shape this module:
 *
 * - First person, forever looking up: pitch is clamped to 22.55-60°.
 * - The body turns with A/D at a fixed rate; the camera adds a small ±10°
 *   yaw offset so glancing sideways never turns the body.
 * - No jump, no sprint, no FOV change; walking speed 1.2-2.0 m/s adjustable
 *   in game, with acceleration so starting/stopping is not instant.
 */

import type { CollisionIndex } from './collision';
import { PLAYER_RADIUS } from './collision';

const DEG = Math.PI / 180;

/** Eye height above the ground. */
export const EYE_HEIGHT = 1.65;

/** Walking speed bounds and step. */
export const MIN_WALK_SPEED = 1.2;
export const MAX_WALK_SPEED = 2.0;
export const DEFAULT_WALK_SPEED = 1.5;
export const SPEED_STEP = 0.1;

/** Acceleration towards the target speed (m/s²). */
export const ACCELERATION = 8.0;

/** Body turn rate for A/D (degrees per second). */
export const TURN_SPEED_DEG = 60.0;

/** Mouse sensitivity (degrees per pixel). */
export const MOUSE_SENSITIVITY = 0.15;

/**
 * Pitch is clamped to looking up between 22.55° and 60°. The floor is the
 * lowest angle at which the horizon is just visible without any ground: the
 * bottom edge of the frame (45° vertical FOV) then grazes the horizon line,
 * which dips only 0.041° below level at a 1.65 m eye height. Everything in
 * frame is sky/atmosphere; the ground never appears.
 */
export const MIN_PITCH_DEG = 22.55;
export const MAX_PITCH_DEG = 60.0;

/** Camera yaw offset around the body's facing (degrees, ±). */
export const MAX_YAW_OFFSET_DEG = 10.0;

/**
 * The movement intent of one frame.
 *
 * Both axes are analog: the keyboard produces -1, 0 or 1, the phone's thumb
 * stick produces anything in between. The Rust build has only keys, so its
 * boolean version is the special case of this one.
 */
export interface WalkInput {
  /** Forward intent: +1 walks ahead, -1 walks back. */
  forward: number;
  /** Turn intent: +1 turns left, -1 turns right. */
  turn: number;
}

export class PlayerBody {
  /** Current walking speed (m/s), adjustable between the bounds above. */
  walkSpeed = DEFAULT_WALK_SPEED;
  /** Body facing (radians). A/D change this; the mouse does not. */
  yaw = 0;
  /** Current horizontal speed along the facing (m/s), for acceleration. */
  forwardSpeed = 0;
  /** Camera pitch (radians), clamped to the looking-up band. */
  pitch = MAX_PITCH_DEG * DEG;
  /** Camera yaw offset around the body facing (radians, ±10°). */
  yawOffset = 0;
  /** Eye position in world XZ. */
  position = { x: 0, z: 0 };

  /** Clamps pitch into the allowed looking-up band. */
  static clampPitch(pitch: number): number {
    return Math.min(MAX_PITCH_DEG * DEG, Math.max(MIN_PITCH_DEG * DEG, pitch));
  }

  /** Unit direction the body walks in (world XZ, camera pitch ignored). */
  forward(): { x: number; z: number } {
    // Yaw 0 faces -Z.
    return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
  }

  /** The camera's yaw: the body facing plus the glance offset. */
  cameraYaw(): number {
    return this.yaw + this.yawOffset;
  }

  /** Mouse look: only vertical motion, setting the pitch. */
  look(deltaY: number): void {
    this.pitch = PlayerBody.clampPitch(this.pitch - deltaY * MOUSE_SENSITIVITY * DEG);
  }

  /** Touch look: the drag, already in degrees. */
  lookDegrees(deltaDeg: number): void {
    this.pitch = PlayerBody.clampPitch(this.pitch - deltaDeg * DEG);
  }

  /** Nudges the walk speed by one step, staying inside its bounds. */
  adjustSpeed(steps: number): void {
    this.walkSpeed = Math.min(
      MAX_WALK_SPEED,
      Math.max(MIN_WALK_SPEED, this.walkSpeed + steps * SPEED_STEP),
    );
  }

  /**
   * Turns, walks and resolves the move against the solid blocks.
   *
   * Collision is applied in substeps no longer than half the player radius,
   * so a frame's travel can never skip over a block edge (tunnelling).
   */
  step(dt: number, input: WalkInput, collision: CollisionIndex): void {
    const turn = Math.min(1, Math.max(-1, input.turn));
    this.yaw += turn * TURN_SPEED_DEG * DEG * dt;

    const walk = Math.min(1, Math.max(-1, input.forward));
    const target = walk * this.walkSpeed;
    this.forwardSpeed = approach(this.forwardSpeed, target, ACCELERATION * dt);

    const dir = this.forward();
    const travel = this.forwardSpeed * dt;
    if (Math.abs(travel) > Number.EPSILON) {
      const steps = Math.max(1, Math.ceil(Math.abs(travel) / (PLAYER_RADIUS * 0.5)));
      const step = travel / steps;
      for (let i = 0; i < steps; i++) {
        const next = { x: this.position.x + dir.x * step, y: this.position.z + dir.z * step };
        const fixed = collision.resolve(next, PLAYER_RADIUS);
        this.position.x = fixed.x;
        this.position.z = fixed.y;
      }
    }
  }
}

/** Moves `value` towards `target` by at most `maxDelta`. */
export function approach(value: number, target: number, maxDelta: number): number {
  const delta = target - value;
  if (Math.abs(delta) <= maxDelta) return target;
  return value + Math.sign(delta) * maxDelta;
}
