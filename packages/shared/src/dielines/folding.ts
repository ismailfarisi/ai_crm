import {
  GeometryError,
  boundsOf,
  closedPath,
  cross,
  dist,
  dot,
  line,
  offsetPath,
  round,
  sub,
  transformPath,
  translate,
  type Path,
  type Vertex,
} from './geometry';
import { BOARD_INFO } from './materials';
import {
  centreOf,
  edgeGap,
  flattenNet,
  foldedSize,
  folded,
  liesOn,
  rect,
  roundedFlap,
  tapered,
  type FlatNet,
  type Joint,
  type Panel,
} from './net';
import { Drawing, MIN_BRIDGE_MM, openingPath } from './pieces';
import { circle, isStraightEdged, profiledEdge, type EdgeProfile } from './shapes';
import type { CutoutPlace, DielineCutout, DielinePanelSpec, DielineSpec } from './spec';

/**
 * Folding boxes, cut from one sheet.
 *
 * Sizes are measured crease to crease, on the middle of the board: an inside
 * size plus one thickness, because each 90 degree fold takes half a thickness
 * from either side. Heights with flaps folded over each other get two.
 */

const TOUCH = 0.6;
const GLUE = 15;

export interface Size {
  length: number;
  width: number;
  height: number;
}

/** Cut-outs on a folding blank whose body panels all stand upright on the sheet. */
function cutUpright(d: Drawing, net: FlatNet, cutouts: DielineCutout[], where: Partial<Record<CutoutPlace, string>>): Path[] {
  return cutouts.map((cutout, i) => {
    const id = where[cutout.on];
    const placed = id ? net.panels.get(id) : undefined;
    if (!placed) throw new GeometryError(`This style has no ${cutout.on} panel to cut an opening in.`);
    const panel = transformPath(closedPath(placed.panel.outline), placed.flat);
    const hole = openingPath(cutout, centreOf(panel));
    checkRoom(d, hole, panel, `cutout${i + 1}`, cutout);
    return hole;
  });
}

