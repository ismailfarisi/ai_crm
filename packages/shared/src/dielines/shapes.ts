import {
  GeometryError,
  add,
  boundsOf,
  closedPath,
  cross,
  dist,
  dot,
  edgesOf,
  heightOf,
  openPath,
  reversed,
  scale,
  selfIntersects,
  sub,
  transformPath,
  unit,
  vertex,
  widthOf,
  type Path,
  type Point,
  type Vertex,
} from './geometry';

/**
 * The outlines a box, a window, a pocket or a loose part can have. Each is
 * drawn centred on 0,0 and fills exactly the width and height it is given.
 */
export const DIELINE_SHAPES = [
  'rectangle',
  'rounded_rectangle',
  'round',
  'oval',
  'hexagon',
  'octagon',
  'heart',
  'arch',
  'pointed_arch',
  'star',
  'polygon',
] as const;
export type DielineShapeKind = (typeof DIELINE_SHAPES)[number];

/**
 * A corner of a free outline, as a percentage of the shape's width and height
 * from its bottom left. `bow` curves the edge that leaves it: 0 is straight, 1
 * a half circle outwards, -1 a half circle inwards.
 */
export interface OutlinePoint {
  x: number;
  y: number;
  bow?: number | null;
}

export interface ShapeSpec {
  kind: DielineShapeKind;
  corner_radius_mm?: number | null;
  points?: OutlinePoint[] | null;
}

const quarter = Math.tan(Math.PI / 8);

export function rectangle(width: number, height: number, radius = 0): Path {
  const w = width / 2;
  const h = height / 2;
  if (radius <= 0) return closedPath([{ x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h }]);
  if (radius > Math.min(w, h) + 1e-9) {
    throw new GeometryError(`A ${radius} mm corner is too round for a side of ${Math.min(width, height)} mm.`);
  }
  const r = Math.min(radius, w, h);
  const points: Vertex[] = [
    { x: -w + r, y: -h },
    { x: w - r, y: -h, bulge: quarter },
    { x: w, y: -h + r },
    { x: w, y: h - r, bulge: quarter },
    { x: w - r, y: h },
    { x: -w + r, y: h, bulge: quarter },
    { x: -w, y: h - r },
    { x: -w, y: -h + r, bulge: quarter },
  ];
  // Fully rounded ends leave a straight side of no length: drop it.
  return closedPath(points.filter((p, i) => p.bulge || dist(p, points[(i + 1) % points.length]) > 1e-6));
}

export const circle = (diameter: number): Path => {
  const r = diameter / 2;
  return closedPath([
    { x: r, y: 0, bulge: quarter },
    { x: 0, y: r, bulge: quarter },
    { x: -r, y: 0, bulge: quarter },
    { x: 0, y: -r, bulge: quarter },
  ]);
};

/** The bulge of an arc that leaves `a` along `tangent` and arrives at `b`. */
function bulgeFrom(a: Point, tangent: Point, b: Point): number {
  const chord = unit(sub(b, a));
  return Math.tan(Math.atan2(cross(tangent, chord), dot(tangent, chord)) / 2);
}

/** Two arcs that join `a` to `b` smoothly, leaving and arriving along the given directions. */
function biarc(a: Point, ta: Point, b: Point, tb: Point): Vertex[] {
  const v = sub(b, a);
  const t = add(ta, tb);
  const A = 2 * (1 - dot(ta, tb));
  const B = 2 * dot(v, t);
  const C = -dot(v, v);
  const d = Math.abs(A) < 1e-9 ? -C / B : (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A);
  const joint = scale(add(add(a, scale(ta, d)), sub(b, scale(tb, d))), 0.5);
  const back = bulgeFrom(b, scale(tb, -1), joint);
  return [vertex(a, bulgeFrom(a, ta, joint)), vertex(joint, -back)];
}

