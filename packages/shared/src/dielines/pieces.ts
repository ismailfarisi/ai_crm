import {
  GeometryError,
  arcOf,
  bleedAround,
  boundsOf,
  clearanceInside,
  closedPath,
  cross,
  dist,
  dot,
  dropStraight,
  edgeLength,
  edgesOf,
  gapBetween,
  heightOf,
  line,
  offsetPath,
  pointOnArc,
  round,
  selfIntersects,
  signedArea,
  sub,
  translate,
  unit,
  widthOf,
  type Path,
  type Point,
  type Vertex,
} from './geometry';
import { BOARD_INFO, COVERING_INFO, LINING_INFO, type DielineBoard, type DielineCovering, type DielineLining } from './materials';
import { flatProblems, type FlatNet, type FoldLine } from './net';
import { circle, profiledEdge, shapePath, type EdgeProfile, type ShapeSpec } from './shapes';
import type { DielineCheck, DielinePart, DielinePartGroup } from './types';
import type { DielineCutout, DielinePocket } from './spec';

/** The narrowest strip of board worth leaving between two cuts, or a cut and an edge. */
export const MIN_BRIDGE_MM = 5;
/** The largest sheet a small shop usually has: greyboard at 700 x 1000. */
export const SHEET_MM = { width: 1000, height: 700 };

/** Everything a drawing collects while it is being built. */
export class Drawing {
  readonly parts: DielinePart[] = [];
  readonly checks: DielineCheck[] = [];
  readonly assumptions: string[] = [];

  constructor(
    readonly board: DielineBoard,
    readonly t: number,
    readonly covering: DielineCovering,
    readonly c: number,
    readonly turnIn: number,
    readonly lining: { material: DielineLining | null; walls: boolean } = { material: null, walls: false },
  ) {}

  assume(note: string): void {
    if (!this.assumptions.includes(note)) this.assumptions.push(note);
  }

  check(id: string, ok: boolean, good: string, bad: string, partId?: string): void {
    this.checks.push({ id, status: ok ? 'pass' : 'fail', message: ok ? good : bad, partId });
  }

  warn(id: string, message: string, partId?: string): void {
    this.checks.push({ id, status: 'warn', message, partId });
  }

  part(input: PartInput): DielinePart {
    const b = boundsOf(input.outline);
    const move = (p: Path) => translate(p, -b.minX, -b.minY);
    const holes = (input.holes ?? []).map(move);
    const outline = move(input.outline);
    const part: DielinePart = {
      id: input.id,
      name: input.name,
      group: input.group,
      material: input.material,
      thicknessMm: input.thicknessMm,
      perBox: input.perBox ?? 1,
      outline,
      holes,
      slits: (input.slits ?? []).map(move),
      folds: (input.folds ?? []).map((f) => ({ line: f.line, path: move(f.path) })),
      magnets: (input.magnets ?? []).map(move),
      bleed: input.bleedMm ? bleedAround(outline, input.bleedMm) : [],
      glue: (input.glue ?? []).map(move),
      labels: (input.labels ?? []).map((l) => ({ text: l.text, at: { x: l.at.x - b.minX, y: l.at.y - b.minY } })),
      notes: input.notes ?? [],
      blankWidthMm: round(widthOf(b), 2),
      blankHeightMm: round(heightOf(b), 2),
    };
    this.parts.push(part);
    this.inspect(part, Boolean(input.bleedMm));
    return part;
  }

