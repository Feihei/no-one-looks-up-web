import { describe, expect, it } from 'vitest';

import { CollisionIndex, PLAYER_RADIUS } from './collision';
import { type LayoutGraph, BlockType } from './layoutGraph';
import {
  DEFAULT_WALK_SPEED,
  MAX_WALK_SPEED,
  MAX_PITCH_DEG,
  MIN_PITCH_DEG,
  MIN_WALK_SPEED,
  PlayerBody,
  SPEED_STEP,
  approach,
} from './player';

const DEG = Math.PI / 180;

/** A world with one rectangular block, standing in for a wall. */
function wallWorld(minX: number): LayoutGraph {
  return {
    bounds: { x: 800, y: 800 },
    nodes: [],
    edges: [],
    blocks: [
      {
        id: 0,
        kind: BlockType.OldCity,
        cells: [],
        streetWidth: 8,
        isOuter: false,
        polygon: [
          { x: minX, y: 0 },
          { x: minX + 100, y: 0 },
          { x: minX + 100, y: 800 },
          { x: minX, y: 800 },
        ],
        perimeter: [],
        edgeInsets: [],
        children: [],
      },
    ],
  };
}

describe('player body', () => {
  it('clamps the pitch to the looking-up band', () => {
    expect(Math.abs(PlayerBody.clampPitch(-30 * DEG) - MIN_PITCH_DEG * DEG)).toBeLessThan(1e-6);
    expect(Math.abs(PlayerBody.clampPitch(Math.PI / 2) - MAX_PITCH_DEG * DEG)).toBeLessThan(1e-6);
    const inside = 50 * DEG;
    expect(Math.abs(PlayerBody.clampPitch(inside) - inside)).toBeLessThan(1e-6);
  });

  it('follows the yaw when walking', () => {
    const body = new PlayerBody();
    let f = body.forward();
    expect(Math.abs(f.x)).toBeLessThan(1e-6);
    expect(Math.abs(f.z + 1)).toBeLessThan(1e-6);
    body.yaw = Math.PI / 2;
    f = body.forward();
    expect(Math.abs(f.x + 1)).toBeLessThan(1e-6);
    expect(Math.abs(f.z)).toBeLessThan(1e-6);
  });

  it('keeps the glance offset out of the walk direction', () => {
    const body = new PlayerBody();
    const before = body.forward();
    body.yawOffset = (10 * Math.PI) / 180;
    expect(body.forward()).toEqual(before);
    expect(body.cameraYaw()).not.toEqual(body.yaw);
  });

  it('keeps the speed steps inside the bounds', () => {
    const body = new PlayerBody();
    expect(body.walkSpeed).toEqual(DEFAULT_WALK_SPEED);
    for (let i = 0; i < 20; i++) body.adjustSpeed(1);
    expect(body.walkSpeed).toBeCloseTo(MAX_WALK_SPEED, 6);
    for (let i = 0; i < 40; i++) body.adjustSpeed(-1);
    expect(Math.abs(body.walkSpeed - MIN_WALK_SPEED)).toBeLessThan(1e-6);
    expect(SPEED_STEP).toBeCloseTo(0.1);
  });

  it('accelerates at the right rate', () => {
    expect(Math.abs(approach(0, 1.5, 0.1) - 0.1)).toBeLessThan(1e-6);
    expect(Math.abs(approach(1.45, 1.5, 0.1) - 1.5)).toBeLessThan(1e-6);
    expect(Math.abs(approach(0, -1.5, 0.1) + 0.1)).toBeLessThan(1e-6);
  });

  it('takes an analog walk intent', () => {
    const collision = new CollisionIndex(wallWorld(200));
    const body = new PlayerBody();
    body.yaw = -Math.PI / 2;
    body.position = { x: 190, z: 400 };
    // Half intent walks at half the speed, so the walker covers half the
    // distance of a full-intent walk in the same time.
    const half = new PlayerBody();
    half.yaw = -Math.PI / 2;
    half.position = { x: 190, z: 400 };
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) {
      body.step(dt, { forward: 1, turn: 0 }, collision);
      half.step(dt, { forward: 0.5, turn: 0 }, collision);
    }
    expect(body.position.x - 190).toBeGreaterThan(half.position.x - 190);
  });

  it('turns by the analog turn intent', () => {
    const collision = new CollisionIndex(wallWorld(200));
    const body = new PlayerBody();
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) body.step(dt, { forward: 0, turn: 0.5 }, collision);
    expect(body.yaw).toBeCloseTo((60 * Math.PI) / 180 * 0.5, 5);
  });

  it('does not tunnel through a wall at max speed', () => {
    const collision = new CollisionIndex(wallWorld(200));
    const body = new PlayerBody();
    body.walkSpeed = MAX_WALK_SPEED;
    // Yaw -90° faces +X.
    body.yaw = -Math.PI / 2;
    body.position = { x: 190, z: 400 };
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) {
      body.step(dt, { forward: 1, turn: 0 }, collision);
    }
    expect(body.position.x).toBeLessThanOrEqual(200 + 1e-3);
    expect(collision.isBlocked({ x: body.position.x, y: body.position.z }, PLAYER_RADIUS)).toBe(
      false,
    );
  });
});