/** An ellipse as smooth arcs, within a few hundredths of a millimetre of the true curve. */
export function oval(width: number, height: number): Path {
  if (Math.abs(width - height) < 1e-9) return circle(width);
  const a = width / 2;
  const b = height / 2;
  const n = 16;
  const points: Vertex[] = [];
  const at = (i: number) => ({ x: a * Math.cos((2 * Math.PI * i) / n), y: b * Math.sin((2 * Math.PI * i) / n) });
  const along = (i: number) =>
    unit({ x: -a * Math.sin((2 * Math.PI * i) / n), y: b * Math.cos((2 * Math.PI * i) / n) });
  for (let i = 0; i < n; i++) points.push(...biarc(at(i), along(i), at(i + 1), along(i + 1)));
  return closedPath(points);
}

function regular(sides: number, turn: number, width: number, height: number): Path {
  const raw = closedPath(
    Array.from({ length: sides }, (_, i) => {
      const angle = turn + (2 * Math.PI * i) / sides;
      return { x: Math.cos(angle), y: Math.sin(angle) };
    }),
  );
  return fit(raw, width, height);
}

/**
 * Two round lobes and two long arcs that meet in a point. The lobes overlap a
 * little, so the dip between them stays open enough to wrap board into.
 */
function heart(width: number, height: number): Path {
  const r = width * 0.28;
  const y0 = height / 2 - r;
  const depth = y0 + height / 2;
  if (depth < width / 2) throw new GeometryError('A heart has to be at least four fifths as tall as it is wide.');
  const reach = width / 2 - r;
  const dip: Point = { x: 0, y: y0 + Math.sqrt(r * r - reach * reach) };
  const side: Point = { x: width / 2, y: y0 };
  const tip: Point = { x: 0, y: -height / 2 };
  const down = bulgeFrom(side, { x: 0, y: -1 }, tip);
  const lobe = bulgeFrom(side, { x: 0, y: 1 }, dip);
  return closedPath([
    vertex(tip, -down),
    vertex(side, lobe),
    vertex(dip, lobe),
    vertex({ x: -width / 2, y: y0 }, -down),
  ]);
}

function arch(width: number, height: number, pointed: boolean): Path {
  const w = width / 2;
  const h = height / 2;
  // A pointed arch is two arcs struck from the opposite springing points.
  const rise = pointed ? width * (Math.sqrt(3) / 2) : w;
  const spring = h - rise;
  if (spring < -h) throw new GeometryError(`An arch ${width} mm wide has to be at least ${Math.ceil(rise)} mm tall.`);
  const foot: Vertex[] =
    spring - -h > 1e-6 ? [{ x: -w, y: -h }, { x: w, y: -h }] : [{ x: -w, y: -h }];
  const top: Vertex[] = pointed
    ? [
        { x: w, y: spring, bulge: Math.tan(Math.PI / 12) },
        { x: 0, y: h, bulge: Math.tan(Math.PI / 12) },
        { x: -w, y: spring },
      ]
    : [{ x: w, y: spring, bulge: 1 }, { x: -w, y: spring }];
  return closedPath(foot.length === 2 ? [...foot, ...top] : top);
}

/** Two squares laid across each other: an eight-pointed star. */
function star(width: number, height: number): Path {
  const inner = 1 / (Math.cos(Math.PI / 8) / Math.cos(Math.PI / 4));
  return fit(
    closedPath(
      Array.from({ length: 16 }, (_, i) => {
        const angle = (Math.PI * i) / 8;
        const r = i % 2 ? inner : 1;
        return { x: r * Math.cos(angle), y: r * Math.sin(angle) };
      }),
    ),
    width,
    height,
  );
}

/** Stretch a straight-edged outline to fill exactly width x height, centred. */
function fit(path: Path, width: number, height: number): Path {
  const b = boundsOf(path);
  const kx = width / widthOf(b);
  const ky = height / heightOf(b);
  return transformPath(path, [kx, 0, 0, ky, (-kx * (b.minX + b.maxX)) / 2, (-ky * (b.minY + b.maxY)) / 2]);
}

