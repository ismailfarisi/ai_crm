import {
  GeometryError,
  boundsOf,
  clearanceInside,
  closedPath,
  edgesOf,
  line,
  offsetPath,
  round,
  transformPath,
  translate,
  type Path,
  type Vertex,
} from './geometry';
import { checkRoom, type Size } from './folding';
import { edgeGap, flattenNet, foldedSize, rect, tapered, type FlatNet, type Joint, type Panel } from './net';
import {
  Drawing,
  develop,
  magnetAt,
  middle,
  openingPath,
  plateCovering,
  stripPath,
  turnedWindow,
  wallStrip,
} from './pieces';
import { circle, type EdgeProfile } from './shapes';
import type { CutoutPlace, DielineCutout, DielineSpec } from './spec';

/**
 * Rigid boxes: greyboard, folded on V-grooves or bent round a shape, then
 * covered. Board is measured on its outside faces, because a V-groove folds on
 * the outer skin; every covering then adds its own thickness, which is what
 * makes a lid that fits in paper jam in PU leather.
 */

/** Air left on each side between two covered parts that slide over each other. */
const SLIDE = 0.75;
const LAP = 15;

const isRect = (p: Path) => p.points.length === 4 && p.points.every((q) => !q.bulge) && (() => {
  const b = boundsOf(p);
  return p.points.every((q) => (near(q.x, b.minX) || near(q.x, b.maxX)) && (near(q.y, b.minY) || near(q.y, b.maxY)));
})();
/** Round the back of a strip that closes on itself. */
const wrapped = (x: number, length: number) => ((x % length) + length) % length;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const sizeOf = (p: Path) => {
  const b = boundsOf(p);
  return { w: b.maxX - b.minX, h: b.maxY - b.minY };
};

/** Where a wall's opening goes on the strip of board that goes round a shape. */
const WALLS: CutoutPlace[] = ['front', 'back', 'left', 'right'];

export interface TrayInput {
  id: string;
  name: string;
  /** Outside of the bare board, seen from above. */
  outside: Path;
  /** Outside height of the bare board. */
  height: number;
  edge?: EdgeProfile | null;
  /** Openings on the plate (for a lid, its top). */
  plateCutouts?: DielineCutout[];
  wallCutouts?: DielineCutout[];
  magnets?: { x: number; y: number }[];
  notes?: string[];
}

/** An open box of board with its covering: a base, a lid or a drawer, on any floor shape. */
export function tray(d: Drawing, input: TrayInput): void {
  if (isRect(input.outside)) rectTray(d, input);
  else shapedTray(d, input);
}

function rectTray(d: Drawing, input: TrayInput): void {
  const { w: L, h: W } = sizeOf(input.outside);
  const H = input.height;
  const t = d.t;
  const top = (width: number): Vertex[] => [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: H },
    { x: 0, y: H },
  ];
  const wall = (id: string, width: number): Joint['panel'] => ({ id, outline: top(width) });
  const net = flattenNet({
    id: 'plate',
    outline: rect(L, W),
    children: [
      { edge: 0, fold: 90, line: 'v_groove', panel: wall('front', L) },
      { edge: 1, fold: 90, line: 'v_groove', panel: wall('left', W - 2 * t) },
      { edge: 2, fold: 90, line: 'v_groove', panel: wall('back', L) },
      { edge: 3, fold: 90, line: 'v_groove', panel: wall('right', W - 2 * t) },
    ],
  });
  const holes: { path: Path; panel: string }[] = [];
  const cut = (c: DielineCutout, panel: string, i: number) => {
    const outline = closedPath(net.panels.get(panel)?.panel.outline ?? []);
    const path = openingPath(c, middle(outline));
    checkRoom(d, path, outline, `${input.id}.cutout${i + 1}`, c);
    holes.push({ path, panel });
  };
  (input.plateCutouts ?? []).forEach((c, i) => cut(c, 'plate', i));
  (input.wallCutouts ?? []).forEach((c, i) => cut(c, c.on, i + (input.plateCutouts?.length ?? 0)));
  const place = (n: FlatNet, h: { path: Path; panel: string }, dx = 0, dy = 0) => {
    const p = n.panels.get(h.panel);
    if (!p) throw new GeometryError(`There is no ${h.panel} wall.`);
    return transformPath(translate(h.path, dx, dy), p.flat);
  };
  const front = net.panels.get('front');
  d.netPart(net, {
    id: `${input.id}-board`,
    name: `${input.name} board`,
    group: 'board',
    material: d.boardLabel,
    thicknessMm: t,
    holes: holes.map((h) => place(net, h)),
    magnets: front ? (input.magnets ?? []).map((m) => transformPath(magnetAt(m), front.flat)) : [],
    labels: [{ text: `${input.name} board`, at: { x: L / 2, y: W / 2 } }],
    notes: ['V-groove on the inside, down to the outer skin. The two shorter walls stand between the longer ones.', ...(input.notes ?? [])],
  });
  const s = foldedSize(net);
  const gap = Math.max(
    ...([['front', 'left', 3, 1], ['left', 'back', 3, 1], ['back', 'right', 3, 1], ['right', 'front', 3, 1]] as const).map(([a, b, ea, eb]) =>
      Math.abs(edgeGap(net, [a, ea], [b, eb]) - t),
    ),
  );
  d.check(
    `${input.id}.folded-size`,
    Math.abs(s.x - L) < 0.01 && Math.abs(s.y - W) < 0.01 && Math.abs(s.z - H) < 0.01 && gap < 0.01,
    `${input.name} folds up to ${round(L, 1)} x ${round(W, 1)} x ${round(H, 1)} mm outside, with every wall corner closed.`,
    `${input.name} does not close at its corners when folded.`,
  );
  if (!d.covered) return;

  // The covering is one piece: floor, walls, a turn-in over the rim, and laps round the corners.
  const c = d.c;
  const cl = L + c;
  const cw = W + c;
  const turn = Math.min(d.turnIn, H - 1);
  const lap = Math.min(LAP, W * 0.4);
  const rim = (width: number): Joint => ({
    edge: 2,
    fold: 180,
    line: 'fold_guide',
    panel: { id: '', outline: tapered(width, turn, t + 1) },
  });
  const side = (id: string, width: number, laps: boolean): Panel => ({
    id,
    outline: rect(width, H),
    children: [
      { ...rim(width), panel: { ...rim(width).panel, id: `${id}-turn` } },
      ...(laps
        ? ([1, 3] as const).map((edge) => ({
            edge,
            fold: 90,
            line: 'fold_guide' as const,
            panel: { id: `${id}-lap-${edge}`, outline: tapered(H - 1.5, lap, 3) },
          }))
        : []),
    ],
  });
  const wrap = flattenNet({
    id: 'plate',
    outline: rect(cl, cw),
    children: [
      { edge: 0, fold: 90, line: 'fold_guide', panel: side('front', cl, true) },
      { edge: 1, fold: 90, line: 'fold_guide', panel: side('left', cw - 1, false) },
      { edge: 2, fold: 90, line: 'fold_guide', panel: side('back', cl, true) },
      { edge: 3, fold: 90, line: 'fold_guide', panel: side('right', cw - 1, false) },
    ],
  });
  const windows = holes.map((h) => {
    const from = middle(closedPath(net.panels.get(h.panel)?.panel.outline ?? []));
    const to = middle(closedPath(wrap.panels.get(h.panel)?.panel.outline ?? []));
    const at = turnedWindow(translate(h.path, to.x - from.x, to.y - from.y));
    const flat = wrap.panels.get(h.panel)?.flat ?? [1, 0, 0, 1, 0, 0];
    return { holes: at.holes.map((x) => transformPath(x, flat)), slits: at.slits.map((x) => transformPath(x, flat)) };
  });
  d.netPart(wrap, {
    id: `${input.id}-covering`,
    name: `${input.name} covering`,
    group: 'covering',
    material: d.coveringLabel,
    thicknessMm: c,
    holes: windows.flatMap((w) => w.holes),
    slits: windows.flatMap((w) => w.slits),
    labels: [{ text: `${input.name} covering`, at: { x: cl / 2, y: cw / 2 } }],
    notes: [`Seen from the outside. Turns in ${round(turn, 1)} mm over the rim; laps ${round(lap, 1)} mm round each corner, under the shorter walls.`],
    bleedMm: d.coveringBleed,
  });
}

