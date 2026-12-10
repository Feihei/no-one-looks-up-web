/**
 * The 外挂楼梯 frame: the members one storey of the steel stair is made of.
 *
 * The 城中村 stair is a dog-leg: a flight climbs out from the wall on one
 * half of the width, a landing turns the corner, and the second flight climbs
 * back to the wall on the other half, where the door of the next floor is.
 * One storey is one frame, stacked base to top for as many floors as the
 * stair reaches (`src/core/buildingProps.ts` decides how many that is).
 *
 * # The members are planned here, not in the mesh
 *
 * A stair is the one prop whose parts have to meet: a tread sits on a
 * stringer, a stringer ends under a landing, and a handrail is continuous
 * from the ground to the top door. Those are relations between numbers, so
 * they are pinned here in pure TS -- a rail that stops short of the landing,
 * or a flight that rises to 2.9 m and leaves its landing floating, is caught
 * by a test and not by a screenshot.
 *
 * The frame's coordinates are the prop's own: `x` runs along the facade,
 * centred on the stair; `y` is up from the storey's floor; `z` runs out from
 * the wall towards the lane.
 */

/** The half width of the whole stair (m): two 0.45 m flights side by side. */
export const STAIR_HALF = 0.45;

/** Steps per flight. */
export const STAIR_STEPS = 6;

/** The rise of one storey (m): the same floor height as the facade. */
export const STAIR_STOREY = 3.0;

/** The rise of one step (m). */
export const STAIR_RISE = STAIR_STOREY / (STAIR_STEPS * 2);

/** The depth of one tread (m): a steep steel stair, about 53 degrees. */
export const STAIR_TREAD = 0.19;

/** The run of one flight, from the wall to the landing (m). */
export const STAIR_RUN = STAIR_STEPS * STAIR_TREAD;

/** The depth of the turning landing (m). */
export const STAIR_LANDING = 0.75;

/** How far the whole stair reaches out from the wall (m). */
export const STAIR_REACH = STAIR_RUN + STAIR_LANDING;

/** The height of the handrail above the nosing line (m). */
export const STAIR_RAIL = 0.95;

/** The section of a rail or a post (m). */
export const STAIR_MEMBER = 0.04;

/** The section of a stringer or a column (m). */
export const STAIR_STRINGER = 0.05;

/** What a member is for. */
export type StairPart = 'tread' | 'stringer' | 'landing' | 'rail' | 'post' | 'column';