function freeOutline(points: OutlinePoint[], width: number, height: number): Path {
  if (points.length < 3 && !points.some((p) => p.bow)) {
    throw new GeometryError('A free outline needs at least three corners.');
  }
  // A bow always means outwards, so a list given clockwise is drawn with its bows turned over, then reversed.
  const sign = signedTurn(points) < 0 ? -1 : 1;
  const drawn = closedPath(
    points.map((p) => vertex({ x: (p.x / 100) * width, y: (p.y / 100) * height }, sign * (p.bow ?? 0))),
  );
  const outline = sign < 0 ? reversed(drawn) : drawn;
  const b = boundsOf(outline);
  const centred = transformPath(outline, [1, 0, 0, 1, -(b.minX + b.maxX) / 2, -(b.minY + b.maxY) / 2]);
  if (selfIntersects(centred)) throw new GeometryError('The outline crosses itself.');
  // Bowed edges can push past the box they were drawn in, so bring the whole outline back to size.
  const k = Math.min(width / widthOf(b), height / heightOf(b));
  return Math.abs(k - 1) < 1e-9 ? centred : transformPath(centred, [k, 0, 0, k, 0, 0]);
}

function signedTurn(points: OutlinePoint[]): number {
  return points.reduce((sum, p, i) => sum + cross(p, points[(i + 1) % points.length]), 0);
}

export function shapePath(shape: ShapeSpec, width: number, height: number): Path {
  if (!(width > 0) || !(height > 0)) throw new GeometryError('A shape needs a width and a height.');
  switch (shape.kind) {
    case 'rectangle':
      return rectangle(width, height);
    case 'rounded_rectangle':
      return rectangle(width, height, shape.corner_radius_mm ?? Math.min(width, height) / 8);
    case 'round':
      return circle(Math.min(width, height));
    case 'oval':
      return oval(width, height);
    case 'hexagon':
      return regular(6, 0, width, height);
    case 'octagon':
      return regular(8, Math.PI / 8, width, height);
    case 'heart':
      return heart(width, height);
    case 'arch':
      return arch(width, height, false);
    case 'pointed_arch':
      return arch(width, height, true);
    case 'star':
      return star(width, height);
    case 'polygon':
      return freeOutline(shape.points ?? [], width, height);
  }
}

export const isStraightEdged = (path: Path): boolean => edgesOf(path).every((e) => !e.bulge);

/* ------------------------------------------------------------------ *
 * Decorated edges
 * ------------------------------------------------------------------ */

export const EDGE_PROFILES = ['plain', 'battlement', 'scallop', 'zigzag'] as const;
export type EdgeProfileKind = (typeof EDGE_PROFILES)[number];

export interface EdgeProfile {
  kind: EdgeProfileKind;
  /** How far the pattern reaches down from the top edge. */
  depth_mm: number;
  /** Rough width of one repeat; it is adjusted so a whole number fits. */
  pitch_mm: number;
}

/**
 * The top edge of a strip `length` long, from right to left at height 0, with
 * the pattern cut down into it. The pattern starts and ends at full height, so
 * corners stay whole.
 */
export function profiledEdge(length: number, profile: EdgeProfile | null | undefined): Vertex[] {
  const plain: Vertex[] = [{ x: length, y: 0 }, { x: 0, y: 0 }];
  if (!profile || profile.kind === 'plain') return plain;
  const { kind, depth_mm: d } = profile;
  if (kind === 'battlement') {
    // n teeth and n - 1 gaps, all the same width.
    const teeth = Math.max(2, Math.round((length / profile.pitch_mm + 0.5)));
    const w = length / (2 * teeth - 1);
    const out: Vertex[] = [];
    for (let i = 0; i < 2 * teeth - 1; i++) {
      const right = length - i * w;
      const y = i % 2 ? -d : 0;
      out.push({ x: right, y }, { x: right - w, y });
    }
    return out;
  }
  const n = Math.max(1, Math.round(length / profile.pitch_mm));
  const w = length / n;
  const out: Vertex[] = [];
  for (let i = 0; i < n; i++) {
    const right = length - i * w;
    if (kind === 'zigzag') out.push({ x: right, y: 0 }, { x: right - w / 2, y: -d });
    else out.push({ x: right, y: 0, bulge: -Math.min(1, (2 * d) / w) });
  }
  out.push({ x: 0, y: 0 });
  return out;
}

export const edgePath = (vertices: Vertex[]): Path => openPath(vertices);
