import {
  GeometryError,
  IDENTITY,
  add,
  closedPath,
  compose,
  dist,
  dropStraight,
  overlaps,
  scale,
  selfIntersects,
  signedArea,
  sub,
  transformPath,
  unit,
  vertex,
  type Matrix,
  type Path,
  type Point,
  type Vertex,
} from './geometry';

/**
 * A folding blank as a tree of panels joined at fold lines.
 *
 * Every folding part, whether it is a standard carton or something composed
 * for one customer, is described this way. That gives one way to draw it flat
 * (walk round the outside of the tree) and one way to test it: fold every
 * panel up in three dimensions and measure what comes out.
 */

export type FoldLine = 'crease' | 'half_cut' | 'v_groove' | 'perforation' | 'fold_guide';

export interface Panel {
  id: string;
  label?: string;
  /**
   * The panel's own outline, anticlockwise. For any panel but the first, its
   * first edge runs from 0,0 to w,0 and is the edge it is joined by; the panel
   * lies above it.
   */
  outline: Vertex[];
  children?: Joint[];
  /** Holes cut out of the panel, in its own coordinates. */
  holes?: Path[];
  /** Slits: cut, but nothing falls out. */
  slits?: Path[];
  /** Extra fold lines inside the panel. */
  folds?: { line: FoldLine; path: Path }[];
  /** This panel is glued under another one. */
  glue?: boolean;
}