function shapedTray(d: Drawing, input: TrayInput): void {
  const t = d.t;
  const O = input.outside;
  const H = input.height;
  const plate = offsetPath(O, -(t + 0.25));
  const plateHoles = (input.plateCutouts ?? []).map((c, i) => {
    const path = openingPath(c, middle(O));
    const room = clearanceInside(path, plate);
    d.check(
      `${input.id}.cutout${i + 1}.room`,
      room >= 5,
      `The opening on the ${c.on} leaves ${round(room, 1)} mm of board round it.`,
      `The opening on the ${c.on} leaves ${room < 0 ? 'no board' : `only ${round(room, 1)} mm of board`} at its narrowest. At least 5 mm is needed.`,
    );
    return path;
  });
  d.part({
    id: `${input.id}-plate`,
    name: `${input.name} plate`,
    group: 'board',
    material: d.boardLabel,
    thicknessMm: t,
    outline: plate,
    holes: plateHoles,
    labels: [{ text: `${input.name} plate`, at: middle(O) }],
    notes: ['Sits inside the wall, flush with its edge. Seen from the outside.', ...(input.notes ?? [])],
  });
  const wallPaths: Path[] = [];
  const cutouts = input.wallCutouts ?? [];
  const strip = (dev: { length: number; sides: Record<string, number> }) =>
    cutouts.map((c) => {
      const x = dev.sides[c.on];
      return openingPath(c, { x, y: H / 2 });
    });
  // The strip is measured first so its openings can be placed, then drawn with them.
  wallPaths.push(...strip(develop(O, t)));
  const dev = wallStrip(d, {
    id: `${input.id}-wall`,
    name: `${input.name} wall`,
    outside: O,
    height: H,
    edge: input.edge,
    holes: wallPaths,
    magnets: input.magnets?.length
      ? (sides) => (input.magnets ?? []).map((m) => magnetAt({ x: wrapped(sides.front + m.x - sizeOf(O).w / 2, develop(O, t).length), y: m.y }))
      : undefined,
    notes: ['Seen from the outside.'],
  });
  wallPaths.forEach((p, i) => checkRoom(d, p, stripPath(dev.length, H), `${input.id}.wallcutout${i + 1}`, cutouts[i]));
  if (!d.covered) return;

  const c = d.c;
  const fold = Math.min(12, H / 2);
  plateCovering(d, {
    id: `${input.id}-top-covering`,
    name: `${input.name} face covering`,
    plate: offsetPath(O, c / 2),
    turnMm: fold,
    windows: plateHoles,
    notes: ['Goes on first; the wall covering then hides its turned edge.'],
  });
  const around = roundOutside(O, c);
  const turn = Math.min(d.turnIn, H - 1);
  const windows = cutouts.map((cut) => turnedWindow(openingPath(cut, { x: around.sides[cut.on], y: H / 2 })));
  const nicks: Path[] = around.nicks.map((x) => line({ x, y: H + t + 0.5 }, { x, y: H + turn }));
  d.part({
    id: `${input.id}-wall-covering`,
    name: `${input.name} wall covering`,
    group: 'covering',
    material: d.coveringLabel,
    thicknessMm: c,
    outline: closedPath([
      { x: 0, y: 0.5 },
      { x: around.length + LAP, y: 0.5 },
      { x: around.length + LAP, y: H + turn },
      { x: 0, y: H + turn },
    ]),
    holes: windows.flatMap((w) => w.holes),
    slits: [...nicks, ...windows.flatMap((w) => w.slits)],
    folds: [
      { line: 'fold_guide', path: line({ x: 0, y: H }, { x: around.length + LAP, y: H }) },
      { line: 'fold_guide', path: line({ x: around.length, y: 0.5 }, { x: around.length, y: H }) },
    ],
    glue: [closedPath([{ x: around.length, y: 0.5 }, { x: around.length + LAP, y: 0.5 }, { x: around.length + LAP, y: H }, { x: around.length, y: H }])],
    labels: [{ text: `${input.name} wall covering`, at: { x: around.length / 2, y: H / 2 } }],
    notes: [`Goes round once and laps ${LAP} mm. Turns in ${round(turn, 1)} mm over the rim, nicked where the wall curves. Flush at the closed end.`],
    bleedMm: d.coveringBleed,
  });
}

