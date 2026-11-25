/**
 * `WorldGrid`: the 2D cell grid produced by generation (port of the Rust
 * `src/world/world_grid.rs`).
 *
 * Every cell of the GRID_CELLS x GRID_CELLS world records its owning block
 * plus two derived flags:
 *
 * - `isRoad`: the cell borders at least one street edge (blocks are solid;
 *   the negative space between blocks is the walkable street).
 * - `isJunction`: at least one corner vertex of the cell hosts a graph node.
 */

import type { Vec2 } from './math';

export interface CellInfo {
  blockId: number;
  isRoad: boolean;
  isJunction: boolean;
}

export class WorldGrid {
  readonly width: number;
  readonly height: number;
  /** Row-major: index = `row * width + col`. Row 0 is the northernmost band. */
  cells: CellInfo[];
  /** Perturbed lattice node positions, row-major over (width+1) x (height+1). */
  nodePositions: Vec2[];

  constructor(width: number, height: number, cells: CellInfo[], nodePositions: Vec2[] = []) {
    this.width = width;
    this.height = height;
    this.cells = cells;
    this.nodePositions = nodePositions;
  }

  /** Creates the grid with every cell assigned to `blockId` and no flags. */
  static filled(width: number, height: number, blockId: number): WorldGrid {
    const cells: CellInfo[] = [];
    for (let i = 0; i < width * height; i++) {
      cells.push({ blockId, isRoad: false, isJunction: false });
    }
    return new WorldGrid(width, height, cells);
  }

  /** Fast cell lookup. Row-major indexing; row 0 is the northernmost band. */
  getCell(row: number, col: number): CellInfo {
    if (row >= this.height || col >= this.width) {
      throw new Error(`cell (${row}, ${col}) outside the ${this.width}x${this.height} grid`);
    }
    return this.cells[row * this.width + col];
  }

  /** Position of a lattice node (`0..=height`, `0..=width`). */
  node(row: number, col: number): Vec2 | undefined {
    if (row > this.height || col > this.width || this.nodePositions.length === 0) {
      return undefined;
    }
    return this.nodePositions[row * (this.width + 1) + col];
  }
}
