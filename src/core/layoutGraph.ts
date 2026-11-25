/**
 * `LayoutGraph`: the compact topological map produced at startup (port of the
 * Rust `src/world/layout_graph.rs`).
 *
 * The graph holds the street network skeleton (nodes and segments with
 * widths), one entry per block (type label, cells, street width, inset
 * polygon) and the world bounds. No 3D mesh data lives here.
 */

/** Building style label of a block. */
export const BlockType = {
  /** 中式老城区：low-rise, dense. */
  OldCity: 'OldCity',
  /** 旧公寓楼：mid-rise slabs. */
  Apartment: 'Apartment',
  /** 旧厂房：tall volumes. */
  Factory: 'Factory',
  /** 城中村：self-built houses packed against narrow lanes. */
  UrbanVillage: 'UrbanVillage',
  /** 广场：open plaza, walkable. */
  Plaza: 'Plaza',
  /** 树林：edge transition zone, dense trees. */
  Forest: 'Forest',
} as const;
export type BlockType = (typeof BlockType)[keyof typeof BlockType];

export const BLOCK_TYPES: readonly BlockType[] = [
  BlockType.OldCity,
  BlockType.Apartment,
  BlockType.Factory,
  BlockType.UrbanVillage,
  BlockType.Plaza,
  BlockType.Forest,
];

/** Kind of a layout graph node. */
export const NodeKind = {
  /** Street crossing (>= 3 street edges meet). */
  Junction: 'Junction',
  /** Right-angle bend of a street around a block. */
  Corner: 'Corner',
  /** Straight mid-run vertex kept as an edge anchor. */
  Pass: 'Pass',
  /** Center of a plaza block (placement anchor). */
  Plaza: 'Plaza',
  /** Mouth of a tier-1 lane on a tier-0 street. */
  LaneMouth: 'LaneMouth',
} as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

/** Road tier of a layout edge. */
export const EdgeKind = {
  /** Tier 0: the street between blocks. */
  Street: 'Street',
  /** Tier 0 arterial: the cross that splits the map into four quadrants. */
  Arterial: 'Arterial',
  /** Tier 1: a lane inside one block, cut by the sub-block pass. */
  Lane: 'Lane',
} as const;
export type EdgeKind = (typeof EdgeKind)[keyof typeof EdgeKind];

export interface LayoutNode {
  /** World position (meters; grid vertices sit on the 50 m lattice). */
  pos: Vec2Like;
  kind: NodeKind;
}

export interface LayoutEdge {
  from: number;
  to: number;
  /** Effective street width (m). */
  width: number;
  /** Block on the "left" side of `from -> to`, or null for the scenery band. */
  leftBlock: number | null;
  /** Block on the "right" side. */
  rightBlock: number | null;
  kind: EdgeKind;
}

/** One lane-facing boundary of a sub-block. */
export interface SubFrontage {
  a: Vec2Like;
  b: Vec2Like;
  /** Distance from the lane centerline to this boundary. */
  laneHalfWidth: number;
}

/** A sub-block: one plot cut out of a block's interior by tier-1 lanes. */
export interface SubBlock {
  parent: number;
  polygon: Vec2Like[];
  frontages: SubFrontage[];
}

/** One block of the world: a merged cell group with a style label. */
export interface LayoutBlock {
  id: number;
  kind: BlockType;
  /** Cells `(row, col)` owned by this block. */
  cells: [number, number][];
  /** Random street width of this block (m). */
  streetWidth: number;
  /** True for the outer enclosure band (always solid). */
  isOuter: boolean;
  /** Block polygon inset by `streetWidth / 2` (world coordinates, CCW). */
  polygon: Vec2Like[];
  /**
   * The un-inset perimeter of the block: the lattice-node outline the
   * streets run along. `edgeInsets[i]` is how far edge `i` was inset to
   * produce `polygon`, so the curb of that edge sits `edgeInsets[i]` inside
   * the perimeter.
   */
  perimeter: Vec2Like[];
  edgeInsets: number[];
  /** Interior subdivision; empty means the block is not subdivided. */
  children: SubBlock[];
}