/** Cut-outs on trays, whose walls lie round the floor: each is placed the way its own wall stands. */
function cutOnWalls(d: Drawing, net: FlatNet, cutouts: DielineCutout[], where: Partial<Record<CutoutPlace, string>>): Path[] {
  return cutouts.map((cutout, i) => {
    const id = where[cutout.on];
    const placed = id ? net.panels.get(id) : undefined;
    if (!placed) throw new GeometryError(`This style has no ${cutout.on} panel to cut an opening in.`);
    const outline = closedPath(placed.panel.outline);
    const b = boundsOf(outline);
    const hole = openingPath(cutout, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
    checkRoom(d, hole, outline, `cutout${i + 1}`, cutout);
    return transformPath(hole, placed.flat);
  });
}

export function checkRoom(d: Drawing, hole: Path, panel: Path, id: string, cutout: DielineCutout): void {
  const a = boundsOf(hole);
  const b = boundsOf(panel);
  const room = Math.min(a.minX - b.minX, b.maxX - a.maxX, a.minY - b.minY, b.maxY - a.maxY);
  const name = `The opening on the ${cutout.on}`;
  d.check(
    `${id}.room`,
    room >= MIN_BRIDGE_MM,
    `${name} leaves ${round(room, 1)} mm of board round it.`,
    room < 0
      ? `${name} (${cutout.width_mm} x ${cutout.height_mm} mm) is bigger than the panel or runs off it.`
      : `${name} leaves only ${round(room, 1)} mm of board at its narrowest. At least ${MIN_BRIDGE_MM} mm is needed.`,
  );
}

const cartonPart = (d: Drawing, net: FlatNet, id: string, name: string, holes: Path[] = [], notes: string[] = [], perBox = 1) =>
  d.netPart(net, {
    id,
    name,
    group: 'carton',
    material: d.boardLabel,
    thicknessMm: d.t,
    holes,
    notes,
    perBox,
    bleedMm: BOARD_INFO[d.board].bleedMm,
  });

function checkSize(d: Drawing, net: FlatNet, expected: Size, id: string, ignore: string[] = [], along: ['x' | 'y' | 'z', 'x' | 'y' | 'z', 'x' | 'y' | 'z'] = ['x', 'z', 'y']): void {
  const s = foldedSize(net, ignore);
  const got = { length: s[along[0]], width: s[along[1]], height: s[along[2]] };
  const off = Math.max(
    Math.abs(got.length - expected.length),
    Math.abs(got.width - expected.width),
    Math.abs(got.height - expected.height),
  );
  const words = (x: Size) => `${round(x.length, 1)} x ${round(x.width, 1)} x ${round(x.height, 1)} mm`;
  d.check(
    `${id}.folded-size`,
    off <= TOUCH,
    `Folded up on screen it measures ${words(got)} between creases, as it should.`,
    `Folded up on screen it measures ${words(got)} between creases, not ${words(expected)}.`,
  );
}

function checkGlue(d: Drawing, net: FlatNet, flap: string, onto: string, id: string): void {
  const { lift, overhang } = liesOn(net, flap, onto);
  d.check(
    `${id}.glue`,
    lift <= Math.max(TOUCH, d.t) && overhang <= TOUCH,
    'The glue flap lies flat behind its panel.',
    `The glue flap misses its panel by ${round(Math.max(lift, overhang), 1)} mm.`,
  );
}

/** Four walls in a row with a glue flap: the body of a tuck box or a shipping carton. */
function tube(L: number, W: number, H: number, glue: number, flaps: { top: (side: 'long' | 'short', which: string) => Joint[]; bottom: (side: 'long' | 'short', which: string) => Joint[] }): Panel {
  // Looking outwards along the row, edge 1 of every wall after the front is its bottom and edge 3 its top.
  const left: Panel = {
    id: 'left',
    label: 'Left',
    outline: rect(H, W - 0.5),
    children: [
      ...flaps.top('short', 'left').map((j) => ({ ...j, edge: 3 })),
      ...flaps.bottom('short', 'left').map((j) => ({ ...j, edge: 1 })),
    ],
  };
  const back: Panel = {
    id: 'back',
    label: 'Back',
    outline: rect(H, L),
    children: [
      { panel: left, edge: 2, fold: 90 },
      ...flaps.top('long', 'back').map((j) => ({ ...j, edge: 3 })),
      ...flaps.bottom('long', 'back').map((j) => ({ ...j, edge: 1 })),
    ],
  };
  const right: Panel = {
    id: 'right',
    label: 'Right',
    outline: rect(H, W),
    children: [
      { panel: back, edge: 2, fold: 90 },
      ...flaps.top('short', 'right').map((j) => ({ ...j, edge: 3 })),
      ...flaps.bottom('short', 'right').map((j) => ({ ...j, edge: 1 })),
    ],
  };
  return {
    id: 'front',
    label: 'Front',
    outline: rect(L, H),
    children: [
      { panel: right, edge: 1, fold: 90 },
      { panel: { id: 'glue', outline: tapered(H - 2, glue, glue * 0.27), glue: true }, edge: 3, fold: 90 },
      ...flaps.top('long', 'front').map((j) => ({ ...j, edge: 2 })),
      ...flaps.bottom('long', 'front').map((j) => ({ ...j, edge: 0 })),
    ],
  };
}

const UPRIGHT = { front: 'front', back: 'back', left: 'left', right: 'right' } as const;

export function tuckEnd(d: Drawing, spec: DielineSpec, inside: Size): Size {
  const t = d.t;
  const L = inside.length + t;
  const W = inside.width + t;
  const H = inside.height + 2 * t;
  const straight = spec.tuck === 'straight';
  if (!spec.tuck) d.assume('Reverse tuck: the top closes to the front and the bottom to the back.');
  const tuckDepth = Math.min(20, Math.max(10, W * 0.5));
  const dustDepth = Math.min(L / 2 - 1, W * 0.75);
  if (dustDepth < 8 || W < 12) throw new GeometryError('A tuck end box this narrow has no room for its flaps. Use a sleeve or a tray.');
  const lid = (end: string): Joint => ({
    edge: 0,
    fold: 90,
    panel: {
      id: `lid-${end}`,
      label: end === 'top' ? 'Top' : 'Bottom',
      outline: rect(L - 1, W - t),
      children: [
        {
          edge: 2,
          fold: 90,
          panel: { id: `tuck-${end}`, outline: roundedFlap(L - 1, tuckDepth, tuckDepth * 0.75) },
        },
      ],
    },
  });
  const dust = (end: string, side: string): Joint => ({
    edge: 0,
    fold: 90,
    panel: { id: `dust-${end}-${side}`, outline: tapered(W - 2, dustDepth, Math.min(6, W * 0.1)) },
  });
  const topOn = 'back';
  const bottomOn = straight ? 'back' : 'front';
  const net = flattenNet(
    tube(L, W, H, Math.min(GLUE, W * 0.7), {
      top: (side, which) => (side === 'short' ? [dust('top', which)] : which === topOn ? [lid('top')] : []),
      bottom: (side, which) => (side === 'short' ? [dust('bottom', which)] : which === bottomOn ? [lid('bottom')] : []),
    }),
  );
  const holes = cutUpright(d, net, spec.cutouts ?? [], { ...UPRIGHT, lid: 'lid-top', base: 'lid-bottom' });
  cartonPart(d, net, 'carton', 'Carton', holes, ['Drawn from the printed side.', 'No slit lock on the tucks: add one if the board springs open.']);
  checkSize(d, net, { length: L, width: W, height: H }, 'carton', ['glue']);
  checkGlue(d, net, 'glue', 'left', 'carton');
  const reach = foldedReach(net, 'tuck-top', 'front', topOn);
  d.check(
    'carton.tuck',
    reach >= t * 0.5 && reach <= t + TOUCH,
    'The top tuck slides in just behind the front panel.',
    'The top tuck does not land behind the front panel.',
  );
  return { length: inside.length + 2 * t, width: inside.width + 2 * t, height: H + t };
}

/** How far a folded tuck sits behind the wall it closes against. */
function foldedReach(net: FlatNet, tuck: string, wall: string, hinge: string): number {
  const flap = net.panels.get(tuck);
  const front = net.panels.get(wall);
  const back = net.panels.get(hinge);
  if (!flap || !front || !back) return -1;
  const p = folded(flap, { x: 0, y: 0 });
  const d = { x: p.x - front.origin.x, y: p.y - front.origin.y, z: p.z - front.origin.z };
  return d.x * front.normal.x + d.y * front.normal.y + d.z * front.normal.z;
}

export function sleeve(d: Drawing, spec: DielineSpec, inside: Size): Size {
  const t = d.t;
  // Room for the box to slide: half a millimetre on each side.
  const W = inside.width + 1 + t;
  const H = inside.height + 1 + t;
  const L = inside.length;
  d.assume('The sleeve is 1 mm wider and taller inside than the size given, so the box slides, and open at both short ends.');
  const front: Panel = { id: 'front', label: 'Front side', outline: rect(L, H - 0.5) };
  const base: Panel = { id: 'base', label: 'Underside', outline: rect(L, W), children: [{ panel: front, edge: 2, fold: 90 }] };
  const back: Panel = { id: 'back', label: 'Back side', outline: rect(L, H), children: [{ panel: base, edge: 2, fold: 90 }] };
  const glueDepth = Math.min(GLUE, H - 1);
  const top: Panel = {
    id: 'top',
    label: 'Top',
    outline: rect(L, W),
    children: [
      { panel: back, edge: 2, fold: 90 },
      { panel: { id: 'glue', outline: tapered(L - 2, glueDepth, 4), glue: true }, edge: 0, fold: 90 },
    ],
  };
  const net = flattenNet(top);
  const holes = cutUpright(d, net, spec.cutouts ?? [], { lid: 'top', base: 'base', front: 'front', back: 'back' });
  cartonPart(d, net, 'sleeve', 'Sleeve', holes, ['Drawn from the printed side.']);
  checkSize(d, net, { length: L, width: W, height: H }, 'sleeve', ['glue'], ['x', 'y', 'z']);
  checkGlue(d, net, 'glue', 'front', 'sleeve');
  return { length: L, width: W + t, height: H + t };
}

/** One tray with glued corners round any straight-sided floor. `floor` is measured on the middle of the board. */
export function trayNet(floor: Path, height: number, edge?: EdgeProfile | null, glueDepth = GLUE): FlatNet {
  if (!isStraightEdged(floor)) {
    throw new GeometryError('A folding tray needs straight sides. For a curved shape use a rigid box.');
  }
  const p = floor.points;
  const n = p.length;
  const walls: Joint[] = p.map((a, i) => {
    const b = p[(i + 1) % n];
    const before = p[(i + n - 1) % n];
    const width = dist(a, b);
    const u = sub(a, before);
    const v = sub(b, a);
    const turn = Math.atan2(cross(u, v), dot(u, v));
    if (turn <= 0.1) throw new GeometryError('A folding tray cannot have inward corners. Use a rigid box for that shape.');
    // The tab has to stay inside the wedge between its wall and the next one.
    const wedge = Math.min(turn, Math.PI / 2) - 0.14;
    const near = 1 / Math.tan(wedge);
    const depth = Math.min(glueDepth, dist(before, a) * 0.45, ((height - 1) * 0.7) / (near + 0.1));
    const wall: Vertex[] = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      ...profiledEdge(width, edge).map((q) => ({ ...q, y: q.y + height })),
    ];
    const tabHeight = height - 1 - (edge && edge.kind !== 'plain' ? edge.depth_mm : 0);
    return {
      edge: i,
      fold: 90,
      panel: {
        id: `wall-${i}`,
        outline: wall,
        children: [
          {
            edge: 1,
            // Looking outwards across this edge the wall's foot is on the right.
            at: height - 0.5 - tabHeight,
            fold: (turn * 180) / Math.PI,
            panel: { id: `tab-${i}`, outline: tapered(tabHeight, depth, depth * 0.1, depth * near), glue: true },
          },
        ],
      },
    };
  });
  return flattenNet({ id: 'floor', label: 'Floor', outline: p.map((q) => ({ x: q.x, y: q.y })), children: walls });
}