/** The same unrolling for a covering that sits on the outside of the wall, and where to nick it. */
function roundOutside(outside: Path, c: number): { length: number; sides: Record<string, number>; nicks: number[] } {
  const dev = develop(offsetPath(outside, c / 2), 0);
  if (dev.tightestRadius === null) return { length: dev.length, sides: dev.sides, nicks: dev.corners };
  const count = Math.round(dev.length / 12);
  return {
    length: dev.length,
    sides: dev.sides,
    nicks: Array.from({ length: count - 1 }, (_, i) => ((i + 1) * dev.length) / count),
  };
}

/**
 * What lines the inside of one half of a box: its floor, a millimetre short
 * all round so it drops in, and its walls when the lining goes all the way.
 */
function lineInside(d: Drawing, inside: Path, height: number, half: 'base' | 'lid' = 'base'): void {
  const { material, walls } = d.lining;
  if ((!d.covered && !material) || (half === 'lid' && !walls)) return;
  if (walls) {
    const around = develop(inside, 0).length;
    const lap = 10;
    const name = half === 'lid' ? 'Lid wall lining' : 'Wall lining';
    d.part({
      id: `${half}-wall-liner`,
      name,
      group: 'covering',
      ...d.liner,
      outline: closedPath(rect(around + lap, height - 1)),
      folds: [{ line: 'fold_guide', path: line({ x: around, y: 0 }, { x: around, y: height - 1 }) }],
      labels: [{ text: name, at: { x: around / 2, y: (height - 1) / 2 } }],
      notes: [`Goes round the inside once and laps ${lap} mm. Stops 1 mm below the rim.`],
    });
  }
  const name = half === 'lid' ? 'Inside lid lining' : 'Inside floor paper';
  d.part({
    id: half === 'lid' ? 'lid-liner' : 'floor-liner',
    name: material && half === 'base' ? 'Inside floor lining' : name,
    group: 'covering',
    ...d.liner,
    outline: offsetPath(inside, -1),
    labels: [{ text: name, at: middle(inside) }],
    notes: ['Covers the turned edges of the covering inside the box.'],
    bleedMm: undefined,
  });
}

/** What one covered wall adds to each side: its covering, and the turn-in inside it. */
const skins = (d: Drawing) => ({ outer: d.c, inner: d.c });

/** The space a lid has to leave round the base below it: base covering, lid turn-in, and air. */
export const lidGap = (d: Drawing): number => skins(d).outer + skins(d).inner + SLIDE;

function edgeTrim(d: Drawing, outside: Path, edge: EdgeProfile, on: string): void {
  const band = 15;
  const inner = offsetPath(outside, d.c);
  const o = offsetPath(inner, d.t);
  wallStrip(d, {
    id: 'edge-trim',
    name: 'Decorated edge',
    outside: o,
    height: band + edge.depth_mm,
    edge,
    notes: [
      `Glued round the ${on}, standing ${round(edge.depth_mm, 1)} mm above it. Print and cut the covering with the board: a cut pattern cannot be turned in.`,
    ],
  });
}

export interface RigidResult {
  inside: Size;
  outside: Size;
  /** The space an insert drops into, at floor level. */
  cavity: Path;
  cavityHeight: number;
}

const split = (cutouts: DielineCutout[] | null | undefined) => ({
  lid: (cutouts ?? []).filter((c) => c.on === 'lid'),
  base: (cutouts ?? []).filter((c) => c.on === 'base'),
  walls: (cutouts ?? []).filter((c) => WALLS.includes(c.on)),
});

const bigger = (p: Path, by: number, height: number): Size => {
  const s = sizeOf(offsetPath(p, by));
  return { length: s.w, width: s.h, height };
};

/** The base's own outside, from an inside size or from the size of the closed box. */
function baseOutline(d: Drawing, footprint: (l: number, w: number) => Path, size: Size, sizesAre: 'inside' | 'outside', wrappedLid: boolean): Path {
  if (sizesAre === 'inside') return offsetPath(footprint(size.length, size.width), d.t);
  const shrink = d.c + (wrappedLid ? d.t + lidGap(d) : 0);
  return offsetPath(footprint(size.length, size.width), -shrink);
}