/** Minimal structural type so this module does not depend on the math module. */
export interface Vec2Like {
  x: number;
  y: number;
}

export interface LayoutGraph {
  bounds: Vec2Like;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  blocks: LayoutBlock[];
}

/** A lattice vertex in grid-line coordinates. */
export type Vertex = [number, number];

/** A maximal straight street run: start, end, average width, road tier. */
export type StreetRun = [Vertex, Vertex, number, EdgeKind];

/** Center of the block's cells, in world coordinates. */
export function blockCenter(block: LayoutBlock, cellSize: number): Vec2Like {
  const n = Math.max(block.cells.length, 1);
  let x = 0;
  let y = 0;
  for (const [row, col] of block.cells) {
    x += (col + 0.5) * cellSize;
    y += (row + 0.5) * cellSize;
  }
  return { x: x / n, y: y / n };
}

/** A grid vertex hosting a graph node. */
export interface NodeVertex {
  row: number;
  col: number;
  kind: NodeKind;
}

/** One street unit edge between two adjacent cells, in lattice coordinates. */
export interface StreetUnitEdge {
  /** The two lattice vertices of the unit edge (unordered). */
  vertices: [Vertex, Vertex];
  /** Effective width (m). */
  width: number;
  kind: EdgeKind;
}

function canonicalPair(a: [Vertex, Vertex]): [Vertex, Vertex] {
  return a[0] < a[1] ? a : [a[1], a[0]];
}

/** Looks up the width and kind of a canonicalized unit edge. */
function edgeInfo(
  unitEdges: readonly StreetUnitEdge[],
  key: [Vertex, Vertex],
  fallbackWidth: number,
): [number, EdgeKind] {
  const found = unitEdges.find((e) => {
    const pair = canonicalPair(e.vertices);
    return pair[0][0] === key[0][0] && pair[0][1] === key[0][1] && pair[1][0] === key[1][0] && pair[1][1] === key[1][1];
  });
  return found ? [found.width, found.kind] : [fallbackWidth, EdgeKind.Street];
}

/**
 * Merges street unit edges into maximal straight runs and emits one segment
 * per unit edge.
 *
 * Runs extend in both directions from the first unvisited edge, so every
 * maximal run is produced exactly once regardless of start order. A run
 * passes straight through degree-4 junctions and ends only where the line
 * stops: at the ring, at a T head, or at a corner.
 *
 * Per-unit emission is load-bearing: a merged run would give placement a
 * single anchor mid-street, so whole street frontages would never be placed.
 */
