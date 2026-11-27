import { describe, expect, it } from 'vitest';

import { WORLD_SIZE } from './constants';
import { ExploredBitmap, chunkKey } from './explored';
import { EdgeKind, type LayoutGraph } from './layoutGraph';
import {
  MAP_SIZE,
  exploredSegments,
  playerArrow,
  worldToMap,
} from './minimap';
import { PlayerBody } from './player';

/**
 * A hand-made graph, so the assertions can pin exact positions: nothing here
 * depends on the RNG (the world generator is exercised by its own tests).
 */
function graphOf(
  nodes: [number, number][],
  edges: { from: number; to: number; kind: EdgeKind }[],
): LayoutGraph {
  return {
    bounds: { x: WORLD_SIZE, y: WORLD_SIZE },
    nodes: nodes.map(([x, y]) => ({ pos: { x, y }, kind: 'Junction' })),
    edges: edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      width: 8,
      leftBlock: null,
      rightBlock: null,
      kind: edge.kind,
    })),
    blocks: [],
  };
}

describe('minimap', () => {
  it('draws only the street pieces inside explored chunks', () => {
    // A 100 m street crossing the chunk boundary at x = 450.
    const graph = graphOf(
      [
        [400, 425],
        [500, 425],
      ],
      [{ from: 0, to: 1, kind: EdgeKind.Street }],
    );

    const blank = new ExploredBitmap();
    expect(exploredSegments(graph, blank)).toEqual([]);

    // Only the eastern chunk explored: the drawn line must stop at the
    // boundary instead of showing the whole street.
    const explored = new ExploredBitmap();
    explored.mark(chunkKey(475, 425));
    const segments = exploredSegments(graph, explored);
    expect(segments.length).toBeGreaterThan(0);
    expect(Math.min(...segments.map((s) => s.from.x))).toBeCloseTo(450, 6);
    expect(Math.max(...segments.map((s) => s.to.x))).toBeCloseTo(500, 6);
    for (const segment of segments) {
      const mid = { x: (segment.from.x + segment.to.x) / 2, y: (segment.from.y + segment.to.y) / 2 };
      expect(explored.isExplored(chunkKey(mid.x, mid.y))).toBe(true);
      expect(segment.tier).toBe(EdgeKind.Street);
    }

    // Walking both chunks joins the probes back into a full line.
    explored.mark(chunkKey(425, 425));
    const walked = exploredSegments(graph, explored);
    expect(Math.min(...walked.map((s) => s.from.x))).toBeCloseTo(400, 6);
    expect(Math.max(...walked.map((s) => s.to.x))).toBeCloseTo(500, 6);
    expect(walked.length).toBeGreaterThan(segments.length);
  });

  it('keeps the lane tier on the lane pieces', () => {
    const graph = graphOf(
      [
        [420, 410],
        [420, 435],
      ],
      [{ from: 0, to: 1, kind: EdgeKind.Lane }],
    );
    const explored = new ExploredBitmap();
    explored.mark(chunkKey(420, 425));
    const segments = exploredSegments(graph, explored);
    expect(segments.length).toBe(1);
    expect(segments[0].tier).toBe(EdgeKind.Lane);
  });

  it('points the player arrow along the walking direction', () => {
    const body = new PlayerBody();
    for (const yaw of [0, 0.35, Math.PI / 2, -1.2, Math.PI]) {
      body.yaw = yaw;
      const arrow = playerArrow(120, 300, yaw);
      expect(arrow.length).toBe(3);

      // The shaft starts at the player's own map position.
      const center = worldToMap(120, 300);
      expect(arrow[0].from.x).toBeCloseTo(center.x, 6);
      expect(arrow[0].from.y).toBeCloseTo(center.y, 6);

      // ...and points where the body walks.
      const forward = body.forward();
      const tipX = arrow[0].to.x - arrow[0].from.x;
      const tipY = arrow[0].to.y - arrow[0].from.y;
      const length = Math.hypot(tipX, tipY);
      expect(length).toBeGreaterThan(0);
      const cross = tipX * forward.z - tipY * forward.x;
      expect(Math.abs(cross)).toBeLessThan(1e-9);
      expect(tipX * forward.x + tipY * forward.z).toBeGreaterThan(0);
    }
  });

  it('covers the whole world in the map square', () => {
    expect(worldToMap(0, 0)).toEqual({ x: 0, y: 0 });
    expect(worldToMap(WORLD_SIZE, WORLD_SIZE)).toEqual({ x: MAP_SIZE, y: MAP_SIZE });
  });
});
