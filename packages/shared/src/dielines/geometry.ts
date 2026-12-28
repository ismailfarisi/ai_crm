/**
 * Flat geometry for die lines, in millimetres, y up.
 *
 * Every outline is made of straight lines and circular arcs only, because that
 * is what a die maker's rule bender and every CAD import can take exactly. An
 * edge's `bulge` is DXF's: the tangent of a quarter of the arc's angle,
 * positive when the arc turns anticlockwise, 0 for a straight line.
 */

export interface Point {
  x: number;
  y: number;
}

/** A corner, and the bulge of the edge that leaves it. */
export interface Vertex extends Point {
  bulge?: number;
}

export interface Path {
  points: Vertex[];
  closed: boolean;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Below this, two points are the same point. */
export const EPS = 1e-6;

export class GeometryError extends Error {}

export const pt = (x: number, y: number): Point => ({ x, y });
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const unit = (a: Point): Point => {
  const d = Math.hypot(a.x, a.y);
  if (d < EPS) throw new GeometryError('Two corners are in the same place.');
  return { x: a.x / d, y: a.y / d };
};
export const same = (a: Point, b: Point, tolerance = EPS): boolean => dist(a, b) <= tolerance;

export const closedPath = (points: Vertex[]): Path => ({ points, closed: true });
export const openPath = (points: Vertex[]): Path => ({ points, closed: false });
export const line = (a: Point, b: Point): Path => openPath([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);

export interface Arc {
  centre: Point;
  radius: number;
  /** Start angle, radians. */
  from: number;
  /** Signed sweep, radians; positive is anticlockwise. */
  sweep: number;
}

export function arcOf(a: Point, b: Point, bulge: number): Arc {
  const chord = dist(a, b);
  if (chord < EPS) throw new GeometryError('An arc needs two different ends.');
  const sweep = 4 * Math.atan(bulge);
  const h = ((chord / 2) * (1 - bulge * bulge)) / (2 * bulge);
  const d = unit(sub(b, a));
  const mid = scale(add(a, b), 0.5);
  const centre = { x: mid.x - d.y * h, y: mid.y + d.x * h };
  return { centre, radius: dist(centre, a), from: Math.atan2(a.y - centre.y, a.x - centre.x), sweep };
}

export const pointOnArc = (arc: Arc, t: number): Point => ({
  x: arc.centre.x + arc.radius * Math.cos(arc.from + arc.sweep * t),
  y: arc.centre.y + arc.radius * Math.sin(arc.from + arc.sweep * t),
});

export interface Edge {
  a: Vertex;
  b: Vertex;
  bulge: number;
}

export function edgesOf(path: Path): Edge[] {
  const n = path.points.length;
  const count = path.closed ? n : n - 1;
  const out: Edge[] = [];
  for (let i = 0; i < count; i++) {
    const a = path.points[i];
    out.push({ a, b: path.points[(i + 1) % n], bulge: a.bulge ?? 0 });
  }
  return out;
}

export const edgeLength = (e: Edge): number =>
  e.bulge ? Math.abs(arcOf(e.a, e.b, e.bulge).sweep) * arcOf(e.a, e.b, e.bulge).radius : dist(e.a, e.b);

export const pathLength = (path: Path): number => edgesOf(path).reduce((sum, e) => sum + edgeLength(e), 0);

/** Signed area; positive when the path runs anticlockwise. Exact for arcs. */
export function signedArea(path: Path): number {
  let area = 0;
  for (const e of edgesOf(path)) {
    area += cross(e.a, e.b) / 2;
    if (e.bulge) {
      const arc = arcOf(e.a, e.b, e.bulge);
      area += ((arc.radius * arc.radius) / 2) * (arc.sweep - Math.sin(arc.sweep));
    }
  }
  return area;
}

export function reversed(path: Path): Path {
  const edges = edgesOf(path).reverse();
  const points: Vertex[] = edges.map((e) => vertex(e.b, -e.bulge));
  if (!path.closed && edges.length) points.push({ x: edges[edges.length - 1].a.x, y: edges[edges.length - 1].a.y });
  return { points, closed: path.closed };
}

export const anticlockwise = (path: Path): Path => (signedArea(path) < 0 ? reversed(path) : path);

export function vertex(p: Point, bulge = 0): Vertex {
  return Math.abs(bulge) > 1e-9 ? { x: p.x, y: p.y, bulge } : { x: p.x, y: p.y };
}

/** Straight pieces that stay within `tolerance` of the true path. */
export function flatten(path: Path, tolerance = 0.02): Point[] {
  const out: Point[] = [];
  for (const e of edgesOf(path)) {
    out.push({ x: e.a.x, y: e.a.y });
    if (!e.bulge) continue;
    const arc = arcOf(e.a, e.b, e.bulge);
    const step = 2 * Math.acos(Math.max(0, 1 - Math.min(1, tolerance / arc.radius)));
    const n = Math.max(2, Math.ceil(Math.abs(arc.sweep) / Math.max(step, 0.01)));
    for (let i = 1; i < n; i++) out.push(pointOnArc(arc, i / n));
  }
  if (!path.closed && path.points.length) {
    const last = path.points[path.points.length - 1];
    out.push({ x: last.x, y: last.y });
  }
  return out;
}

export function boundsOf(...paths: Path[]): Bounds {
  const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const see = (p: Point) => {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  };
  for (const path of paths) {
    path.points.forEach(see);
    for (const e of edgesOf(path)) {
      if (!e.bulge) continue;
      const arc = arcOf(e.a, e.b, e.bulge);
      const [lo, hi] = arc.sweep > 0 ? [arc.from, arc.from + arc.sweep] : [arc.from + arc.sweep, arc.from];
      for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) {
        const angle = k * (Math.PI / 2);
        see({ x: arc.centre.x + arc.radius * Math.cos(angle), y: arc.centre.y + arc.radius * Math.sin(angle) });
      }
    }
  }
  return b;
}

export const widthOf = (b: Bounds): number => b.maxX - b.minX;
export const heightOf = (b: Bounds): number => b.maxY - b.minY;

/** x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
export const applyTo = (m: Matrix, p: Point): Point => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
});
/** `outer` after `inner`. */
export const compose = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1],
  outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3],
  outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
  outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