export function streetSegments(
  unitEdges: readonly StreetUnitEdge[],
  fallbackWidth: number,
): StreetRun[] {
  const adjacency = new Map<Vertex, { vertex: Vertex; width: number; kind: EdgeKind }[]>();
  for (const edge of unitEdges) {
    const [v0, v1] = edge.vertices;
    if (!adjacency.has(v0)) adjacency.set(v0, []);
    if (!adjacency.has(v1)) adjacency.set(v1, []);
    adjacency.get(v0)!.push({ vertex: v1, width: edge.width, kind: edge.kind });
    adjacency.get(v1)!.push({ vertex: v0, width: edge.width, kind: edge.kind });
  }

  const visited = new Set<string>();
  const canonicalKey = (a: Vertex, b: Vertex): string => {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    return `${lo[0]},${lo[1]}|${hi[0]},${hi[1]}`;
  };
  const starts = [...adjacency.keys()].sort((a, b) =>
    a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1],
  );

  const segments: StreetRun[] = [];
  for (const start of starts) {
    for (const neighbor of adjacency.get(start)!) {
      const edgeKey = canonicalKey(start, neighbor.vertex);
      if (visited.has(edgeKey)) continue;
      visited.add(edgeKey);
      const [firstWidth, kind] = edgeInfo(unitEdges, [start, neighbor.vertex], fallbackWidth);
      let totalWidth = firstWidth;
      const run: Vertex[] = [start, neighbor.vertex];

      // Extend backward.
      for (;;) {
        const head = run[0];
        const after = run[1];
        const dir: [number, number] = [after[0] - head[0], after[1] - head[1]];
        let continuation: Vertex | undefined;
        for (const cand of adjacency.get(head)!) {
          const ckey = canonicalKey(head, cand.vertex);
          if (visited.has(ckey)) continue;
          if (cand.vertex[0] - head[0] === -dir[0] && cand.vertex[1] - head[1] === -dir[1]) {
            continuation = cand.vertex;
            break;
          }
        }
        if (!continuation) break;
        const ckey = canonicalKey(head, continuation);
        visited.add(ckey);
        totalWidth += edgeInfo(unitEdges, [head, continuation], fallbackWidth)[0];
        run.unshift(continuation);
      }

      // Extend forward.
      for (;;) {
        const tail = run[run.length - 1];
        const prev = run[run.length - 2];
        const dir: [number, number] = [tail[0] - prev[0], tail[1] - prev[1]];
        let continuation: Vertex | undefined;
        for (const cand of adjacency.get(tail)!) {
          const ckey = canonicalKey(tail, cand.vertex);
          if (visited.has(ckey)) continue;
          if (cand.vertex[0] - tail[0] === dir[0] && cand.vertex[1] - tail[1] === dir[1]) {
            continuation = cand.vertex;
            break;
          }
        }
        if (!continuation) break;
        const ckey = canonicalKey(tail, continuation);
        visited.add(ckey);
        totalWidth += edgeInfo(unitEdges, [tail, continuation], fallbackWidth)[0];
        run.push(continuation);
      }

      const count = run.length - 1;
      for (let i = 0; i + 1 < run.length; i++) {
        segments.push([run[i], run[i + 1], totalWidth / count, kind]);
      }
    }
  }
  return segments;
}

/**
 * Assembles the graph from the generation pass's block records, street unit
 * edges and node vertices.
 */
export function layoutGraphFromGeneration(
  blocks: LayoutBlock[],
  unitEdges: readonly StreetUnitEdge[],
  nodeVertices: readonly NodeVertex[],
  nodePositions: readonly Vec2Like[],
  nodeAxis: number,
  worldSize: number,
  cellSize: number,
  fallbackWidth: number,
): LayoutGraph {
  const graph: LayoutGraph = {
    bounds: { x: worldSize, y: worldSize },
    nodes: [],
    edges: [],
    blocks,
  };

  // Nodes: deduplicated per grid vertex, plus one plaza node per plaza block.
  const nodeIndex = new Map<string, number>();
  for (const v of nodeVertices) {
    const k = `${v.row},${v.col}`;
    if (!nodeIndex.has(k)) {
      nodeIndex.set(k, graph.nodes.length);
      graph.nodes.push({
        pos: nodePositions[v.row * nodeAxis + v.col],
        kind: v.kind,
      });
    }
  }
  for (const block of graph.blocks) {
    if (block.kind === BlockType.Plaza) {
      graph.nodes.push({ pos: blockCenter(block, cellSize), kind: NodeKind.Plaza });
    }
  }

  // Street segments: merge collinear unit edges into maximal straight runs
  // and attach the run endpoints to the node map.
  for (const [start, end, width, kind] of streetSegments(unitEdges, fallbackWidth)) {
    const from = nodeIndex.get(`${start[0]},${start[1]}`);
    const to = nodeIndex.get(`${end[0]},${end[1]}`);
    if (from === undefined || to === undefined) continue;
    graph.edges.push({ from, to, width, leftBlock: null, rightBlock: null, kind });
  }
  return graph;
}