export interface Joint {
  panel: Panel;
  /** Which edge of the parent, counting from 0. */
  edge: number;
  /**
   * Where along that edge the panel starts, measured from its left end when
   * you look outwards across the edge. Centred when left out.
   */
  at?: number;
  /** How far it folds, in degrees. 90 stands it up, 180 folds it flat back. */
  fold: number;
  line?: FoldLine;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlacedPanel {
  panel: Panel;
  parent: string | null;
  /** The panel's coordinates to the flat sheet. */
  flat: Matrix;
  /** Folded position: a point p of the panel is origin + p.x·u + p.y·v. */
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  /** Points into the box. */
  normal: Vec3;
}

export interface FlatNet {
  outline: Path;
  holes: Path[];
  slits: Path[];
  folds: { line: FoldLine; path: Path }[];
  glue: Path[];
  labels: { text: string; at: Point }[];
  panels: Map<string, PlacedPanel>;
}

const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const add3 = (a: Vec3, b: Vec3) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub3 = (a: Vec3, b: Vec3) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const mul3 = (a: Vec3, k: number) => v3(a.x * k, a.y * k, a.z * k);
export const dot3 = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross3 = (a: Vec3, b: Vec3) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const dist3 = (a: Vec3, b: Vec3) => Math.sqrt(dot3(sub3(a, b), sub3(a, b)));

export const folded = (p: PlacedPanel, at: Point): Vec3 =>
  add3(p.origin, add3(mul3(p.u, at.x), mul3(p.v, at.y)));

const degrees = (d: number) => (d * Math.PI) / 180;

export function flattenNet(root: Panel): FlatNet {
  const panels = new Map<string, PlacedPanel>();
  const folds: FlatNet['folds'] = [];

  const place = (panel: Panel, parent: string | null, flat: Matrix, origin: Vec3, u: Vec3, v: Vec3): Vertex[] => {
    if (panels.has(panel.id)) throw new GeometryError(`Two panels are both called "${panel.id}".`);
    if (panel.outline.length < 3) throw new GeometryError(`Panel "${panel.id}" has no outline.`);
    if (signedArea(closedPath(panel.outline)) <= 0) {
      throw new GeometryError(`Panel "${panel.id}" is drawn the wrong way round.`);
    }
    const placed: PlacedPanel = { panel, parent, flat, origin, u, v, normal: cross3(u, v) };
    panels.set(panel.id, placed);
    const out: Vertex[] = [];
    const n = panel.outline.length;
    // Edge 0 of a joined panel is its fold line, so its own walk starts after it.
    for (let i = parent === null ? 0 : 1; i < n; i++) {
      const p = panel.outline[i];
      const q = panel.outline[(i + 1) % n];
      const joints = (panel.children ?? []).filter((c) => c.edge === i);
      if (joints.length && p.bulge) {
        throw new GeometryError(`Panel "${panel.id}" folds along a curve, which this drawing cannot make.`);
      }
      const length = dist(p, q);
      const starts = joints.map((joint) => {
        const width = joint.panel.outline[1].x;
        const first = joint.panel.outline[0];
        if (Math.abs(first.x) > 1e-6 || Math.abs(first.y) > 1e-6 || Math.abs(joint.panel.outline[1].y) > 1e-6) {
          throw new GeometryError(`Panel "${joint.panel.id}" does not start at its fold line.`);
        }
        return { joint, width, at: joint.at ?? (length - width) / 2 };
      });
      starts.sort((a, b) => b.at - a.at);
      out.push(vertex(p, p.bulge));
      let limit = length;
      for (const { joint, width, at } of starts) {
        if (at < -1e-6 || at + width > limit + 1e-6) {
          throw new GeometryError(
            `Panel "${joint.panel.id}" (${Math.round(width * 10) / 10} mm wide) does not fit on the edge of "${panel.id}" (${Math.round(length * 10) / 10} mm).`,
          );
        }
        limit = at;
        // The child looks outwards: its x axis runs from q back to p.
        const x = unit(sub(p, q));
        const y = { x: -x.y, y: x.x };
        const o = add(q, scale(x, at));
        const local: Matrix = [x.x, x.y, y.x, y.y, o.x, o.y];
        const angle = degrees(joint.fold);
        const childOrigin = add3(origin, add3(mul3(u, o.x), mul3(v, o.y)));
        const childU = add3(mul3(u, x.x), mul3(v, x.y));
        const flatV = add3(mul3(u, y.x), mul3(v, y.y));
        const childV = add3(mul3(flatV, Math.cos(angle)), mul3(placed.normal, Math.sin(angle)));
        const childFlat = compose(flat, local);
        const walk = place(joint.panel, panel.id, childFlat, childOrigin, childU, childV);
        const right = add(q, scale(x, at + width));
        out.push(vertex(right), ...walk.map((w) => localise(local, w)).slice(1), vertex(o));
        folds.push({
          line: joint.line ?? 'crease',
          path: transformPath({ closed: false, points: [vertex(o), vertex(right)] }, flat),
        });
      }
    }
    if (parent !== null) out.push(vertex(panel.outline[0]));
    return out;
  };

  const outline = place(root, null, IDENTITY, v3(0, 0, 0), v3(1, 0, 0), v3(0, 1, 0));
  const all = [...panels.values()];
  const clean = closedPath(dropStraight(withoutRepeats(outline)));
  return {
    outline: clean,
    holes: all.flatMap((p) => (p.panel.holes ?? []).map((h) => transformPath(h, p.flat))),
    slits: all.flatMap((p) => (p.panel.slits ?? []).map((s) => transformPath(s, p.flat))),
    folds: [
      ...folds,
      ...all.flatMap((p) =>
        (p.panel.folds ?? []).map((f) => ({ line: f.line, path: transformPath(f.path, p.flat) })),
      ),
    ],
    glue: all.filter((p) => p.panel.glue).map((p) => transformPath(closedPath(p.panel.outline), p.flat)),
    labels: all
      .filter((p) => p.panel.label)
      .map((p) => ({ text: p.panel.label as string, at: centreOf(transformPath(closedPath(p.panel.outline), p.flat)) })),
    panels,
  };
}

const localise = (m: Matrix, p: Vertex): Vertex =>
  vertex({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }, p.bulge);

function withoutRepeats(points: Vertex[]): Vertex[] {
  return points.filter((p, i) => dist(p, points[(i + 1) % points.length]) > 1e-6);
}

export function centreOf(path: Path): Point {
  const n = path.points.length;
  return {
    x: path.points.reduce((s, p) => s + p.x, 0) / n,
    y: path.points.reduce((s, p) => s + p.y, 0) / n,
  };
}

/** Everything wrong with the flat blank, in words. Empty when it can be cut from one sheet. */
export function flatProblems(net: FlatNet): string[] {
  const problems: string[] = [];
  const placed = [...net.panels.values()].map((p) => ({
    name: p.panel.label ?? p.panel.id,
    path: transformPath(closedPath(p.panel.outline), p.flat),
  }));
  for (const p of placed) if (selfIntersects(p.path)) problems.push(`The "${p.name}" panel crosses itself.`);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      if (overlaps(placed[i].path, placed[j].path)) {
        problems.push(`"${placed[i].name}" and "${placed[j].name}" lie on top of each other when the blank is flat.`);
      }
    }
  }
  if (!problems.length) {
    const panelArea = placed.reduce((s, p) => s + signedArea(p.path), 0);
    if (Math.abs(panelArea - signedArea(net.outline)) > 0.05) problems.push('The outline does not enclose every panel.');
    if (selfIntersects(net.outline)) problems.push('The outline touches or crosses itself.');
  }
  return problems;
}