export function foldingTray(d: Drawing, spec: DielineSpec, floorInside: Path, inside: Size, edge: EdgeProfile | null): Size {
  const t = d.t;
  const height = inside.height + t / 2;
  const build = (id: string, name: string, floor: Path, h: number, profile: EdgeProfile | null, cutouts: DielineCutout[], places: Partial<Record<CutoutPlace, string>>) => {
    const net = trayNet(floor, h, profile);
    const holes = cutOnWalls(d, net, cutouts, places);
    cartonPart(d, net, id, name, holes, ['Drawn from the printed side. Every corner has a glue tab that goes inside the next wall.']);
    const n = floor.points.length;
    let gap = 0;
    for (let i = 0; i < n; i++) {
      const previous = net.panels.get(`wall-${(i + n - 1) % n}`);
      gap = Math.max(gap, edgeGap(net, [`wall-${i}`, 1], [`wall-${(i + n - 1) % n}`, (previous?.panel.outline.length ?? 4) - 1]));
    }
    for (let i = 0; i < n; i++) {
      const { lift, overhang } = liesOn(net, `tab-${i}`, `wall-${(i + n - 1) % n}`);
      // A decorated wall dips below its own tab, so only a plain one can be asked to cover it.
      gap = Math.max(gap, lift, profile && profile.kind !== 'plain' ? 0 : overhang);
    }
    d.check(`${id}.corners`, gap <= TOUCH, `${name}: all ${n} corners close when it is folded.`, `${name}: a corner is off by ${round(gap, 1)} mm when folded.`);
  };
  const floor = offsetPath(floorInside, t / 2);
  const rectangular = floor.points.length === 4;
  const all = spec.cutouts ?? [];
  const onLid = all.filter((c) => c.on === 'lid');
  if (onLid.length && !spec.with_lid) throw new GeometryError('This tray has no lid to cut an opening in.');
  build('tray', 'Tray', floor, height, spec.with_lid ? null : edge, all.filter((c) => c.on !== 'lid'), {
    base: 'floor',
    front: 'wall-0',
    // Seen from outside, the floor is mirrored: the wall drawn on the right stands on the box's left.
    ...(rectangular ? { left: 'wall-1', back: 'wall-2', right: 'wall-3' } : {}),
  });
  let grow = t / 2;
  let tall = inside.height + t;
  if (spec.with_lid) {
    const lidHeight = Math.min(spec.lid_height_mm ?? Math.max(20, Math.round(inside.height * 0.3)), inside.height);
    if (!spec.lid_height_mm) d.assume(`The lid is ${lidHeight} mm deep.`);
    build('lid', 'Lid', offsetPath(floor, t + 0.5), lidHeight + t / 2, edge, onLid, { lid: 'floor' });
    grow = t + 0.5 + t / 2;
    tall += t;
  }
  const b = boundsOf(offsetPath(floor, grow));
  return { length: b.maxX - b.minX, width: b.maxY - b.minY, height: tall };
}