  /** Checks every piece gets, whatever it is. */
  private inspect(part: DielinePart, printed: boolean): void {
    const at = part.id;
    const closed = part.outline.closed && signedArea(part.outline) > 1 && !selfIntersects(part.outline);
    this.check(
      `${at}.outline`,
      closed,
      `${part.name}: one closed cut line that never crosses itself.`,
      `${part.name}: the cut line is not a clean closed shape.`,
      at,
    );
    if (!closed) return;
    part.holes.forEach((hole, i) => {
      const room = clearanceInside(hole, part.outline);
      const name = `Opening ${i + 1} on ${part.name.toLowerCase()}`;
      this.check(
        `${at}.hole${i + 1}`,
        room >= 0.8 && !selfIntersects(hole),
        `${name} is ${round(room, 1)} mm clear of the edge.`,
        `${name} runs over the edge of the piece.`,
        at,
      );
      for (let j = i + 1; j < part.holes.length; j++) {
        const gap = gapBetween(hole, part.holes[j]);
        if (gap < 0.8) {
          this.check(`${at}.holes${i + 1}-${j + 1}`, false, '', `Openings ${i + 1} and ${j + 1} on ${part.name.toLowerCase()} run into each other.`, at);
        }
      }
    });
    if (printed && !part.bleed.length) {
      this.check(`${at}.bleed`, false, '', `${part.name}: the bleed line could not be drawn.`, at);
    }
    const [long, short] = [Math.max(part.blankWidthMm, part.blankHeightMm), Math.min(part.blankWidthMm, part.blankHeightMm)];
    if (long > SHEET_MM.width || short > SHEET_MM.height) {
      this.warn(
        `${at}.sheet`,
        `${part.name} is ${Math.round(long)} x ${Math.round(short)} mm, bigger than a ${SHEET_MM.width} x ${SHEET_MM.height} mm sheet. It has to be made in two pieces or on a larger sheet.`,
        at,
      );
    }
  }

  /** A part from a folding blank, with the blank's own faults reported. */
  netPart(net: FlatNet, input: Omit<PartInput, 'outline'>): DielinePart {
    for (const [i, problem] of flatProblems(net).entries()) {
      this.check(`${input.id}.flat${i + 1}`, false, '', `${input.name}: ${problem}`, input.id);
    }
    return this.part({
      ...input,
      outline: net.outline,
      holes: [...net.holes, ...(input.holes ?? [])],
      slits: [...net.slits, ...(input.slits ?? [])],
      folds: [...net.folds, ...(input.folds ?? [])],
      glue: [...net.glue, ...(input.glue ?? [])],
      labels: input.labels ?? net.labels,
    });
  }

  get boardLabel(): string {
    return `${BOARD_INFO[this.board].label} ${round(this.t, 2)} mm`;
  }

  get coveringLabel(): string {
    return `${COVERING_INFO[this.covering].label}, about ${round(this.c, 2)} mm`;
  }

  /** The lining's own label and thickness; a plain paper when nobody chose one. */
  get liner(): { material: string; thicknessMm: number } {
    if (!this.lining.material) return { material: 'Art paper or lining, about 0.2 mm', thicknessMm: 0.2 };
    return liningOf(this.lining.material);
  }

  get covered(): boolean {
    return this.covering !== 'none';
  }

  /** Bleed on a covering: only paper is printed to the edge. */
  get coveringBleed(): number | undefined {
    return this.covering === 'printed_paper' ? 3 : undefined;
  }
}

export const liningOf = (lining: DielineLining): { material: string; thicknessMm: number } => ({
  material: `${LINING_INFO[lining].label}, about ${LINING_INFO[lining].thicknessMm} mm`,
  thicknessMm: LINING_INFO[lining].thicknessMm,
});

export interface PartInput {
  id: string;
  name: string;
  group: DielinePartGroup;
  material: string;
  thicknessMm: number;
  perBox?: number;
  outline: Path;
  holes?: Path[];
  slits?: Path[];
  folds?: { line: FoldLine; path: Path }[];
  magnets?: Path[];
  glue?: Path[];
  labels?: { text: string; at: Point }[];
  notes?: string[];
  bleedMm?: number;
}

export const shapeOf = (s: {
  shape: ShapeSpec['kind'];
  corner_radius_mm?: number | null;
  outline?: ShapeSpec['points'];
}): ShapeSpec => ({ kind: s.shape, corner_radius_mm: s.corner_radius_mm, points: s.outline });

/** A cut-out drawn around its own centre, moved to where it was asked for. */
export const openingPath = (o: DielineCutout | DielinePocket, centre: Point): Path =>
  translate(
    shapePath(shapeOf(o), o.width_mm, o.height_mm),
    centre.x + (o.from_centre_x_mm ?? 0),
    centre.y + (o.from_centre_y_mm ?? 0),
  );