export function lidAndBase(d: Drawing, spec: DielineSpec, footprint: (l: number, w: number) => Path, size: Size, sizesAre: 'inside' | 'outside', edge: EdgeProfile | null): RigidResult {
  const t = d.t;
  const O = baseOutline(d, footprint, size, sizesAre, true);
  const baseHeight = sizesAre === 'inside' ? size.height + t : size.height - t - 2 * d.c;
  if (baseHeight < 10) throw new GeometryError('The base would be less than 10 mm high.');
  const asked = spec.lid_height_mm ?? Math.max(25, Math.round(size.height * 0.3));
  // A lid never reaches past the base it covers.
  const lidInside = Math.min(asked, baseHeight - 2);
  if (!spec.lid_height_mm) d.assume(`The lid comes ${round(lidInside, 1)} mm down over the base.`);
  const cut = split(spec.cutouts);
  const gap = lidGap(d);
  const lidOutside = offsetPath(O, t + gap);
  tray(d, { id: 'base', name: 'Base', outside: O, height: baseHeight, plateCutouts: cut.base, wallCutouts: cut.walls });
  tray(d, { id: 'lid', name: 'Lid', outside: lidOutside, height: lidInside + t, plateCutouts: cut.lid });
  const inside = offsetPath(O, -t);
  lineInside(d, inside, baseHeight - t);
  lineInside(d, offsetPath(lidOutside, -t), lidInside, 'lid');
  const air = clearanceInside(offsetPath(O, d.c), offsetPath(lidOutside, -(t + d.c)));
  d.check(
    'fit.lid',
    air >= 0.5 && air <= 1.5,
    `The lid clears the covered base by ${round(air, 2)} mm on every side.`,
    `The lid clears the covered base by ${round(air, 2)} mm, outside the 0.5 to 1.5 mm that slides well.`,
  );
  if (edge && edge.kind !== 'plain') edgeTrim(d, lidOutside, edge, 'lid');
  return {
    inside: { ...bigger(inside, 0, baseHeight - t) },
    outside: bigger(lidOutside, d.c, baseHeight + t + 2 * d.c + (edge && edge.kind !== 'plain' ? edge.depth_mm : 0)),
    cavity: inside,
    cavityHeight: baseHeight - t,
  };
}

export function shoulderBox(d: Drawing, spec: DielineSpec, footprint: (l: number, w: number) => Path, size: Size, sizesAre: 'inside' | 'outside', edge: EdgeProfile | null): RigidResult {
  const t = d.t;
  const O = baseOutline(d, footprint, size, sizesAre, false);
  const insideHeight = sizesAre === 'inside' ? size.height : size.height - 2 * t - 2 * d.c;
  const reveal = spec.reveal_mm ?? 5;
  if (spec.reveal_mm == null) d.assume('5 mm of the inner collar shows between the lid and the base.');
  const lidInside = spec.lid_height_mm ?? Math.max(20, Math.round(insideHeight * 0.35));
  if (!spec.lid_height_mm) d.assume(`The lid is ${round(lidInside, 1)} mm deep inside.`);
  const baseInside = insideHeight - lidInside - reveal;
  if (baseInside < 10) throw new GeometryError('With this lid there is no height left for the base. Make the lid lower.');
  const cut = split(spec.cutouts);
  tray(d, { id: 'base', name: 'Base', outside: O, height: baseInside + t, plateCutouts: cut.base, wallCutouts: cut.walls });
  tray(d, { id: 'lid', name: 'Lid', outside: O, height: lidInside + t, plateCutouts: cut.lid });
  const inside = offsetPath(O, -t);
  lineInside(d, inside, baseInside);
  lineInside(d, inside, lidInside, 'lid');
  // The collar stands inside both halves: base turn-in, its own covering, the lid's turn-in, and air.
  const collar = offsetPath(inside, -(2 * d.c + SLIDE));
  const collarBoard = Math.min(t, 1.5);
  // To leave a gap the collar has to reach the lid's ceiling and carry it. With no gap the lid rests on the base's rim.
  const engage = reveal > 0 ? lidInside - d.c : Math.min(15, lidInside - 3);
  const collarHeight = baseInside + reveal + engage;
  wallStrip(d, {
    id: 'collar',
    name: 'Collar board',
    outside: collar,
    height: collarHeight,
    thickness: collarBoard,
    material: `Greyboard ${collarBoard} mm`,
    notes: [`Glued inside the base. Stands ${round(reveal + engage, 1)} mm above it, ${round(engage, 1)} mm of it inside the lid. ${reveal > 0 ? `The lid rests on top of it, leaving the ${round(reveal, 1)} mm gap.` : 'The lid rests on the rim of the base.'}`],
  });
  if (d.covered) {
    const round1 = roundOutside(collar, d.c);
    const band = reveal + engage + 15;
    d.part({
      id: 'collar-covering',
      name: 'Collar covering',
      group: 'covering',
      material: d.coveringLabel,
      thicknessMm: d.c,
      outline: stripPath(round1.length + LAP, band + 12),
      folds: [{ line: 'fold_guide', path: line({ x: 0, y: band }, { x: round1.length + LAP, y: band }) }],
      labels: [{ text: 'Collar covering', at: { x: round1.length / 2, y: band / 2 } }],
      notes: ['Covers the part of the collar that shows, 15 mm down into the base, and turns 12 mm over its top.'],
      bleedMm: d.coveringBleed,
    });
  }
  const air = clearanceInside(offsetPath(collar, d.c), offsetPath(inside, -d.c));
  d.check(
    'fit.collar',
    air >= 0.5 && air <= 1.5,
    `The lid clears the collar by ${round(air, 2)} mm on every side.`,
    `The lid clears the collar by ${round(air, 2)} mm, outside the 0.5 to 1.5 mm that slides well.`,
  );
  if (edge && edge.kind !== 'plain') edgeTrim(d, O, edge, 'lid');
  const cavity = offsetPath(collar, -collarBoard);
  return {
    inside: bigger(cavity, 0, insideHeight),
    outside: bigger(O, d.c, insideHeight + 2 * t + 2 * d.c + (edge && edge.kind !== 'plain' ? edge.depth_mm : 0)),
    cavity,
    cavityHeight: baseInside + reveal,
  };
}

/**
 * The walls of a box that ships flat: four loose boards, each wrapped inside
 * and out in one piece whose two free edges are glued down as its hinge on the
 * base. Tape at the corners holds them up.
 */