/** Roll-end mailer with a tuck front, after FEFCO 0427, without ears on the lid. */
export function mailer(d: Drawing, spec: DielineSpec, inside: Size): Size {
  const t = d.t;
  // Three layers at each end: the outer wall, the corner tabs, and the wall rolled over them.
  const L = inside.length + 5 * t;
  const W = inside.width + 2 * t;
  const H = inside.height + t;
  const inner = H - t / 2 - 0.5;
  if (H < 20) throw new GeometryError('A mailer has to be at least 20 mm high inside for its walls to roll over.');
  const lockWidth = Math.min(30, W / 5);
  const lockAt = [W * 0.25, W * 0.75];
  const slotHalf = (t + 1) / 2;
  const side = (id: string, label: string): Panel => {
    // The locks stand out from the free edge of the inner wall, which is 1 mm short at each end.
    const outline: Vertex[] = [{ x: 0, y: 0 }, { x: W - 2, y: 0 }, { x: W - 2, y: inner }];
    for (const centre of [...lockAt].reverse()) {
      const to = centre - lockWidth / 2 - 1;
      const from = to + lockWidth;
      outline.push({ x: from, y: inner }, { x: from - 1, y: inner + t + 0.5 }, { x: to + 1, y: inner + t + 0.5 }, { x: to, y: inner });
    }
    outline.push({ x: 0, y: inner });
    return {
      id: `${id}-outer`,
      label,
      outline: rect(W, H),
      children: [
        {
          edge: 2,
          fold: 90,
          panel: {
            id: `${id}-roll`,
            outline: rect(W - 2, 2 * t),
            children: [{ edge: 2, fold: 90, panel: { id: `${id}-inner`, outline } }],
          },
        },
      ],
    };
  };
  const cornerDepth = Math.min(W / 2 - 4, 60);
  const cornerTab = (id: string, h: number): Panel => ({ id, outline: tapered(h - 2 * t, cornerDepth, 4) });
  const wall = (id: string, label: string, h: number, extra: Joint[] = []): Panel => ({
    id,
    label,
    outline: rect(L - 2 * t, h),
    children: [
      { edge: 1, fold: 90, panel: cornerTab(`${id}-tab-a`, h) },
      { edge: 3, fold: 90, panel: cornerTab(`${id}-tab-b`, h) },
      ...extra,
    ],
  });
  const flap: Joint = {
    edge: 2,
    fold: 90,
    panel: { id: 'lid-flap', label: 'Tuck', outline: roundedFlap(L - 6 * t - 2, H - 2 * t, 8) },
  };
  const lid: Joint = {
    edge: 2,
    fold: 90,
    panel: { id: 'lid', label: 'Lid', outline: rect(L - 2 * t, W - t - 0.5), children: [flap] },
  };
  const slot = (x: number, y: number): Path =>
    closedPath([
      { x: x - slotHalf, y: y - lockWidth / 2 - 1 },
      { x: x + slotHalf, y: y - lockWidth / 2 - 1 },
      { x: x + slotHalf, y: y + lockWidth / 2 + 1 },
      { x: x - slotHalf, y: y + lockWidth / 2 + 1 },
    ]);
  const slots = [2 * t, L - 2 * t].flatMap((x) => lockAt.map((y) => slot(x, y)));
  const net = flattenNet({
    id: 'base',
    label: 'Base',
    outline: rect(L, W),
    holes: slots,
    children: [
      { edge: 0, fold: 90, panel: wall('front', 'Front', H) },
      { edge: 1, fold: 90, panel: side('left', 'Left') },
      { edge: 2, fold: 90, panel: wall('back', 'Back', H + t / 2, [lid]) },
      { edge: 3, fold: 90, panel: side('right', 'Right') },
    ],
  });
  const holes = cutOnWalls(d, net, spec.cutouts ?? [], { lid: 'lid', front: 'front', back: 'back', base: 'base' });
  cartonPart(d, net, 'mailer', 'Mailer', holes, ['Drawn from the outside.', 'The lid has no ears: add them if the lid has to stay shut without tape.']);

  // Each lock has to come down through its own slot.
  let miss = 0;
  for (const id of ['left', 'right']) {
    const panel = net.panels.get(`${id}-inner`);
    if (!panel) continue;
    const outline = panel.panel.outline;
    for (let i = 3; i + 3 < outline.length; i += 4) {
      const tip = outline.slice(i + 1, i + 3).map((p) => folded(panel, p));
      const best = Math.min(
        ...slots.map((s) => {
          const b = boundsOf(s);
          return Math.max(...tip.map((q) => Math.max(b.minX - q.x, q.x - b.maxX, b.minY - q.y, q.y - b.maxY, Math.abs(q.z) - t)));
        }),
      );
      miss = Math.max(miss, best);
    }
  }
  d.check('mailer.locks', miss <= 0, 'All four locks drop into their slots in the base.', `A lock misses its slot by ${round(miss, 1)} mm.`);
  const s = foldedSize(net, ['lid', 'lid-flap', 'back']);
  d.check(
    'mailer.folded-size',
    Math.abs(s.x - L) < TOUCH && Math.abs(s.y - W) < TOUCH,
    `Folded up on screen the base measures ${round(s.x, 1)} x ${round(s.y, 1)} mm between creases, as it should.`,
    'The walls do not stand on the base when folded.',
  );
  return { length: inside.length + 6 * t, width: inside.width + 3 * t, height: H + 1.5 * t };
}

