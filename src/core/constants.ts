/**
 * World constants, ported from the Rust build's `src/world/mod.rs`.
 *
 * The numbers are the same as the Bevy build's so the two worlds have the
 * same scale: a 0.8 km square city on a 50 m lattice.
 */

/** Base grid cell edge, in meters. */
export const CELL_SIZE = 50.0;

/** Grid cells per axis: 16 x 16 cells = 0.8 km x 0.8 km. */
export const GRID_CELLS = 16;

/** Total world extent, in meters. */
export const WORLD_SIZE = CELL_SIZE * GRID_CELLS;

/** Outermost ring of cells forced solid, forming the enclosure wall. */
export const OUTER_BAND_CELLS = 1;

/** Nominal street width of the ring road. */
export const STREET_WIDTH = 8.0;

/** Per-block street width range. */
export const STREET_WIDTH_MIN = 6.0;
export const STREET_WIDTH_MAX = 10.0;

/** Per-block street width range for urban-village blocks (narrow lanes). */
export const VILLAGE_STREET_WIDTH_MIN = 2.0;
export const VILLAGE_STREET_WIDTH_MAX = 3.5;

/** Tier-0 arterial cross width range. */
export const ARTERIAL_WIDTH_MIN = 10.0;
export const ARTERIAL_WIDTH_MAX = 15.0;

/** Maximum lattice-node perturbation per axis, in meters. */
export const PERTURB_MAX = 4.0;

/** Height of the invisible solid collision prism. */
export const BLOCK_SOLID_HEIGHT = 2.0;

/** FOREST blocks only roll within this many cells of the map border. */
export const FOREST_EDGE_MAX_DISTANCE_CELLS = 4;

/** Chunk edge, in meters (chunks align 1:1 with base grid cells). */
export const CHUNK_SIZE = 50.0;

/** Streaming radius ahead of the walk direction, in chunks. */
export const CHUNK_AHEAD = 4;

/** Streaming radius behind the walk direction, in chunks. */
export const CHUNK_BEHIND = 2;

/** Player walk speed range, in m/s. */
export const WALK_SPEED_MIN = 2.0;
export const WALK_SPEED_MAX = 5.0;
export const WALK_SPEED_DEFAULT = 3.0;

/** Horizontal view limit, in degrees. */
export const VIEW_YAW_LIMIT_DEG = 10;

/** Pitch limits, in degrees (the bottom edge grazes the horizon). */
export const VIEW_PITCH_MIN_DEG = 22.55;
export const VIEW_PITCH_MAX_DEG = 60;