/**
 * How a covering goes round a window: a smaller hole, and slits from its edge
 * to the board's window so the covering turns in all round.
 */
export function turnedWindow(window: Path, turnMm = 10): { holes: Path[]; slits: Path[] } {
  const b = boundsOf(window);
  const smallest = Math.min(widthOf(b), heightOf(b));
  const turn = Math.min(turnMm, smallest / 3);
  let inner: Path | null = null;
  try {
    inner = smallest >= 15 ? offsetPath(window, -turn) : null;
  } catch (err) {
    if (!(err instanceof GeometryError)) throw err;
  }
  if (!inner) {
    // Too small or too pointed to turn in: cut the covering with the board.
    return { holes: [window], slits: [] };
  }
  const target = inner;
  const slits = nicks(window, target);
  return { holes: [inner], slits };
}

/**
 * Cuts from every corner of `from`, and every few millimetres of its curves,
 * across the turned edge to `to`. A corner is cut to the matching corner, so
 * the two flaps beside it meet in a mitre.
 */
function nicks(from: Path, to: Path): Path[] {
  return reliefPoints(from, 12).map((p) => {
    const across = nearestOn(to, p);
    if (!p.corner) return line(p, across);
    const corner = to.points.reduce((a, b) => (dist(b, p) < dist(a, p) ? b : a));
    return line(p, dist(corner, p) < dist(across, p) * 4 ? { x: corner.x, y: corner.y } : across);
  });
}

/** Corners, and evenly spaced points along curves: where a turned edge has to be nicked. */
export function reliefPoints(path: Path, spacing: number): (Point & { corner: boolean })[] {
  const edges = edgesOf(path);
  const out: (Point & { corner: boolean })[] = [];
  edges.forEach((e, i) => {
    const before = edges[(i + edges.length - 1) % edges.length];
    const curved = Boolean(e.bulge || before.bulge);
    const corner = Math.abs(turnAt(before, e)) > 0.05;
    if (curved || corner) out.push({ x: e.a.x, y: e.a.y, corner });
    if (e.bulge) {
      const arc = arcOf(e.a, e.b, e.bulge);
      const n = Math.max(1, Math.round(edgeLength(e) / spacing));
      for (let k = 1; k < n; k++) out.push({ ...pointOnArc(arc, k / n), corner: false });
    }
  });
  // Where short arcs meet, keep the nicks from crowding.
  return out.filter((p, i) => out.slice(0, i).every((q) => dist(p, q) > spacing * 0.4));
}

const headingAtEnd = (e: { a: Vertex; b: Vertex; bulge: number }): Point => {
  if (!e.bulge) return unit(sub(e.b, e.a));
  const arc = arcOf(e.a, e.b, e.bulge);
  const s = Math.sign(arc.sweep);
  const angle = arc.from + arc.sweep;
  return { x: -s * Math.sin(angle), y: s * Math.cos(angle) };
};
const headingAtStart = (e: { a: Vertex; b: Vertex; bulge: number }): Point => {
  if (!e.bulge) return unit(sub(e.b, e.a));
  const arc = arcOf(e.a, e.b, e.bulge);
  const s = Math.sign(arc.sweep);
  return { x: -s * Math.sin(arc.from), y: s * Math.cos(arc.from) };
};
type EdgeLike = { a: Vertex; b: Vertex; bulge: number };
/** How sharply the outline turns between two edges, in radians. Negative is a corner that points into the box. */
export const turnAt = (before: EdgeLike, after: EdgeLike): number => {
  const u = headingAtEnd(before);
  const v = headingAtStart(after);
  return Math.atan2(cross(u, v), dot(u, v));
};