export function shippingCarton(d: Drawing, spec: DielineSpec, inside: Size): Size {
  const t = d.t;
  const L = inside.length + t;
  const W = inside.width + t;
  const H = inside.height + 2 * t;
  const slot = t + 3;
  const depth = W / 2;
  if (W > L + 1e-6) d.assume('The outer flaps are on the longer sides of a carton. This one is wider than it is long, so check which way round it is.');
  const flap = (end: string, which: string, side: 'long' | 'short'): Joint => ({
    edge: 0,
    fold: 90,
    panel: { id: `flap-${end}-${which}`, outline: rect((side === 'long' ? L : W - 0.5) - slot, depth - 0.5) },
  });
  const net = flattenNet(
    tube(L, W, H, 35, {
      top: (side, which) => [flap('top', which, side)],
      bottom: (side, which) => [flap('bottom', which, side)],
    }),
  );
  const holes = cutUpright(d, net, spec.cutouts ?? [], UPRIGHT);
  cartonPart(d, net, 'carton', 'Shipping carton', holes, ['Regular slotted carton, FEFCO 0201. Drawn from the outside.']);
  checkSize(d, net, { length: L, width: W, height: H }, 'carton', ['glue']);
  checkGlue(d, net, 'glue', 'left', 'carton');
  const a = net.panels.get('flap-top-front');
  const b = net.panels.get('flap-top-back');
  if (a && b) {
    const gap = Math.abs(folded(a, { x: 0, y: depth - 0.5 }).z - folded(b, { x: 0, y: depth - 0.5 }).z);
    d.check('carton.flaps', gap <= 3, `The long flaps meet in the middle with a ${round(gap, 1)} mm gap.`, `The long flaps miss each other by ${round(gap, 1)} mm.`);
  }
  return { length: L + t, width: W + t, height: H + 2 * t };
}