/** The size of the folded shape along each of the first panel's own directions, and its height. */
export function foldedSize(net: FlatNet, ignore: string[] = []): Vec3 {
  let lo = v3(Infinity, Infinity, Infinity);
  let hi = v3(-Infinity, -Infinity, -Infinity);
  for (const p of net.panels.values()) {
    if (ignore.includes(p.panel.id)) continue;
    for (const corner of p.panel.outline) {
      const q = folded(p, corner);
      lo = v3(Math.min(lo.x, q.x), Math.min(lo.y, q.y), Math.min(lo.z, q.z));
      hi = v3(Math.max(hi.x, q.x), Math.max(hi.y, q.y), Math.max(hi.z, q.z));
    }
  }
  return sub3(hi, lo);
}

/**
 * How far apart two panel edges end up once folded: the larger of the two
 * end-to-end distances, matching the ends whichever way round they meet.
 */
export function edgeGap(net: FlatNet, a: [string, number], b: [string, number]): number {
  const ends = ([id, edge]: [string, number]) => {
    const p = net.panels.get(id);
    if (!p) throw new GeometryError(`There is no panel called "${id}".`);
    const n = p.panel.outline.length;
    if (!(edge >= 0 && edge < n)) throw new GeometryError(`Panel "${id}" has no edge ${edge}.`);
    return [folded(p, p.panel.outline[edge]), folded(p, p.panel.outline[(edge + 1) % n])];
  };
  const [a0, a1] = ends(a);
  const [b0, b1] = ends(b);
  return Math.min(Math.max(dist3(a0, b0), dist3(a1, b1)), Math.max(dist3(a0, b1), dist3(a1, b0)));
}

/**
 * Whether a folded panel lies flat against another one: how far out of its
 * plane it sits, and how far any corner sticks out past its edge.
 */
export function liesOn(net: FlatNet, flap: string, onto: string): { lift: number; overhang: number } {
  const f = net.panels.get(flap);
  const t = net.panels.get(onto);
  if (!f || !t) throw new GeometryError(`There is no panel called "${f ? onto : flap}".`);
  let lift = 0;
  let overhang = 0;
  const xs = t.panel.outline;
  for (const corner of f.panel.outline) {
    const d = sub3(folded(f, corner), t.origin);
    lift = Math.max(lift, Math.abs(dot3(d, t.normal)));
    const p = { x: dot3(d, t.u), y: dot3(d, t.v) };
    // Panels that receive a flap are convex, so the furthest edge breach is the overhang.
    for (let i = 0; i < xs.length; i++) {
      const a = xs[i];
      const b = xs[(i + 1) % xs.length];
      const dir = unit(sub(b, a));
      overhang = Math.max(overhang, -(dir.x * (p.y - a.y) - dir.y * (p.x - a.x)));
    }
  }
  return { lift, overhang };
}

/* ------------------------------------------------------------------ *
 * Panel outlines
 * ------------------------------------------------------------------ */

export const rect = (w: number, h: number): Vertex[] => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
];

/** A flap that narrows by `left` and `right` towards its free edge. */
export const tapered = (w: number, h: number, left: number, right = left): Vertex[] => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w - right, y: h },
  { x: left, y: h },
];

/** A flap with its two free corners rounded, so it slides in. */
export function roundedFlap(w: number, h: number, radius: number): Vertex[] {
  const r = Math.min(radius, w / 2, h);
  const q = Math.tan(Math.PI / 8);
  const points: Vertex[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h - r, bulge: q },
    { x: w - r, y: h },
    { x: r, y: h, bulge: q },
    { x: 0, y: h - r },
  ];
  // A flap rounded all the way down has straight sides of no length: drop them.
  return points.filter((p, i) => p.bulge || dist(p, points[(i + 1) % points.length]) > 1e-6);
}