function nearestOn(path: Path, p: Point): Point {
  let best: Point = path.points[0];
  for (const e of edgesOf(path)) {
    const candidates: Point[] = [e.a, e.b];
    if (e.bulge) {
      const arc = arcOf(e.a, e.b, e.bulge);
      for (let k = 1; k < 24; k++) candidates.push(pointOnArc(arc, k / 24));
    } else {
      const d = sub(e.b, e.a);
      const t = Math.max(0, Math.min(1, dot(sub(p, e.a), d) / dot(d, d)));
      candidates.push({ x: e.a.x + d.x * t, y: e.a.y + d.y * t });
    }
    for (const q of candidates) if (dist(q, p) < dist(best, p)) best = q;
  }
  return { x: best.x, y: best.y };
}

/* ------------------------------------------------------------------ *
 * Walls that go round a shape
 * ------------------------------------------------------------------ */

export interface Development {
  /** Length of the strip that goes round. */
  length: number;
  /** Where it folds sharply, measured from its start. */
  corners: number[];
  /** Which of those corners point into the box, as in the dip of a heart. */
  inward: number[];
  /** The tightest curve it has to follow, or null when it has none. */
  tightestRadius: number | null;
  /** Distance along the strip to the middle of each side of the box. */
  sides: Record<'front' | 'right' | 'back' | 'left', number>;
}

/**
 * Unroll the wall that stands round `outside`. Straight runs are measured on
 * the outer face, which is where a V-groove cut from the inside hinges; curves
 * on the middle of the board, which neither stretches nor shrinks when it is
 * bent. A corner that points into the box is grooved from the outside and
 * hinges on the inner face, a little further along on both sides of it.
 */
export function develop(outside: Path, thickness: number): Development {
  const edges = edgesOf(outside);
  const corners: number[] = [];
  const inward: number[] = [];
  let at = 0;
  let tightest: number | null = null;
  const spots: { point: Point; at: number }[] = [];
  const turns = edges.map((e, i) => turnAt(edges[(i + edges.length - 1) % edges.length], e));
  const hinge = (turn: number) => (turn < -0.05 ? thickness * Math.tan(-turn / 2) : 0);
  edges.forEach((e, i) => {
    const turn = turns[i];
    if (i > 0 && Math.abs(turn) > 0.05) {
      corners.push(at);
      if (turn < 0) inward.push(at);
    }
    let length = edgeLength(e);
    if (e.bulge) {
      const arc = arcOf(e.a, e.b, e.bulge);
      const inner = arc.radius - (Math.sign(arc.sweep) * thickness) / 2;
      length = Math.abs(arc.sweep) * inner;
      tightest = Math.min(tightest ?? Infinity, inner);
      for (let k = 0; k < 32; k++) spots.push({ point: pointOnArc(arc, k / 32), at: at + (length * k) / 32 });
    } else {
      for (let k = 0; k < 32; k++) {
        spots.push({ point: { x: e.a.x + ((e.b.x - e.a.x) * k) / 32, y: e.a.y + ((e.b.y - e.a.y) * k) / 32 }, at: at + (length * k) / 32 });
      }
    }
    at += length + hinge(turn) + hinge(turns[(i + 1) % edges.length]);
  });
  const b = boundsOf(outside);
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  const nearest = (p: Point) => spots.reduce((x, y) => (dist(y.point, p) < dist(x.point, p) ? y : x)).at;
  return {
    length: at,
    corners,
    inward,
    tightestRadius: tightest,
    sides: {
      front: nearest({ x: mx, y: b.minY }),
      right: nearest({ x: b.maxX, y: my }),
      back: nearest({ x: mx, y: b.maxY }),
      left: nearest({ x: b.minX, y: my }),
    },
  };
}

/**
 * A flat strip with its top edge plain or decorated, from 0,0. Where the strip
 * folds, the pattern starts afresh on each side, so it never breaks on a corner.
 */