export function foldedCard(d: Drawing, spec: DielineSpec, w: number, h: number): Size {
  const fold = spec.fold ?? 'side';
  if (!spec.fold) d.assume('The card folds on its left side.');
  const front: Panel = { id: 'front', label: 'Front', outline: rect(w, h), children: [] };
  if (fold === 'side') front.children = [{ edge: 3, fold: 180, panel: { id: 'back', label: 'Back', outline: rect(h, w) } }];
  if (fold === 'top') front.children = [{ edge: 2, fold: 180, panel: { id: 'back', label: 'Back', outline: rect(w, h) } }];
  const net = flattenNet(front);
  const holes = cutUpright(d, net, spec.cutouts ?? [], { front: 'front', back: 'back' });
  cartonPart(d, net, 'card', fold === 'none' ? 'Flat card' : 'Folded card', holes);
  if (fold !== 'none') {
    const { lift, overhang } = liesOn(net, 'back', 'front');
    d.check('card.fold', lift < 0.01 && overhang < 0.01, 'The back lies exactly on the front when folded.', 'The back and front do not line up when folded.');
  }
  return { length: w, width: h, height: d.t * (fold === 'none' ? 1 : 2) };
}

export function paperBag(d: Drawing, spec: DielineSpec, W: number, G: number, H: number): Size {
  const glue = 20;
  const hem = 40;
  const bottom = Math.max(G * 0.75, G / 2 + 15);
  const xs = [0, glue, glue + W, glue + W + G, glue + 2 * W + G, glue + 2 * W + 2 * G - 1];
  const total = xs[5];
  const tall = bottom + H + hem;
  const folds: { line: 'crease'; path: Path }[] = [];
  const crease = (x1: number, y1: number, x2: number, y2: number) =>
    folds.push({ line: 'crease', path: line({ x: x1, y: y1 }, { x: x2, y: y2 }) });
  for (const x of xs.slice(1, 5)) crease(x, 0, x, tall);
  crease(0, bottom, total, bottom);
  crease(0, bottom + G / 2, total, bottom + G / 2);
  crease(0, bottom + H, total, bottom + H);
  for (const [a, b] of [[xs[2], xs[3]], [xs[4], xs[4] + G]]) {
    const mid = (a + b) / 2;
    crease(mid, bottom, mid, tall);
    crease(a, bottom, mid, bottom + G / 2);
    crease(mid, bottom + G / 2, Math.min(b, total), bottom + Math.max(0, b - total));
  }
  const holes: Path[] = [];
  const spread = Math.min(W / 4, 50);
  for (const centre of [xs[1] + W / 2, xs[3] + W / 2]) {
    for (const s of [-1, 1]) holes.push(translate(circle(5), centre + s * spread, bottom + H - 20));
  }
  d.assume('The bag has a 40 mm turned top, a 20 mm side seam and 5 mm holes for a rope or ribbon handle.');
  for (const [i, cutout] of (spec.cutouts ?? []).entries()) {
    const x = cutout.on === 'front' ? xs[1] : cutout.on === 'back' ? xs[3] : null;
    if (x === null) throw new GeometryError('A bag can only have openings on its front or back.');
    const panel = translate(closedPath(rect(W, H)), x, bottom);
    const hole = openingPath(cutout, { x: x + W / 2, y: bottom + H / 2 });
    checkRoom(d, hole, panel, `cutout${i + 1}`, cutout);
    holes.push(hole);
  }
  d.part({
    id: 'bag',
    name: 'Bag',
    group: 'carton',
    material: d.boardLabel,
    thicknessMm: d.t,
    outline: closedPath([{ x: 0, y: 0 }, { x: total, y: 0 }, { x: total, y: tall }, { x: 0, y: tall }]),
    holes,
    folds,
    glue: [closedPath([{ x: 0, y: 0 }, { x: glue, y: 0 }, { x: glue, y: tall }, { x: 0, y: tall }])],
    labels: [
      { text: 'Front', at: { x: xs[1] + W / 2, y: bottom + H / 2 } },
      { text: 'Back', at: { x: xs[3] + W / 2, y: bottom + H / 2 } },
    ],
    notes: ['Square bottom. Drawn from the printed side.'],
    bleedMm: BOARD_INFO[d.board].bleedMm,
  });
  d.check('bag.round', Math.abs(total - glue - 2 * (W + G)) <= 1.001, 'The front, back and two gussets add up to the bag’s full round.', 'The panels do not add up to the bag’s round.');
  return { length: W, width: G, height: H };
}