function foldingWalls(d: Drawing, L: number, W: number, H: number, magnets: { x: number; y: number }[]): void {
  const t = d.t;
  const flange = 15;
  const wall = (id: string, name: string, width: number, own: { x: number; y: number }[], perBox: number, height = H) => {
    d.part({
      id: `${id}-board`,
      name: `${name} board`,
      group: 'board',
      material: d.boardLabel,
      thicknessMm: t,
      perBox,
      outline: closedPath(rect(width, height)),
      magnets: own.map((m) => magnetAt(m)),
      labels: [{ text: `${name} board`, at: { x: width / 2, y: height / 2 } }],
      notes: own.length ? ['Magnet recesses, 10 mm across, are cut from the outside, under the covering.'] : [],
    });
    if (!d.covered) return;
    // Up the outside, over the top edge and down the inside, with a hinge at each end.
    const tall = 2 * height + t + 2 * d.c + 2 * flange;
    d.part({
      id: `${id}-covering`,
      name: `${name} covering`,
      group: 'covering',
      material: d.coveringLabel,
      thicknessMm: d.c,
      perBox,
      outline: closedPath(rect(width + 2 * d.turnIn, tall)),
      folds: [flange, flange + height, flange + height + t + 2 * d.c, tall - flange].map((y) => ({
        line: 'fold_guide' as const,
        path: line({ x: 0, y }, { x: width + 2 * d.turnIn, y }),
      })),
      labels: [{ text: `${name} covering`, at: { x: width / 2 + d.turnIn, y: tall / 2 } }],
      notes: [`One piece for both faces. Its two ${flange} mm ends are glued to the base and make the hinge.`],
      bleedMm: d.coveringBleed,
    });
  };
  wall('front-wall', 'Front wall', L, magnets, 1);
  wall('back-wall', 'Back wall', L, [], 1);
  wall('side-wall', 'Side wall', W - 2 * t - 1, [], 2, H - 1);
  d.check(
    'fit.flat',
    H <= Math.min(L, W) - 2 * t,
    `The ${round(H, 1)} mm walls fold down flat onto the ${round(L, 1)} x ${round(W, 1)} mm base.`,
    `Walls ${round(H, 1)} mm high do not lie flat on a ${round(L, 1)} x ${round(W, 1)} mm base.`,
  );
  d.assume('Self-adhesive tape at the four corners holds the walls up when the box is opened.');
}

/**
 * A box whose lid is hinged along the back, on any floor shape. Lid and base
 * share one outline and meet flush; a strip inside and one outside join them.
 */
export function hingedBox(d: Drawing, spec: DielineSpec, footprint: (l: number, w: number) => Path, size: Size, sizesAre: 'inside' | 'outside', edge: EdgeProfile | null): RigidResult {
  const t = d.t;
  const O = baseOutline(d, footprint, size, sizesAre, false);
  const insideHeight = sizesAre === 'inside' ? size.height : size.height - 2 * t - 2 * d.c;
  const lidInside = spec.lid_height_mm ?? Math.max(15, Math.round(insideHeight * 0.35));
  if (!spec.lid_height_mm) d.assume(`The lid is ${round(lidInside, 1)} mm deep inside.`);
  const baseInside = insideHeight - lidInside;
  if (baseInside < 10) throw new GeometryError('With this lid there is no height left for the base. Make the lid lower.');
  const cut = split(spec.cutouts);
  const { w: L } = sizeOf(O);
  const magnetic = spec.closure !== 'none';
  if (!spec.closure) d.assume('Closed by two pairs of 10 mm magnets in the front walls.');
  if (magnetic && (baseInside + t < 16 || lidInside + t < 16)) {
    throw new GeometryError('The lid and the base each need a 16 mm wall to take a magnet. Make the lid deeper, or choose no closure.');
  }
  const apart = Math.max(12, Math.min(L / 2 - 25, L * 0.3));
  const pair = (height: number) => (magnetic ? [L / 2 - apart, L / 2 + apart].map((x) => ({ x, y: height - 8 })) : []);
  const base = baseInside + t;
  const lid = lidInside + t;
  tray(d, { id: 'base', name: 'Base', outside: O, height: base, plateCutouts: cut.base, wallCutouts: cut.walls, magnets: pair(base) });
  tray(d, { id: 'lid', name: 'Lid', outside: O, height: lid, plateCutouts: cut.lid, magnets: pair(lid) });
  const inside = offsetPath(O, -t);
  lineInside(d, inside, baseInside);
  lineInside(d, inside, lidInside, 'lid');

  // The hinge lies on the straight part of the back; a curved back only has a short flat to use.
  const straight = longestBack(O);
  const flat = straight >= 40;
  const hinge = flat ? straight - 6 : Math.max(20, L * 0.35);
  if (!flat) d.assume('The back is curved, so the hinge needs a flat ground on the wall, or two small metal hinges instead of the strips.');
  if (d.covered) {
    for (const [id, name, reach] of [['hinge-outside', 'Outside hinge strip', 15], ['hinge-inside', 'Inside hinge strip', 12]] as const) {
      d.part({
        id,
        name,
        group: 'covering',
        material: d.coveringLabel,
        thicknessMm: d.c,
        outline: closedPath(rect(hinge, 2 * reach)),
        folds: [{ line: 'fold_guide', path: line({ x: 0, y: reach }, { x: hinge, y: reach }) }],
        labels: [{ text: name, at: { x: hinge / 2, y: reach } }],
        notes: [`Joins the lid to the base along the back, ${reach} mm on each. Glue it with the box closed.`],
      });
    }
  }
  let cavity = inside;
  if (spec.collar) {
    // The same clearances as a shoulder box: base turn-in, the collar's covering, the lid's turn-in and air.
    const collar = offsetPath(inside, -(2 * d.c + SLIDE));
    const board = Math.min(t, 1.5);
    const engage = Math.min(12, lidInside - 3);
    wallStrip(d, {
      id: 'collar',
      name: 'Collar board',
      outside: collar,
      height: baseInside + engage,
      thickness: board,
      material: `Greyboard ${board} mm`,
      notes: [`Glued inside the base. Stands ${round(engage, 1)} mm above it, inside the lid. Leave it open or bevel it along the back so the lid can swing.`],
    });
    if (d.covered) {
      const around = roundOutside(collar, d.c).length + LAP;
      d.part({
        id: 'collar-covering',
        name: 'Collar covering',
        group: 'covering',
        material: d.coveringLabel,
        thicknessMm: d.c,
        outline: stripPath(around, engage + 15 + 12),
        folds: [{ line: 'fold_guide', path: line({ x: 0, y: engage + 15 }, { x: around, y: engage + 15 }) }],
        labels: [{ text: 'Collar covering', at: { x: around / 2, y: engage } }],
        notes: ['Covers the part of the collar that shows, 15 mm down into the base, and turns 12 mm over its top.'],
        bleedMm: d.coveringBleed,
      });
    }
    cavity = offsetPath(collar, -board);
  }
  if (edge && edge.kind !== 'plain') edgeTrim(d, O, edge, 'lid');
  d.check(
    'fit.hinge',
    Math.abs(base + lid - (insideHeight + 2 * t)) < 0.01,
    `The lid and the base share one outline and close ${round(base + lid, 1)} mm high, hinged along ${round(hinge, 1)} mm at the back.`,
    'The lid and the base do not add up to the height of the box.',
  );
  return {
    inside: bigger(cavity, 0, insideHeight),
    outside: bigger(O, d.c, insideHeight + 2 * t + 2 * d.c + (edge && edge.kind !== 'plain' ? edge.depth_mm : 0)),
    cavity,
    cavityHeight: baseInside,
  };
}

