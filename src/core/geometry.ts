/**
 * Geometry helpers for block polygons (port of the Rust `src/world/geometry.rs`).
 *
 * Block polygons come from the grid as convex polygons whose vertices are
 * lattice nodes. The inset uses a half-plane clip, which for convex polygons
 * guarantees the inset stays inside the original polygon. Because adjacent
 * blocks share the street centerline and each insets by `width / 2` on its
 * own side, neighbouring inset polygons never overlap.
 */

import { type Vec2, add, dot, lengthSquared, mul, normalize, perpDot, sub } from './math';

/** Minimum polygon area (m²) for an inset result to be considered valid. */
const MIN_AREA = 1.0;

/** Maximum miter stretch factor (1/cos(θ/2)) at a polygon vertex. */
const MITER_LIMIT = 1.5;

/** Clips `polygon` (CCW winding) against the half-plane `normal · p >= d`. */
export function clipHalfPlane(polygon: readonly Vec2[], normal: Vec2, d: number): Vec2[] {
  const out: Vec2[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const cur = polygon[i];
    const next = polygon[(i + 1) % n];
    const curSide = dot(normal, cur) - d;
    const nextSide = dot(normal, next) - d;
    if (curSide >= 0) out.push(cur);
    if ((curSide > 0 && nextSide < 0) || (curSide < 0 && nextSide > 0)) {
      const t = curSide / (curSide - nextSide);
      out.push({ x: cur.x + (next.x - cur.x) * t, y: cur.y + (next.y - cur.y) * t });
    }
  }
  return out;
}

/** Signed area of a polygon (positive for CCW winding). */
export function polygonArea(polygon: readonly Vec2[]): number {
  const n = polygon.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/**
 * Inward unit normal per edge of a simple polygon, derived from its winding.
 */
export function inwardNormals(polygon: readonly Vec2[]): Vec2[] {
  const ccw = polygonArea(polygon) > 0;
  const n = polygon.length;
  const normals: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const edge = sub(polygon[(i + 1) % n], polygon[i]);
    if (lengthSquared(edge) < 1e-12) {
      normals.push({ x: 0, y: 0 });
      continue;
    }
    const normal = ccw ? { x: -edge.y, y: edge.x } : { x: edge.y, y: -edge.x };
    normals.push(normalize(normal));
  }
  return normals;
}

/** Whether every interior angle turns the same way (weakly convex). */
export function polygonIsConvex(polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const c = polygon[(i + 2) % n];
    const cross = perpDot(sub(b, a), sub(c, b));
    if (Math.abs(cross) < 1e-9) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Offsets every edge of `polygon` inward by `insets[i]` meters and rebuilds the
 * vertices along the edge bisectors (port of
 * `inset_polygon_clip_with_insets`).
 *
 * A vertex between two edges uses the average of the two insets, which is
 * exact for equal insets (the normal case) and conservative otherwise. The
 * miter stretch is capped so a sharp perturbed corner cannot shoot a vertex
 * far past the street into the neighbour.
 *
 * Returns `null` if the polygon degenerates.
 */
export function insetPolygonClipWithInsets(
  polygon: readonly Vec2[],
  insets: readonly number[],
): Vec2[] | null {
  const n = polygon.length;
  if (n < 3 || insets.length !== n) return null;

  const normals = inwardNormals(polygon);

  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const vertex = polygon[i];
    const prevEdge = (i + n - 1) % n;
    const curEdge = i;
    const inset = (insets[prevEdge] + insets[curEdge]) * 0.5;
    let dir = add(normals[prevEdge], normals[curEdge]);
    if (lengthSquared(dir) < 1e-9) dir = normals[curEdge];
    dir = normalize(dir);
    const cosHalf = Math.min(Math.max(dot(dir, normals[curEdge]), 1 / MITER_LIMIT), 1);
    out.push(add(vertex, mul(dir, inset / cosHalf)));
  }

  if (Math.abs(polygonArea(out)) < MIN_AREA) return null;
  return out;
}

/** Insets a convex CCW polygon by a uniform distance via half-plane clipping. */
export function insetPolygonClip(polygon: readonly Vec2[], inset: number): Vec2[] | null {
  let current: Vec2[] = polygon.slice();
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const edge = sub(b, a);
    const len = Math.hypot(edge.x, edge.y);
    if (len < 1e-6) continue;
    const normal = { x: -edge.y / len, y: edge.x / len };
    const d = dot(normal, add(a, mul(normal, inset)));
    current = clipHalfPlane(current, normal, d);
    if (current.length < 3) return null;
  }
  if (polygonArea(current) < MIN_AREA) return null;
  return current;
}

/** Convex hull of a point set (monotone chain), CCW. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = points
    .slice()
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const uniq: Vec2[] = [];
  for (const p of pts) {
    const last = uniq[uniq.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) uniq.push(p);
  }
  if (uniq.length < 3) return uniq;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => perpDot(sub(a, o), sub(b, o));
  const lower: Vec2[] = [];
  for (const p of uniq) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Arithmetic mean of the polygon's vertices. */
export function polygonCentroid(polygon: readonly Vec2[]): Vec2 {
  const n = Math.max(polygon.length, 1);
  let x = 0;
  let y = 0;
  for (const p of polygon) {
    x += p.x;
    y += p.y;
  }
  return { x: x / n, y: y / n };
}