/* ------------------------------------------------------------------ *
 * Shapes composed for one customer
 * ------------------------------------------------------------------ */

function customOutline(p: DielinePanelSpec): Vertex[] {
  const { width_mm: w, height_mm: h } = p;
  switch (p.shape) {
    case 'rectangle':
      return rect(w, h);
    case 'tapered': {
      const taper = p.taper_mm ?? Math.min(w, h) * 0.2;
      if (2 * taper >= w - 0.5) throw new GeometryError(`Panel "${p.id}" tapers to nothing. Use a triangle or a smaller taper.`);
      return tapered(w, h, taper);
    }
    case 'triangle':
      return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w / 2, y: h }];
    case 'rounded':
      return roundedFlap(w, h, Math.min(w, h) / 3);
    case 'half_round':
      if (h > w / 2 + 1e-6) throw new GeometryError(`Panel "${p.id}" is a rounded end ${w} mm wide, so it can be at most ${w / 2} mm tall.`);
      return [{ x: 0, y: 0 }, { x: w, y: 0, bulge: (2 * h) / w }];
    case 'hexagon':
    case 'octagon': {
      // Drawn from its bottom edge, whose length is the panel's width.
      const n = p.shape === 'hexagon' ? 6 : 8;
      const out: Vertex[] = [];
      let at = { x: 0, y: 0 };
      for (let i = 0; i < n; i++) {
        out.push(at);
        const angle = (2 * Math.PI * i) / n;
        at = { x: at.x + w * Math.cos(angle), y: at.y + w * Math.sin(angle) };
      }
      return out;
    }
  }
}