export function transformPath(path: Path, m: Matrix): Path {
  const flip = m[0] * m[3] - m[1] * m[2] < 0 ? -1 : 1;
  return {
    closed: path.closed,
    points: path.points.map((p) => vertex(applyTo(m, p), (p.bulge ?? 0) * flip)),
  };
}

export const translate = (path: Path, dx: number, dy: number): Path => transformPath(path, [1, 0, 0, 1, dx, dy]);

/* ------------------------------------------------------------------ *
 * Tests on outlines
 * ------------------------------------------------------------------ */

/** Even-odd test on straight pieces. */
export function insidePolygon(p: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 < EPS * EPS ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / len2));
  return dist(p, add(a, scale(ab, t)));
}

export function distanceToPolygon(p: Point, polygon: Point[], closed = true): number {
  let best = Infinity;
  const n = polygon.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    best = Math.min(best, distanceToSegment(p, polygon[i], polygon[(i + 1) % n]));
  }
  return best;
}

/** Where two segments cross, as fractions along each; null when they do not or are parallel. */
function crossing(a: Point, b: Point, c: Point, d: Point): { t: number; u: number } | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const ac = sub(c, a);
  return { t: cross(ac, s) / den, u: cross(ac, r) / den };
}

/** True when a closed outline crosses or touches itself. */
export function selfIntersects(path: Path): boolean {
  const p = flatten(path);
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[i];
    const b = p[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      const next = j === i + 1 || (i === 0 && j === n - 1);
      const c = p[j];
      const d = p[(j + 1) % n];
      if (next) {
        // Neighbours share a corner; they clash only if one doubles back over the other.
        const [shared, from, to] = j === i + 1 ? [b, a, d] : [a, b, c];
        const u = sub(from, shared);
        const v = sub(to, shared);
        if (Math.abs(cross(u, v)) < 1e-9 && dot(u, v) > 0) return true;
        continue;
      }
      const hit = crossing(a, b, c, d);
      if (hit) {
        if (hit.t > -1e-9 && hit.t < 1 + 1e-9 && hit.u > -1e-9 && hit.u < 1 + 1e-9) return true;
      } else if (
        distanceToSegment(c, a, b) < 1e-6 ||
        distanceToSegment(d, a, b) < 1e-6 ||
        distanceToSegment(a, c, d) < 1e-6
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True when two outlines share any area. Sharing an edge or a corner is not
 * overlapping: `tolerance` is how deep they must go.
 */
export function overlaps(a: Path, b: Path, tolerance = 0.02): boolean {
  const pa = flatten(a);
  const pb = flatten(b);
  const ba = boundsOf(a);
  const bb = boundsOf(b);
  if (
    ba.maxX <= bb.minX + tolerance ||
    bb.maxX <= ba.minX + tolerance ||
    ba.maxY <= bb.minY + tolerance ||
    bb.maxY <= ba.minY + tolerance
  ) {
    return false;
  }
  const deepInside = (p: Point, polygon: Point[]) =>
    insidePolygon(p, polygon) && distanceToPolygon(p, polygon) > tolerance;
  // Cut every edge where the outlines cross; an overlap leaves some piece's middle inside the other.
  const pieceInside = (p: Point[], q: Point[]) => {
    for (let i = 0; i < p.length; i++) {
      const s = p[i];
      const e = p[(i + 1) % p.length];
      const cuts = [0, 1];
      for (let j = 0; j < q.length; j++) {
        const hit = crossing(s, e, q[j], q[(j + 1) % q.length]);
        if (hit && hit.t > 0 && hit.t < 1 && hit.u >= 0 && hit.u <= 1) cuts.push(hit.t);
      }
      cuts.sort((x, y) => x - y);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const t = (cuts[k] + cuts[k + 1]) / 2;
        if (deepInside(add(s, scale(sub(e, s), t)), q)) return true;
      }
    }
    return false;
  };
  if (pieceInside(pa, pb) || pieceInside(pb, pa)) return true;
  // Identical outlines: no edge is inside the other, but the middles coincide.
  return Math.abs(Math.abs(signedArea(a)) - Math.abs(signedArea(b))) < tolerance &&
    pa.every((p) => distanceToPolygon(p, pb) <= tolerance);
}

/** How close `inner` comes to the edge of `outer`; negative when any of it is outside. */
export function clearanceInside(inner: Path, outer: Path): number {
  const po = flatten(outer);
  const pi = flatten(inner, 0.05);
  let best = Infinity;
  for (let i = 0; i < pi.length; i++) {
    const p = pi[i];
    if (!insidePolygon(p, po)) return -distanceToPolygon(p, po);
    best = Math.min(best, distanceToPolygon(p, po));
  }
  for (const q of po) if (insidePolygon(q, pi)) return -distanceToPolygon(q, pi);
  for (const q of po) best = Math.min(best, distanceToPolygon(q, pi));
  return best;
}

/** The gap between two outlines that do not overlap. */
export function gapBetween(a: Path, b: Path): number {
  if (overlaps(a, b)) return -1;
  const pa = flatten(a, 0.05);
  const pb = flatten(b, 0.05);
  let best = Infinity;
  for (const p of pa) best = Math.min(best, distanceToPolygon(p, pb));
  for (const p of pb) best = Math.min(best, distanceToPolygon(p, pa));
  return best;
}

/* ------------------------------------------------------------------ *
 * Offsets
 * ------------------------------------------------------------------ */

type Moved =
  | { kind: 'line'; a: Point; b: Point }
  | { kind: 'arc'; centre: Point; radius: number; from: number; to: number };

const startOf = (m: Moved): Point =>
  m.kind === 'line'
    ? m.a
    : { x: m.centre.x + m.radius * Math.cos(m.from), y: m.centre.y + m.radius * Math.sin(m.from) };
const endOf = (m: Moved): Point =>
  m.kind === 'line'
    ? m.b
    : { x: m.centre.x + m.radius * Math.cos(m.to), y: m.centre.y + m.radius * Math.sin(m.to) };

/** Points where two moved edges, carried on past their ends, meet. */
function meetings(p: Moved, q: Moved): Point[] {
  if (p.kind === 'line' && q.kind === 'line') {
    const hit = crossing(p.a, p.b, q.a, q.b);
    return hit ? [add(p.a, scale(sub(p.b, p.a), hit.t))] : [];
  }
  if (p.kind === 'arc' && q.kind === 'arc') {
    const d = dist(p.centre, q.centre);
    if (d < EPS || d > p.radius + q.radius || d < Math.abs(p.radius - q.radius)) return [];
    const along = (p.radius ** 2 - q.radius ** 2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, p.radius ** 2 - along ** 2));
    const u = unit(sub(q.centre, p.centre));
    const m = add(p.centre, scale(u, along));
    return [
      { x: m.x - u.y * h, y: m.y + u.x * h },
      { x: m.x + u.y * h, y: m.y - u.x * h },
    ];
  }
  const [ln, arc] = p.kind === 'line' ? [p, q as Extract<Moved, { kind: 'arc' }>] : [q as Extract<Moved, { kind: 'line' }>, p as Extract<Moved, { kind: 'arc' }>];
  const u = unit(sub(ln.b, ln.a));
  const foot = add(ln.a, scale(u, dot(sub(arc.centre, ln.a), u)));
  const off = dist(foot, arc.centre);
  if (off > arc.radius) return [];
  const h = Math.sqrt(arc.radius ** 2 - off ** 2);
  return [add(foot, scale(u, h)), add(foot, scale(u, -h))];
}

/** Bring an angle onto the turn nearest `near`. */
const nearestTurn = (angle: number, near: number) =>
  angle + 2 * Math.PI * Math.round((near - angle) / (2 * Math.PI));

function trim(m: Moved, at: Point, end: 'start' | 'end'): void {
  if (m.kind === 'line') {
    if (end === 'start') m.a = at;
    else m.b = at;
    return;
  }
  const angle = Math.atan2(at.y - m.centre.y, at.x - m.centre.x);
  if (end === 'start') m.from = nearestTurn(angle, m.from);
  else m.to = nearestTurn(angle, m.to);
}

/**
 * The outline moved outwards by `distance` (inwards when negative), keeping
 * arcs as arcs and corners sharp. Throws when the shape is too small or too
 * tightly curved to move that far, rather than returning a tangled outline.
 */
export function offsetPath(path: Path, distance: number): Path {
  const source = anticlockwise(path);
  if (Math.abs(distance) < EPS) return source;
  const tooSmall = () =>
    new GeometryError(
      `The shape is too small or too tightly curved to move its edge ${distance > 0 ? 'out' : 'in'} by ${Math.abs(round(distance, 2))} mm.`,
    );
  const edges = edgesOf(source);
  const moved: Moved[] = edges.map((e) => {
    if (!e.bulge) {
      const d = unit(sub(e.b, e.a));
      const n = { x: d.y * distance, y: -d.x * distance };
      return { kind: 'line', a: add(e.a, n), b: add(e.b, n) };
    }
    const arc = arcOf(e.a, e.b, e.bulge);
    const radius = arc.radius + Math.sign(arc.sweep) * distance;
    if (radius <= 0.01) throw tooSmall();
    return { kind: 'arc', centre: arc.centre, radius, from: arc.from, to: arc.from + arc.sweep };
  });
  const originals = moved.map((m) => (m.kind === 'line' ? unit(sub(m.b, m.a)) : null));
  const sweeps = moved.map((m) => (m.kind === 'arc' ? Math.sign(m.to - m.from) : 0));

  const joins: (Point | null)[] = moved.map(() => null);
  for (let i = 0; i < moved.length; i++) {
    const next = (i + 1) % moved.length;
    const e = endOf(moved[i]);
    const s = startOf(moved[next]);
    if (same(e, s, 1e-5)) continue;
    const corner = edges[i].b;
    const hit = meetings(moved[i], moved[next])
      .sort((x, y) => dist(x, corner) - dist(y, corner))
      .find((p) => dist(p, corner) <= Math.abs(distance) * 8 + EPS);
    if (hit) {
      trim(moved[i], hit, 'end');
      trim(moved[next], hit, 'start');
    } else {
      joins[i] = { x: corner.x, y: corner.y };
    }
  }

  const points: Vertex[] = [];
  moved.forEach((m, i) => {
    if (m.kind === 'line') {
      if (dist(m.a, m.b) < EPS || dot(sub(m.b, m.a), originals[i] as Point) <= 0) throw tooSmall();
      points.push(vertex(m.a));
    } else {
      const sweep = m.to - m.from;
      if (Math.sign(sweep) !== sweeps[i] || Math.abs(sweep) >= 2 * Math.PI) throw tooSmall();
      points.push(vertex(startOf(m), Math.tan(sweep / 4)));
    }
    const centre = joins[i];
    if (centre) {
      const a = endOf(m);
      const b = startOf(moved[(i + 1) % moved.length]);
      const from = Math.atan2(a.y - centre.y, a.x - centre.x);
      let sweep = Math.atan2(b.y - centre.y, b.x - centre.x) - from;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      points.push(vertex(a, Math.tan(sweep / 4)));
    }
  });
  const out = closedPath(points);
  if (selfIntersects(out)) throw tooSmall();
  return out;
}

/**
 * The line that stays `distance` outside an outline of any shape: the bleed.
 * Unlike `offsetPath` it copes with notches narrower than the bleed, where the
 * two sides run into each other, by keeping only what is truly that far out.
 * The result is straight pieces, which is fine for a guide that is never cut.
 */
export function bleedAround(path: Path, distance: number): Path[] {
  const polygon = dedupe(flatten(anticlockwise(path), 0.05));
  const n = polygon.length;
  const raw: [Point, Point][] = [];
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const c = polygon[(i + 2) % n];
    const d1 = unit(sub(b, a));
    const d2 = unit(sub(c, b));
    const n1 = { x: d1.y * distance, y: -d1.x * distance };
    const n2 = { x: d2.y * distance, y: -d2.x * distance };
    raw.push([add(a, n1), add(b, n1)]);
    const turn = Math.atan2(cross(d1, d2), dot(d1, d2));
    if (turn > 1e-6) {
      const from = Math.atan2(n1.y, n1.x);
      const steps = Math.max(1, Math.ceil(turn / 0.1));
      for (let k = 0; k < steps; k++) {
        const at = (s: number) => ({
          x: b.x + distance * Math.cos(from + (turn * s) / steps),
          y: b.y + distance * Math.sin(from + (turn * s) / steps),
        });
        raw.push([at(k), at(k + 1)]);
      }
    } else if (turn < -1e-6) {
      raw.push([add(b, n1), add(b, n2)]);
    }
  }
  const kept: [Point, Point][] = [];
  raw.forEach(([a, b], i) => {
    if (dist(a, b) < 1e-7) return;
    const cuts = [0, 1];
    raw.forEach(([c, d], j) => {
      if (i === j) return;
      const hit = crossing(a, b, c, d);
      if (hit && hit.t > 1e-9 && hit.t < 1 - 1e-9 && hit.u > -1e-9 && hit.u < 1 + 1e-9) cuts.push(hit.t);
    });
    cuts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < cuts.length; k++) {
      if (cuts[k + 1] - cuts[k] < 1e-9) continue;
      const p = add(a, scale(sub(b, a), cuts[k]));
      const q = add(a, scale(sub(b, a), cuts[k + 1]));
      const mid = scale(add(p, q), 0.5);
      // Arcs are drawn as chords, which cut inside the true distance by a hair.
      if (!insidePolygon(mid, polygon) && distanceToPolygon(mid, polygon) >= distance * 0.998) kept.push([p, q]);
    }
  });
  const loops: Path[] = [];
  while (kept.length) {
    const [first] = kept.splice(0, 1);
    const loop: Point[] = [first[0], first[1]];
    for (;;) {
      const tail = loop[loop.length - 1];
      if (loop.length > 2 && dist(tail, loop[0]) < 1e-4) break;
      let best = -1;
      // Where two rounded corners run together their chords can miss by a hair: bridge it.
      let bestDistance = loop.length > 2 ? Math.min(0.3, dist(tail, loop[0])) : 0.3;
      kept.forEach(([p], i) => {
        const d = dist(p, tail);
        if (d < bestDistance) {
          best = i;
          bestDistance = d;
        }
      });
      if (best < 0) break;
      loop.push(kept.splice(best, 1)[0][1]);
    }
    const shut = dist(loop[loop.length - 1], loop[0]) < 0.3;
    if (shut && loop.length > 3) loops.push(closedPath(dropStraight(loop.slice(0, -1))));
  }
  return loops.filter((l) => Math.abs(signedArea(l)) > 1);
}

function dedupe(points: Point[]): Point[] {
  return points.filter((p, i) => dist(p, points[(i + points.length - 1) % points.length]) > 1e-7);
}

/** Drop points that lie on the straight line between their neighbours. */
export function dropStraight<T extends Vertex>(points: T[]): T[] {
  return points.filter((p, i) => {
    const before = points[(i + points.length - 1) % points.length];
    const after = points[(i + 1) % points.length];
    if (before.bulge || p.bulge) return true;
    if (dist(before, p) < EPS) return false;
    const u = sub(p, before);
    const v = sub(after, p);
    return !(Math.abs(cross(u, v)) < 1e-7 * Math.max(1, dist(before, p) * dist(p, after)) && dot(u, v) > 0);
  });
}

export const round = (n: number, places = 3): number => {
  const k = 10 ** places;
  const r = Math.round(n * k) / k;
  return Object.is(r, -0) ? 0 : r;
};