/**
 * Splits a simple polygon into convex pieces (ear-clipping triangulation).
 *
 * Collision prisms assume convexity (the push-out slides along one supporting
 * edge), and the district/plot outlines are only weakly non-convex — a
 * mid-edge lattice node dents by its ±4 m wobble. Triangles are always convex
 * and always inside the polygon, so both hold.
 *
 * Convex input passes through as one piece; a degenerate clip (collinear
 * vertices on quantised outlines) returns the input whole as a fallback.
 */
export function convexDecompose(polygon: readonly Vec2[]): Vec2[][] {
  if (polygon.length < 3) return [];
  // Drop the duplicated closing vertex and consecutive near-duplicates: a
  // duplicated vertex turns the simple-polygon invariant of ear clipping into
  // a lie.
  const ring: Vec2[] = [];
  for (const v of polygon) {
    const last = ring[ring.length - 1];
    if (!last || Math.abs(last.x - v.x) > 1e-5 || Math.abs(last.y - v.y) > 1e-5) {
      ring.push({ x: v.x, y: v.y });
    }
  }
  while (ring.length > 1) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.abs(first.x - last.x) > 1e-5 || Math.abs(first.y - last.y) > 1e-5) break;
    ring.pop();
  }
  if (ring.length < 3) return [];
  if (polygonIsConvex(ring)) return [ring.map((p) => ({ x: p.x, y: p.y }))];

  // Ear clipping wants CCW winding.
  const ccw = polygonArea(ring) > 0;
  const vertices = ccw ? ring : ring.slice().reverse();
  const out: Vec2[][] = [];
  const index: number[] = [];
  for (let i = 0; i < vertices.length; i++) index.push(i);

  let guard = vertices.length * vertices.length + 16;
  while (index.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < index.length; i++) {
      const ia = index[(i + index.length - 1) % index.length];
      const ib = index[i];
      const ic = index[(i + 1) % index.length];
      const a = vertices[ia];
      const b = vertices[ib];
      const c = vertices[ic];
      // Convex corner?
      if (perpDot(sub(b, a), sub(c, b)) <= 0) continue;
      // Does it contain another vertex?
      let contains = false;
      for (const other of index) {
        if (other === ia || other === ib || other === ic) continue;
        if (
          pointInTriangle(vertices[other], a, b, c) &&
          // A collinear vertex on the triangle's edge is not a blocker, but a
          // point strictly inside is.
          Math.abs(perpDot(sub(b, a), sub(vertices[other], a))) > 1e-9
        ) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      out.push([a, b, c]);
      index.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (index.length === 3) {
    out.push([vertices[index[0]], vertices[index[1]], vertices[index[2]]]);
  }
  if (out.length === 0) return [ring.map((p) => ({ x: p.x, y: p.y }))];
  return out;
}

/** Whether a point lies inside a triangle (CCW). */
function pointInTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const d1 = perpDot(sub(b, a), sub(p, a));
  const d2 = perpDot(sub(c, b), sub(p, b));
  const d3 = perpDot(sub(a, c), sub(p, c));
  return d1 >= 0 && d2 >= 0 && d3 >= 0;
}

/** Shortest distance from point `p` to the segment `a..b`. */
export function distPointToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  if (lengthSquared(ab) < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.min(Math.max(dot(sub(p, a), ab) / dot(ab, ab), 0), 1);
  return Math.hypot(p.x - (a.x + ab.x * t), p.y - (a.y + ab.y * t));
}

/** Whether a point lies inside a convex polygon (boundary included). */
export function pointInConvexPolygon(p: Vec2, polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const cross = perpDot(sub(polygon[(i + 1) % n], polygon[i]), sub(p, polygon[i]));
    if (Math.abs(cross) < 1e-6) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Whether two convex polygons interpenetrate: a vertex of one lies inside
 * the other. This is the OVERLAPS=0 judge for block polygons — it is immune
 * to the false positives a separating-axis test produces when two perturbed
 * edges run within millimetres of each other while staying on their own side
 * of the street.
 */
export function convexPolygonsInterpenetrate(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return (
    a.some((p) => pointInConvexPolygon(p, b)) || b.some((p) => pointInConvexPolygon(p, a))
  );
}

/**
 * Whether a point lies inside a simple polygon (boundary included).
 *
 * Ray casting with a half-open rule, so a point exactly on a horizontal edge
 * is counted once and not twice.
 */
export function pointInPolygon(p: Vec2, polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > p.y !== b.y > p.y) {
      const t = (p.y - a.y) / (b.y - a.y);
      if (p.x < a.x + t * (b.x - a.x)) inside = !inside;
    }
  }
  return inside;
}

function projectPolygon(polygon: readonly Vec2[], axis: Vec2): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const p of polygon) {
    const d = dot(axis, p);
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/**
 * Penetration depth between two convex polygons, in meters (SAT).
 *
 * `0` means the polygons are disjoint or merely touch along an edge (the
 * enclosure band's flush joint).
 */
export function convexPolygonOverlapDepth(a: readonly Vec2[], b: readonly Vec2[]): number {
  let depth = Infinity;
  for (const poly of [a, b]) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const edge = sub(poly[(i + 1) % n], poly[i]);
      if (lengthSquared(edge) < 1e-12) continue;
      const axis = normalize({ x: -edge.y, y: edge.x });
      const [aMin, aMax] = projectPolygon(a, axis);
      const [bMin, bMax] = projectPolygon(b, axis);
      const d = Math.min(aMax, bMax) - Math.max(aMin, bMin);
      if (d <= 0) return 0;
      if (d < depth) depth = d;
    }
  }
  return Number.isFinite(depth) ? depth : 0;
}