/** The longest straight run along the top of an outline seen from above: the back of the box. */
function longestBack(outside: Path): number {
  const b = boundsOf(outside);
  return edgesOf(outside)
    .filter((e) => !e.bulge && near(e.a.y, b.maxY) && near(e.b.y, b.maxY))
    .reduce((most, e) => Math.max(most, Math.abs(e.b.x - e.a.x)), 0);
}

export function magneticBox(d: Drawing, spec: DielineSpec, size: Size, sizesAre: 'inside' | 'outside', foldsFlat = false): RigidResult {
  const t = d.t;
  const c = d.c;
  const over = 2;
  const ease = 0.5;
  // Outside, the case adds a board on three sides and a small lip at each end.
  const Lo = sizesAre === 'inside' ? size.length + 2 * t : size.length - 4 * c - 2 * over;
  const Wo = sizesAre === 'inside' ? size.width + 2 * t : size.width - 2 * t - 4 * c - 2 * ease;
  const Ho = sizesAre === 'inside' ? size.height + t : size.height - 2 * t - 3 * c - 2 * ease;
  if (Lo < 80) throw new GeometryError('A magnetic box has to be at least 80 mm long to take two magnets.');
  if (Ho < 25) throw new GeometryError('A magnetic box has to be at least 25 mm high for its flap and magnets.');
  // Heights in the closed box, from the underside of the base board.
  const closedHeight = 2 * t + Ho + c + 2 * ease;
  const flapHeight = Math.min(Ho + c - 2, Math.max(25, Math.round(Ho * 0.6)));
  const flapTop = closedHeight - t - ease;
  const magnetUp = flapTop - flapHeight + Math.min(12, flapHeight / 2);
  const wallMagnet = magnetUp - t - c;
  const inset = 25;
  const cut = split(spec.cutouts);
  const trayMagnets = [
    { x: inset, y: wallMagnet },
    { x: Lo - inset, y: wallMagnet },
  ];
  if (foldsFlat) {
    if (cut.walls.length) throw new GeometryError('A fold-flat box has no openings in its walls. Put the opening on the lid.');
    foldingWalls(d, Lo, Wo, Ho, trayMagnets);
  } else {
    tray(d, {
      id: 'tray',
      name: 'Tray',
      outside: closedPath([{ x: 0, y: 0 }, { x: Lo, y: 0 }, { x: Lo, y: Wo }, { x: 0, y: Wo }]),
      height: Ho,
      wallCutouts: cut.walls,
      magnets: trayMagnets,
      notes: ['Magnet recesses, 10 mm across, are cut from the outside of the front wall, under the covering.'],
    });
  }
  const inside = closedPath([{ x: t, y: t }, { x: Lo - t, y: t }, { x: Lo - t, y: Wo - t }, { x: t, y: Wo - t }]);
  if (foldsFlat && d.lining.walls) throw new GeometryError('The walls of a fold-flat box are covered on both faces already. Line its floor only.');
  lineInside(d, inside, Ho - t);

  const caseLength = Lo + 2 * c + 2 * over;
  const depth = t + ease + Wo + 2 * c + ease + t; // spine, tray with air, flap
  const boards = {
    base: depth - 1,
    spine: Ho + c,
    lid: depth - 2,
    flap: flapHeight,
  };
  const joint = t + 1 + ease;
  const caseBoard = (id: string, name: string, h: number, extra: { holes?: Path[]; magnets?: Path[]; notes?: string[] } = {}) =>
    d.part({
      id,
      name,
      group: 'board',
      material: d.boardLabel,
      thicknessMm: t,
      outline: closedPath(rect(caseLength, h)),
      labels: [{ text: name, at: { x: caseLength / 2, y: h / 2 } }],
      ...extra,
    });
  const lidHoles = cut.lid.map((o, i) => {
    const p = openingPath(o, { x: caseLength / 2, y: boards.lid / 2 });
    checkRoom(d, p, closedPath(rect(caseLength, boards.lid)), `case.cutout${i + 1}`, o);
    return p;
  });
  if (cut.base.length) throw new GeometryError('A magnetic box cannot have an opening in its base.');
  caseBoard('case-base', 'Case base board', boards.base);
  caseBoard('case-spine', 'Case spine board', boards.spine);
  caseBoard('case-lid', 'Case lid board', boards.lid, { holes: lidHoles });
  const flapMagnetFromTop = flapTop - magnetUp;
  const side = (caseLength - Lo) / 2;
  const flapMagnets = [side + inset, caseLength - side - inset].map((x) => magnetAt({ x, y: flapMagnetFromTop }));
  caseBoard('case-flap', 'Case flap board', boards.flap, {
    magnets: flapMagnets,
    notes: ['Drawn with the edge next to the lid at the bottom. Recesses are cut from the inside face.'],
  });
  const total = boards.base + boards.spine + boards.lid + boards.flap + 3 * joint;
  if (d.covered) {
    const turn = d.turnIn;
    const nick = 2 * turn - (t + 1.5) * Math.SQRT2;
    const w = caseLength;
    const outline = closedPath([
      { x: -turn + nick, y: -turn },
      { x: w + turn - nick, y: -turn },
      { x: w + turn, y: -turn + nick },
      { x: w + turn, y: total + turn - nick },
      { x: w + turn - nick, y: total + turn },
      { x: -turn + nick, y: total + turn },
      { x: -turn, y: total + turn - nick },
      { x: -turn, y: -turn + nick },
    ]);
    let y = 0;
    const guides: Path[] = [];
    const starts: Record<string, number> = {};
    for (const [name, h] of Object.entries(boards)) {
      starts[name] = y;
      guides.push(translate(closedPath(rect(w, h)), 0, y));
      y += h + joint;
    }
    const windows = lidHoles.map((h) => turnedWindow(translate(h, 0, starts.lid)));
    d.part({
      id: 'case-covering',
      name: 'Case covering',
      group: 'covering',
      material: d.coveringLabel,
      thicknessMm: c,
      outline,
      holes: windows.flatMap((x) => x.holes),
      slits: windows.flatMap((x) => x.slits),
      folds: guides.map((path) => ({ line: 'fold_guide' as const, path })),
      labels: Object.entries(boards).map(([name, h]) => ({ text: name[0].toUpperCase() + name.slice(1), at: { x: w / 2, y: starts[name] + h / 2 } })),
      notes: [`Dotted boxes show where each board is stuck, ${round(joint, 1)} mm apart so the joints fold. Turns in ${round(turn, 1)} mm all round.`],
      bleedMm: d.coveringBleed,
    });
    const linerHeight = boards.flap + boards.lid + boards.spine + 3 * joint + 15 - 2;
    d.part({
      id: 'case-liner',
      name: d.lining.material ? 'Case inside lining' : 'Case inside paper',
      group: 'covering',
      ...d.liner,
      outline: closedPath(rect(caseLength - 4, linerHeight)),
      labels: [{ text: d.lining.material ? 'Case inside lining' : 'Case inside paper', at: { x: caseLength / 2 - 2, y: linerHeight / 2 } }],
      notes: ['Covers the inside of the flap, lid and spine and runs 15 mm under the tray. 2 mm short of the boards all round.'],
    });
  }
  // Walk round the closed case along its outside: base, up the spine, along the lid, down the flap.
  const spineFace = 1 + t + ease + boards.spine + t + ease + 1;
  const slack = spineFace - closedHeight - 2;
  const lidReach = 1 + boards.lid + 1;
  d.check(
    'fit.case',
    Math.abs(slack) < 0.6 && Math.abs(lidReach - depth) < 0.6,
    `The case closes ${round(closedHeight, 1)} mm high round the tray, with ${round(joint, 1)} mm joints for ${round(t, 1)} mm board.`,
    `The case does not close round the tray: it is ${round(slack, 1)} mm out.`,
  );
  // Independently: the magnet in the flap, measured down from the lid, against the one in the wall, measured up from the table.
  const inWall = t + c + wallMagnet;
  const inFlap = closedHeight - t - ease - flapMagnetFromTop;
  d.check(
    'fit.magnets',
    Math.abs(inWall - inFlap) < 0.3 && wallMagnet > 7 && wallMagnet < Ho - 7,
    `The magnets in the flap and the front wall face each other, ${round(inWall, 1)} mm above the table.`,
    'The magnets in the flap and the front wall do not face each other.',
  );
  d.assume('Two 10 mm magnets on each side, 25 mm in from the ends. Check they pull together, not apart, before gluing.');
  return {
    inside: { length: Lo - 2 * t, width: Wo - 2 * t, height: Ho - t },
    outside: { length: caseLength + 2 * c, width: depth + 2 * c, height: closedHeight + 2 * c },
    cavity: inside,
    cavityHeight: Ho - t,
  };
}