export function customFold(d: Drawing, spec: DielineSpec, wanted: Partial<Size>): Size {
  const panels = spec.panels ?? [];
  if (!panels.length) throw new GeometryError('A custom shape needs its panels described.');
  const roots = panels.filter((p) => !p.joined_to);
  if (roots.length !== 1) throw new GeometryError(`Exactly one panel can stand alone; ${roots.length} do.`);
  const byId = new Map(panels.map((p) => [p.id, p]));
  if (byId.size !== panels.length) throw new GeometryError('Two panels share a name.');
  for (const p of panels) {
    if (p.joined_to && !byId.has(p.joined_to)) throw new GeometryError(`Panel "${p.id}" is joined to "${p.joined_to}", which does not exist.`);
  }
  const outlines = new Map(panels.map((p) => [p.id, customOutline(p)]));
  let placed = 0;
  const build = (p: DielinePanelSpec, trail: string[]): Panel => {
    if (trail.includes(p.id)) throw new GeometryError(`Panel "${p.id}" is joined to itself.`);
    placed++;
    const outline = outlines.get(p.id) as Vertex[];
    return {
      id: p.id,
      label: p.glued_to ? undefined : (p.label ?? p.id),
      glue: Boolean(p.glued_to),
      outline,
      children: panels
        .filter((c) => c.joined_to === p.id)
        .map((c) => {
          const edge = c.joined_edge ?? 0;
          if (edge >= outline.length || (trail.length > 0 && edge === 0)) {
            throw new GeometryError(`Panel "${c.id}" is joined to edge ${edge} of "${p.id}", which is not free.`);
          }
          const length = dist(outline[edge], outline[(edge + 1) % outline.length]);
          return {
            edge,
            at: (length - c.width_mm) / 2 + (c.shift_mm ?? 0),
            fold: c.fold_degrees ?? 90,
            panel: build(c, [...trail, p.id]),
          };
        }),
    };
  };
  const root = build(roots[0], []);
  if (placed !== panels.length) throw new GeometryError('Some panels are joined in a ring instead of to the first one.');
  const net = flattenNet(root);
  const named = Object.fromEntries(panels.map((p) => [p.id, p.id]));
  const holes = cutOnWalls(d, net, spec.cutouts ?? [], named);
  cartonPart(d, net, 'custom', spec.title, holes, ['Composed for this job. Panel sizes are crease to crease.']);

  const tolerance = Math.max(1, 2 * d.t);
  let proven = 0;
  for (const [i, m] of (spec.panels_meet ?? []).entries()) {
    const gap = edgeGap(net, [m.panel_a, m.edge_a], [m.panel_b, m.edge_b]);
    d.check(
      `custom.meet${i + 1}`,
      gap <= tolerance,
      `"${m.panel_a}" and "${m.panel_b}" meet when it is folded.`,
      `"${m.panel_a}" (edge ${m.edge_a}) and "${m.panel_b}" (edge ${m.edge_b}) should meet when it is folded, but stay ${round(gap, 1)} mm apart.`,
    );
    proven++;
  }
  for (const p of panels.filter((x) => x.glued_to)) {
    const { lift, overhang } = liesOn(net, p.id, p.glued_to as string);
    d.check(
      `custom.glue.${p.id}`,
      lift <= tolerance && overhang <= tolerance,
      `Glue flap "${p.id}" lies flat on "${p.glued_to}".`,
      `Glue flap "${p.id}" does not lie on "${p.glued_to}" when it is folded: it is off by ${round(Math.max(lift, overhang), 1)} mm.`,
    );
    proven++;
  }
  if (panels.length > 1 && !proven) {
    d.check('custom.proof', false, '', 'Nothing says which panels meet or are glued when it is folded, so it cannot be checked.');
  }
  const s = foldedSize(net, panels.filter((p) => p.glued_to).map((p) => p.id));
  const got = [s.x, s.y, s.z].sort((a, b) => b - a);
  const asked = [wanted.length, wanted.width, wanted.height];
  if (asked.every((v): v is number => typeof v === 'number')) {
    const want = [...asked].sort((a, b) => b - a);
    const off = Math.max(...want.map((v, i) => Math.abs(v - got[i])));
    d.check(
      'custom.folded-size',
      off <= Math.max(2, 3 * d.t),
      `Folded up on screen it measures ${got.map((v) => round(v, 1)).join(' x ')} mm, as asked.`,
      `Folded up on screen it measures ${got.map((v) => round(v, 1)).join(' x ')} mm, but ${want.map((v) => round(v, 1)).join(' x ')} mm was asked for.`,
    );
  } else {
    d.warn('custom.folded-size', `Folded up on screen it measures ${got.map((v) => round(v, 1)).join(' x ')} mm. Nothing in the request says what it should be.`);
  }
  return { length: got[0], width: got[1], height: got[2] };
}