/** An axis-aligned box, from `min` to `max`. */
export interface StairBox {
  readonly kind: 'box';
  readonly part: StairPart;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** A (z, y) section extruded along x, the shape of a sloped member. */
export interface StairPrism {
  readonly kind: 'prism';
  readonly part: StairPart;
  /** The section's corners in (z, y), around the outline. */
  readonly section: readonly (readonly [number, number])[];
  readonly x0: number;
  readonly x1: number;
}

/** One member of the stair frame. */
export type StairMember = StairBox | StairPrism;

/** An axis-aligned box. */
function box(
  part: StairPart,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): StairBox {
  return { kind: 'box', part, min, max };
}

/** A rail from one point to another along a line, raised by `height`. */
function rail(
  x0: number,
  x1: number,
  from: readonly [number, number],
  to: readonly [number, number],
  height = STAIR_RAIL,
): StairPrism {
  return {
    kind: 'prism',
    part: 'rail',
    section: [
      [from[0], from[1] + height],
      [to[0], to[1] + height],
      [to[0], to[1] + height - STAIR_MEMBER],
      [from[0], from[1] + height - STAIR_MEMBER],
    ],
    x0,
    x1,
  };
}

/** A post from a point on the stringer line up to the handrail. */
function post(x0: number, x1: number, at: readonly [number, number]): StairBox {
  return box('post', [x0, at[1] - 0.05, at[0]], [x1, at[1] + STAIR_RAIL, at[0] + STAIR_MEMBER]);
}

/** What one storey of a stair has to know about the rest of the stair. */
export interface StairStorey {
  /** The height the whole stair reaches above the ground (m). */
  readonly top: number;
  /** Whether this storey stands on the ground: its columns are the stair's. */
  readonly ground: boolean;
  /** Whether no storey sits above this one: its top landing has no foot of a flight on it. */
  readonly topmost: boolean;
}

/**
 * The members of one storey of the stair.
 *
 * The first flight (`x < 0`) climbs from the wall out to the landing at half
 * the storey; the second (`x > 0`) climbs from the landing back to the wall,
 * where the top landing and the next floor's door are.
 */
export function planStairStorey(storey: StairStorey): StairMember[] {
  const members: StairMember[] = [];
  const half = STAIR_HALF;
  const gap = 0.02;
  const run = STAIR_RUN;
  const halfRise = STAIR_STOREY * 0.5;
  const landingFar = STAIR_REACH;
  const treadDepth = STAIR_TREAD;

  // The two flights' x bands: the outboard and the inboard stringer of each.
  const outA = [-half, -half + STAIR_STRINGER] as const;
  const inA = [-gap - STAIR_STRINGER, -gap] as const;
  const inB = [gap, gap + STAIR_STRINGER] as const;
  const outB = [half - STAIR_STRINGER, half] as const;

  // --- Flight A: out from the wall, rising to half the storey ---------------
  for (const [x0, x1] of [outA, inA]) {
    members.push({
      kind: 'prism',
      part: 'stringer',
      section: [
        [0, -0.14],
        [run, halfRise - 0.14],
        [run, halfRise],
        [0, 0],
      ],
      x0,
      x1,
    });
  }
  for (let i = 1; i <= STAIR_STEPS; i++) {
    members.push(
      box(
        'tread',
        [outA[0], i * STAIR_RISE - 0.03, (i - 1) * treadDepth],
        [inA[1], i * STAIR_RISE, i * treadDepth + 0.02],
      ),
    );
  }

  // --- Flight B: back to the wall, rising to the storey --------------------
  for (const [x0, x1] of [inB, outB]) {
    members.push({
      kind: 'prism',
      part: 'stringer',
      // The same slope read from the landing end: it leaves the landing at
      // half the storey and reaches the wall at the full storey.
      section: [
        [0, halfRise - 0.14],
        [run, -0.14],
        [run, 0],
        [0, halfRise],
      ],
      x0,
      x1,
    });
  }
  for (let i = 1; i <= STAIR_STEPS; i++) {
    members.push(
      box(
        'tread',
        [inB[0], halfRise + i * STAIR_RISE - 0.03, run - i * treadDepth],
        [outB[1], halfRise + i * STAIR_RISE, run - (i - 1) * treadDepth + 0.02],
      ),
    );
  }

  // --- The turning landing, at half the storey -----------------------------
  members.push(
    box('landing', [-half, halfRise - 0.06, run], [half, halfRise, landingFar]),
  );

  // --- The top landing, at the storey's floor against the wall -------------
  // Its outboard half is the foot of the next storey's first flight; the
  // other half is where the second flight arrives, and is guarded.
  members.push(
    box('landing', [-half, STAIR_STOREY - 0.06, 0], [half, STAIR_STOREY, STAIR_LANDING]),
  );

  // --- The handrails: one continuous chain, ground corner to top door ------
  //
  // Flight A's rails rise with it on both sides; the landing carries the rail
  // around its three open edges at the height A's arrives at; flight B's
  // rails take over from the landing's and rise to the top landing; the top
  // landing is guarded where no flight leaves it.
  const aLine = (z: number): number => (z / run) * halfRise;
  const bLine = (z: number): number => halfRise + ((run - z) / run) * halfRise;
  for (const [x0, x1] of [outA, inA]) {
    members.push(rail(x0, x1, [0, 0], [run, halfRise]));
    members.push(rail(x0, x1, [0, 0], [run, halfRise], STAIR_RAIL * 0.52));
    // Posts on the nosings: first, middle and last.
    for (const step of [0, STAIR_STEPS / 2, STAIR_STEPS]) {
      const z = step * treadDepth;
      members.push(post(x0, x1, [z, aLine(z)]));
    }
  }
  for (const [x0, x1] of [inB, outB]) {
    members.push(rail(x0, x1, [run, halfRise], [0, STAIR_STOREY]));
    members.push(rail(x0, x1, [run, halfRise], [0, STAIR_STOREY], STAIR_RAIL * 0.52));
    for (const step of [0, STAIR_STEPS / 2, STAIR_STEPS]) {
      const z = step * treadDepth;
      members.push(post(x0, x1, [z, bLine(z)]));
    }
  }
  // The turning landing's guard: its two side edges and its outer edge.
  for (const [x0, x1] of [outA, outB]) {
    members.push(rail(x0, x1, [run, halfRise], [landingFar, halfRise]));
    members.push(rail(x0, x1, [run, halfRise], [landingFar, halfRise], STAIR_RAIL * 0.52));
    members.push(post(x0, x1, [landingFar - STAIR_MEMBER, halfRise]));
  }
  members.push(rail(-half, half, [landingFar, halfRise], [landingFar - STAIR_MEMBER, halfRise]));
  members.push(
    rail(-half, half, [landingFar, halfRise], [landingFar - STAIR_MEMBER, halfRise], STAIR_RAIL * 0.52),
  );

  // The top landing's guard: its two sides on the half the second flight
  // arrives on and its outer edge, plus the other half when no flight leaves
  // it.
  const topGuard: (readonly [number, number])[] = storey.topmost
    ? [
        [inB[0], half],
        [-half, inA[1]],
      ]
    : [[inB[0], half]];
  for (const [x0, x1] of topGuard) {
    members.push(rail(x0, x1, [STAIR_LANDING, STAIR_STOREY], [STAIR_LANDING - STAIR_MEMBER, STAIR_STOREY]));
    members.push(
      rail(x0, x1, [STAIR_LANDING, STAIR_STOREY], [STAIR_LANDING - STAIR_MEMBER, STAIR_STOREY], STAIR_RAIL * 0.52),
    );
    members.push(post(x0, x1, [STAIR_LANDING - STAIR_MEMBER, STAIR_STOREY]));
  }
  for (const [x0, x1] of storey.topmost ? [outA, inB, outB] : [inB, outB]) {
    members.push(rail(x0, x1, [0, STAIR_STOREY], [STAIR_LANDING, STAIR_STOREY]));
    members.push(rail(x0, x1, [0, STAIR_STOREY], [STAIR_LANDING, STAIR_STOREY], STAIR_RAIL * 0.52));
  }

  // --- The columns: the stair's own frame, built once from the ground ------
  // Every landing's outer corners hang on them, so the stair reads as a
  // structure and not as flights glued to the wall. They stand a hair inside
  // the landings' outline: two faces exactly in one plane flicker.
  if (storey.ground) {
    const inset = 0.006;
    for (const [x0, x1] of [outA, outB]) {
      members.push(
        box(
          'column',
          [x0 + inset, -0.3, landingFar - STAIR_STRINGER - inset],
          [x1 - inset, storey.top, landingFar - inset],
        ),
      );
    }
  }
  return members;
}