export function drawerBox(d: Drawing, spec: DielineSpec, size: Size, sizesAre: 'inside' | 'outside'): RigidResult {
  const t = d.t;
  const c = d.c;
  const air = 1;
  const pull = spec.pull ?? 'ribbon';
  if (!spec.pull) d.assume('The drawer has a ribbon pull.');
  // What the sleeve adds round the bare drawer, across and up: drawer covering (under its floor and
  // over its rim), air, its own board and covering.
  const round1 = 2 * (c + air + t + c);
  const Lo = sizesAre === 'inside' ? size.length + 2 * t : size.length - 4 * c;
  const Wo = sizesAre === 'inside' ? size.width + 2 * t : size.width - round1;
  const Ho = sizesAre === 'inside' ? size.height + t : size.height - round1;
  if (Ho < 15 || Wo < 30) throw new GeometryError('This is too small for a drawer inside a sleeve.');
  const cut = split(spec.cutouts);
  const openings: DielineCutout[] = [...cut.walls.filter((x) => x.on === 'left' || x.on === 'right')];
  if (cut.walls.some((x) => x.on === 'front' || x.on === 'back')) {
    throw new GeometryError('On a drawer box the long sides are hidden by the sleeve. Put the opening on the lid (the top of the sleeve) or on the left or right end.');
  }
  if (pull === 'ribbon') {
    openings.push({ on: 'right', shape: 'rectangle', width_mm: 20, height_mm: 2, label: 'Ribbon' });
  }
  tray(d, {
    id: 'drawer',
    name: 'Drawer',
    outside: closedPath([{ x: 0, y: 0 }, { x: Lo, y: 0 }, { x: Lo, y: Wo }, { x: 0, y: Wo }]),
    height: Ho,
    wallCutouts: openings,
    notes: pull === 'ribbon' ? ['The slot in one short end takes a 20 mm ribbon.'] : [],
  });
  const inside = closedPath([{ x: t, y: t }, { x: Lo - t, y: t }, { x: Lo - t, y: Wo - t }, { x: t, y: Wo - t }]);
  lineInside(d, inside, Ho - t);

  const Ls = Lo + 2 * c;
  const Ws = Wo + 2 * (c + air + t);
  const Hs = Ho + 2 * (c + air + t);
  // Each panel's first edge is its fold; edge 1 is the end the drawer comes out of.
  const notch = 14;
  const mouth = (h: number): Vertex[] =>
    pull === 'thumb_notch'
      ? [{ x: 0, y: 0 }, { x: Ls, y: 0 }, { x: Ls, y: h / 2 - notch, bulge: -1 }, { x: Ls, y: h / 2 + notch }, { x: Ls, y: h }, { x: 0, y: h }]
      : rect(Ls, h);
  const far = pull === 'thumb_notch' ? 4 : 2;
  const front: Panel = { id: 'front', label: 'Side', outline: rect(Ls, Hs - t) };
  const top: Panel = { id: 'top', label: 'Top', outline: mouth(Ws), children: [{ panel: front, edge: far, fold: 90, line: 'v_groove' }] };
  const back: Panel = { id: 'back', label: 'Side', outline: rect(Ls, Hs), children: [{ panel: top, edge: 2, fold: 90, line: 'v_groove' }] };
  const net = flattenNet({ id: 'under', label: 'Underside', outline: mouth(Ws), children: [{ panel: back, edge: far, fold: 90, line: 'v_groove' }] });
  const topPlaced = net.panels.get('top');
  const lidHoles = cut.lid.map((o, i) => {
    const panel = closedPath(rect(Ls, Ws));
    const p = openingPath(o, middle(panel));
    checkRoom(d, p, panel, `sleeve.cutout${i + 1}`, o);
    return topPlaced ? transformPath(p, topPlaced.flat) : p;
  });
  if (cut.base.length) throw new GeometryError('Put a drawer box’s opening on the lid, which is the top of its sleeve.');
  d.netPart(net, {
    id: 'sleeve-board',
    name: 'Sleeve board',
    group: 'board',
    material: d.boardLabel,
    thicknessMm: t,
    holes: lidHoles,
    notes: ['V-groove on the inside. The last side stands on the underside board, inside its edge.'],
  });
  const s = foldedSize(net);
  const gap = edgeGap(net, ['front', 2], ['under', 0]);
  d.check(
    'sleeve.folded-size',
    Math.abs(s.y - Ws) < 0.01 && Math.abs(s.z - Hs) < 0.01 && Math.abs(gap - t) < 0.01,
    `The sleeve folds up to ${round(Ls, 1)} x ${round(Ws, 1)} x ${round(Hs, 1)} mm outside and closes along its last edge.`,
    'The sleeve does not close along its last edge.',
  );
  if (d.covered) {
    const around = 2 * (Ws + Hs) + 4 * c;
    const turn = d.turnIn;
    const rows = [0, Ws + c, Ws + Hs + 2 * c, 2 * Ws + Hs + 3 * c, around];
    const windows = cut.lid.map((o) => turnedWindow(openingPath(o, { x: Ls / 2, y: (rows[2] + rows[3]) / 2 })));
    const thumbs = pull === 'thumb_notch' ? [rows[0] + (Ws + c) / 2, (rows[2] + rows[3]) / 2].map((y) => turnedWindow(translate(circle(2 * notch), Ls, y))) : [];
    d.part({
      id: 'sleeve-covering',
      name: 'Sleeve covering',
      group: 'covering',
      material: d.coveringLabel,
      thicknessMm: c,
      outline: closedPath([
        { x: -turn, y: 0 },
        { x: Ls + turn, y: 0 },
        { x: Ls + turn, y: around + LAP },
        { x: -turn, y: around + LAP },
      ]),
      holes: [...windows, ...thumbs].flatMap((w) => w.holes),
      slits: [...windows, ...thumbs].flatMap((w) => w.slits),
      folds: [
        ...rows.slice(1).map((y) => ({ line: 'fold_guide' as const, path: line({ x: -turn, y }, { x: Ls + turn, y }) })),
        ...[0, Ls].map((x) => ({ line: 'fold_guide' as const, path: line({ x, y: 0 }, { x, y: around + LAP }) })),
      ],
      glue: [closedPath([{ x: -turn, y: around }, { x: Ls + turn, y: around }, { x: Ls + turn, y: around + LAP }, { x: -turn, y: around + LAP }])],
      labels: [
        { text: 'Underside', at: { x: Ls / 2, y: Ws / 2 } },
        { text: 'Top', at: { x: Ls / 2, y: (rows[2] + rows[3]) / 2 } },
      ],
      notes: [`Goes round once and laps ${LAP} mm on the underside. Turns in ${round(turn, 1)} mm at both open ends.`],
      bleedMm: d.coveringBleed,
    });
  }
  const sideAir = (Ws - 2 * t - (Wo + 2 * c)) / 2;
  const topAir = Hs - 2 * t - (Ho + 2 * c);
  d.check(
    'fit.drawer',
    sideAir >= 0.5 && sideAir <= 1.5 && topAir >= 1 && topAir <= 3,
    `The covered drawer has ${round(sideAir, 2)} mm of air on each side and ${round(topAir, 2)} mm above it.`,
    `The covered drawer has ${round(sideAir, 2)} mm of air at the sides and ${round(topAir, 2)} mm above it, so it will jam or rattle.`,
  );
  d.assume('The drawer slides along the length and the sleeve is open at both ends.');
  return {
    inside: { length: Lo - 2 * t, width: Wo - 2 * t, height: Ho - t },
    outside: { length: Ls + 2 * c, width: Ws + 2 * c, height: Hs + 2 * c },
    cavity: inside,
    cavityHeight: Ho - t,
  };
}