export function stripPath(length: number, height: number, edge?: EdgeProfile | null, corners: number[] = []): Path {
  if (edge && edge.kind !== 'plain' && edge.depth_mm > height - MIN_BRIDGE_MM) {
    throw new GeometryError(
      `An edge pattern ${round(edge.depth_mm, 1)} mm deep leaves too little of a ${round(height, 1)} mm strip.`,
    );
  }
  const stops = [0, ...corners, length];
  const sides = stops.slice(1).map((to, i) => ({ from: stops[i], width: to - stops[i] }));
  const perSide = edge && edge.kind !== 'plain' && sides.every((s) => s.width >= 9);
  const top = (perSide ? [...sides].reverse() : [{ from: 0, width: length }]).flatMap(({ from, width }, i) =>
    profiledEdge(width, edge)
      .slice(i ? 1 : 0)
      .map((p) => ({ ...p, x: p.x + from, y: p.y + height })),
  );
  return closedPath(dropStraight([{ x: 0, y: 0 }, { x: length, y: 0 }, ...top]));
}

/** The strip, with its folds, for a wall that stands round a shape. */
export function wallStrip(
  d: Drawing,
  input: {
    id: string;
    name: string;
    outside: Path;
    height: number;
    thickness?: number;
    material?: string;
    perBox?: number;
    edge?: EdgeProfile | null;
    holes?: Path[];
    /** Places the wall's magnets once it is known where its sides are. */
    magnets?: (sides: Development['sides']) => Path[];
    notes?: string[];
    group?: DielinePartGroup;
  },
): Development {
  const t = input.thickness ?? d.t;
  const dev = develop(input.outside, t);
  const notes = [...(input.notes ?? [])];
  if (dev.tightestRadius !== null) {
    notes.push(`Bends to a ${round(dev.tightestRadius, 1)} mm radius at its tightest. The two ends butt together.`);
    if (dev.tightestRadius < t * 15) {
      d.warn(
        `${input.id}.bend`,
        `${input.name}: ${round(t, 2)} mm board can crack on a ${round(dev.tightestRadius, 1)} mm radius. Cut relief lines on the inside or laminate two thinner boards.`,
        input.id,
      );
    }
  } else {
    notes.push('The two ends butt together at a corner.');
  }
  if (dev.inward.length) {
    const where = dev.inward.map((x) => `${round(x, 1)} mm`).join(', ');
    notes.push(`Folds the other way at ${where} from the left end: groove ${dev.inward.length === 1 ? 'that one' : 'those'} from the other face.`);
  }
  d.part({
    id: input.id,
    name: input.name,
    group: input.group ?? 'board',
    material: input.material ?? d.boardLabel,
    thicknessMm: t,
    perBox: input.perBox,
    outline: stripPath(dev.length, input.height, input.edge, dev.corners),
    holes: input.holes,
    magnets: input.magnets?.(dev.sides),
    folds: dev.corners.map((x) => ({
      line: 'v_groove' as const,
      path: line({ x, y: 0 }, { x, y: input.height - (input.edge && input.edge.kind !== 'plain' ? input.edge.depth_mm : 0) }),
    })),
    labels: [{ text: input.name, at: { x: dev.length / 2, y: input.height / 2 } }],
    notes,
  });
  return dev;
}

/** A flat piece of covering that turns over the edge of a plate all round. */
export function plateCovering(
  d: Drawing,
  input: { id: string; name: string; plate: Path; turnMm: number; perBox?: number; windows?: Path[]; notes?: string[] },
): void {
  const outline = offsetPath(input.plate, input.turnMm);
  const nickTo = offsetPath(input.plate, d.t / 2 + 0.5);
  const windows = (input.windows ?? []).map((w) => turnedWindow(w));
  d.part({
    id: input.id,
    name: input.name,
    group: 'covering',
    material: d.coveringLabel,
    thicknessMm: d.c,
    perBox: input.perBox,
    outline,
    holes: windows.flatMap((w) => w.holes),
    slits: [...nicks(nickTo, outline), ...windows.flatMap((w) => w.slits)],
    folds: [{ line: 'fold_guide', path: input.plate }],
    labels: [{ text: input.name, at: middle(outline) }],
    notes: [`Turns over the edge by ${round(input.turnMm, 1)} mm. Slits stop short of the board.`, ...(input.notes ?? [])],
    bleedMm: d.coveringBleed,
  });
}

export function middle(path: Path): Point {
  const b = boundsOf(path);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

export const magnetAt = (p: Point, diameter = 10): Path => translate(circle(diameter), p.x, p.y);
