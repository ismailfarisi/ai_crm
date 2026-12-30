import { GeometryError, clearanceInside, gapBetween, offsetPath, round, boundsOf, closedPath, type Path } from './geometry';
import { customFold, foldedCard, foldingTray, mailer, paperBag, shippingCarton, sleeve, tuckEnd, type Size } from './folding';
import { BOARD_INFO, COVERING_INFO, type DielineBoard, type DielineCovering } from './materials';
import { Drawing, MIN_BRIDGE_MM, develop, liningOf, middle, openingPath, plateCovering, shapeOf, stripPath, turnedWindow, wallStrip } from './pieces';
import { drawerBox, hingedBox, lidAndBase, magneticBox, shoulderBox, type RigidResult } from './rigid';
import { shapePath, type EdgeProfile, type ShapeSpec } from './shapes';
import { DIELINE_STYLE_LABELS, SHAPED_STYLES, type DielineLoosePart, type DielineSpec, type DielineStyle } from './spec';
import type { DielineDrawing } from './types';

const RIGID: DielineStyle[] = [
  'rigid_lid_and_base',
  'rigid_shoulder',
  'rigid_magnetic',
  'rigid_collapsible',
  'rigid_hinged',
  'rigid_drawer',
];
export const isRigidStyle = (style: DielineStyle): boolean => RIGID.includes(style);

const DEFAULT_BOARD: Record<DielineStyle, DielineBoard> = {
  tuck_end: 'paperboard',
  sleeve: 'paperboard',
  folding_tray: 'paperboard',
  mailer: 'e_flute',
  shipping_carton: 'b_flute',
  folded_card: 'paperboard',
  paper_bag: 'art_paper',
  rigid_lid_and_base: 'greyboard',
  rigid_shoulder: 'greyboard',
  rigid_magnetic: 'greyboard',
  rigid_collapsible: 'greyboard',
  rigid_hinged: 'greyboard',
  rigid_drawer: 'greyboard',
  custom_fold: 'paperboard',
  parts_only: 'greyboard',
};

export type DielineSizeField = 'length_mm' | 'width_mm' | 'height_mm';

/** The sizes a style cannot be drawn without. */
export function requiredSizes(style: DielineStyle): DielineSizeField[] {
  switch (style) {
    case 'folded_card':
      return ['width_mm', 'height_mm'];
    case 'custom_fold':
    case 'parts_only':
      return [];
    default:
      return ['length_mm', 'width_mm', 'height_mm'];
  }
}

const SIZE_WORDS: Record<DielineSizeField, string> = { length_mm: 'length', width_mm: 'width', height_mm: 'height' };

/** What has to be asked before anything can be drawn. Empty when it is all there. */
export function dielineQuestions(spec: DielineSpec): string[] {
  const missing = requiredSizes(spec.style).filter((key) => spec[key] == null);
  // A round box is as wide as it is long.
  const left = spec.footprint === 'round' && spec.length_mm ? missing.filter((k) => k !== 'width_mm') : missing;
  const questions: string[] = [];
  if (left.length) {
    questions.push(`What is the ${list(left.map((k) => SIZE_WORDS[k]))} of "${spec.title}", in mm?`);
  }
  if (spec.style === 'parts_only' && !spec.loose_parts?.length) questions.push(`Which pieces does "${spec.title}" need?`);
  if (spec.style === 'custom_fold' && !spec.panels?.length) questions.push(`How does "${spec.title}" fold? It needs its panels described.`);
  return questions;
}

const tidy = (s: Size | null): Size | null =>
  s && { length: round(s.length, 2), width: round(s.width, 2), height: round(s.height, 2) };

const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/**
 * Draw a described box and check it. Always returns a drawing: when something
 * cannot be made, `ok` is false and the failed checks say why in plain words.
 */
export function buildDieline(spec: DielineSpec): DielineDrawing {
  const board = spec.board ?? DEFAULT_BOARD[spec.style];
  const info = BOARD_INFO[board];
  const rigid = isRigidStyle(spec.style);
  const covering: DielineCovering = spec.covering ?? (rigid ? 'printed_paper' : 'none');
  const cover = COVERING_INFO[covering];
  const t = spec.board_thickness_mm ?? info.thicknessMm;
  const c = covering === 'none' ? 0 : (spec.covering_thickness_mm ?? cover.thicknessMm);
  const d = new Drawing(board, t, covering, c, covering === 'none' ? 0 : (spec.turn_in_mm ?? cover.turnInMm), {
    material: spec.lining ?? null,
    walls: Boolean(spec.lining) && spec.lining_covers === 'all',
  });
  const base = {
    title: spec.title,
    styleLabel: DIELINE_STYLE_LABELS[spec.style],
    parts: d.parts,
    checks: d.checks,
    assumptions: d.assumptions,
  };
  const finish = (inside: Size | null, outside: Size | null): DielineDrawing => ({
    ...base,
    sizeLabel: outside ? `${[outside.length, outside.width, outside.height].map((v) => round(v, 1)).join(' x ')} mm outside` : '',
    ok: d.parts.length > 0 && d.checks.every((x) => x.status !== 'fail'),
    insideMm: tidy(inside),
    outsideMm: tidy(outside),
  });

  const questions = dielineQuestions(spec);
  if (questions.length) {
    questions.forEach((q, i) => d.check(`missing.${i + 1}`, false, '', q));
    return finish(null, null);
  }
  if (!spec.board) d.assume(`Drawn for ${info.label.toLowerCase()}.`);
  if (!spec.board_thickness_mm) d.assume(`${info.label} taken as ${t} mm thick. Measure the board you will use: every size depends on it.`);
  if (covering !== 'none') {
    if (!spec.covering) d.assume('Covered in printed art paper.');
    if (spec.covering_thickness_mm == null) d.assume(`${cover.label} taken as ${c} mm thick.`);
  }
  if (t < info.minMm || t > info.maxMm) {
    d.warn('board.thickness', `${t} mm is unusual for ${info.label.toLowerCase()}, which runs from ${info.minMm} to ${info.maxMm} mm.`);
  }
  try {
    const result = draw(d, spec);
    if (result.cavity) insert(d, spec, result.cavity, result.cavityHeight ?? 0);
    else if (spec.insert && spec.insert.kind !== 'none') {
      throw new GeometryError('An insert can be drawn for rigid boxes, tuck end cartons, trays and mailers.');
    }
    (spec.loose_parts ?? []).forEach((p, i) => loosePart(d, p, i));
    if (!d.parts.length) throw new GeometryError('There is nothing to draw.');
    return finish(result.inside, result.outside);
  } catch (err) {
    if (!(err instanceof GeometryError)) throw err;
    d.check('draw', false, '', err.message);
    return finish(null, null);
  }
}

interface Drawn {
  inside: Size | null;
  outside: Size | null;
  cavity?: Path;
  cavityHeight?: number;
}

function draw(d: Drawing, spec: DielineSpec): Drawn {
  const rigid = isRigidStyle(spec.style);
  const kind = spec.footprint ?? 'rectangle';
  const shape: ShapeSpec = { kind, corner_radius_mm: spec.footprint_corner_radius_mm, points: spec.footprint_outline };
  if (kind !== 'rectangle' && !SHAPED_STYLES.includes(spec.style) && spec.style !== 'parts_only' && spec.style !== 'custom_fold') {
    throw new GeometryError(
      `A ${DIELINE_STYLE_LABELS[spec.style].toLowerCase()} is always rectangular. For another shape use a rigid lid and base box, a shoulder box, a hinged-lid box or a folding tray.`,
    );
  }
  const edge: EdgeProfile | null =
    spec.wall_edge && spec.wall_edge.profile !== 'plain'
      ? { kind: spec.wall_edge.profile, depth_mm: spec.wall_edge.depth_mm ?? 8, pitch_mm: spec.wall_edge.pitch_mm ?? 16 }
      : null;
  if (edge && !SHAPED_STYLES.includes(spec.style)) {
    throw new GeometryError('A decorated edge can go on a rigid lid and base box, a shoulder box or a folding tray, or on a loose part.');
  }

  if (spec.style === 'parts_only') return { inside: null, outside: null };
  if (spec.style === 'custom_fold') {
    const s = customFold(d, spec, {
      length: spec.length_mm ?? undefined,
      width: spec.width_mm ?? undefined,
      height: spec.height_mm ?? undefined,
    });
    return { inside: null, outside: s };
  }
  if (spec.style === 'folded_card') {
    const w = spec.width_mm as number;
    const h = spec.height_mm as number;
    return { inside: null, outside: foldedCard(d, spec, w, h) };
  }

  const given: Size = {
    length: spec.length_mm as number,
    width: spec.width_mm ?? (spec.length_mm as number),
    height: spec.height_mm as number,
  };
  if (spec.style === 'paper_bag') {
    // A bag is given as width x gusset x height.
    return { inside: null, outside: paperBag(d, spec, given.length, given.width, given.height) };
  }
  const sizesAre = spec.sizes_are ?? 'inside';
  if (!spec.sizes_are) d.assume('The sizes are taken as inside sizes.');
  const footprint = (l: number, w: number) => shapePath(shape, l, w);

  if (rigid) {
    const r: RigidResult =
      spec.style === 'rigid_lid_and_base'
        ? lidAndBase(d, spec, footprint, given, sizesAre, edge)
        : spec.style === 'rigid_shoulder'
          ? shoulderBox(d, spec, footprint, given, sizesAre, edge)
          : spec.style === 'rigid_magnetic'
            ? magneticBox(d, spec, given, sizesAre)
            : spec.style === 'rigid_collapsible'
              ? magneticBox(d, spec, given, sizesAre, true)
              : spec.style === 'rigid_hinged'
                ? hingedBox(d, spec, footprint, given, sizesAre, edge)
                : drawerBox(d, spec, given, sizesAre);
    return r;
  }

  // Folding styles report what they add, so an outside size is worked back to an inside one.
  const make = (into: Drawing, inside: Size): Size => {
    switch (spec.style) {
      case 'tuck_end':
        return tuckEnd(into, spec, inside);
      case 'sleeve':
        return sleeve(into, spec, inside);
      case 'mailer':
        return mailer(into, spec, inside);
      case 'shipping_carton':
        return shippingCarton(into, spec, inside);
      default:
        return foldingTray(into, spec, footprint(inside.length, inside.width), inside, edge);
    }
  };
  let inside = given;
  if (sizesAre === 'outside') {
    const trial = make(new Drawing(d.board, d.t, d.covering, d.c, d.turnIn), given);
    inside = {
      length: 2 * given.length - trial.length,
      width: 2 * given.width - trial.width,
      height: 2 * given.height - trial.height,
    };
    if (Math.min(inside.length, inside.width, inside.height) <= 0) throw new GeometryError('The board is thicker than the box.');
  }
  const outside = make(d, inside);
  return { inside, outside, cavity: spec.style === 'sleeve' ? undefined : footprint(inside.length, inside.width), cavityHeight: inside.height };
}

/* ------------------------------------------------------------------ *
 * Inserts
 * ------------------------------------------------------------------ */

function insert(d: Drawing, spec: DielineSpec, cavity: Path, height: number): void {
  const want = spec.insert;
  if (!want || want.kind === 'none') return;
  if (want.kind === 'dividers') {
    dividers(d, spec, cavity, height);
    return;
  }
  const foam = want.kind === 'foam';
  const thickness = want.thickness_mm ?? (foam ? Math.min(30, Math.max(5, Math.round(height * 0.5))) : 2);
  if (!want.thickness_mm) d.assume(`The insert is ${thickness} mm thick.`);
  if (thickness > height) throw new GeometryError(`A ${thickness} mm insert does not fit in ${round(height, 1)} mm of height.`);
  // Half a millimetre of air, and room for the covering turned in over the rim.
  const outline = offsetPath(cavity, -(d.c + 0.5));
  const centre = middle(cavity);
  const pockets = (want.pockets ?? []).map((p) => ({ path: openingPath(p, centre), name: p.label || `${p.width_mm} x ${p.height_mm} mm pocket` }));
  pockets.forEach((p, i) => {
    const room = clearanceInside(p.path, outline);
    d.check(
      `insert.pocket${i + 1}`,
      room >= MIN_BRIDGE_MM,
      `The ${p.name} leaves ${round(room, 1)} mm to the edge of the insert.`,
      room < 0 ? `The ${p.name} does not fit inside the insert.` : `The ${p.name} is only ${round(room, 1)} mm from the edge of the insert. Leave at least ${MIN_BRIDGE_MM} mm.`,
    );
    for (const [j, q] of pockets.entries()) {
      if (j <= i) continue;
      const gap = gapBetween(p.path, q.path);
      d.check(
        `insert.between${i + 1}-${j + 1}`,
        gap >= MIN_BRIDGE_MM,
        `The ${p.name} and ${q.name} are ${round(gap, 1)} mm apart.`,
        gap < 0 ? `The ${p.name} and ${q.name} overlap.` : `Only ${round(gap, 1)} mm is left between the ${p.name} and ${q.name}. Leave at least ${MIN_BRIDGE_MM} mm.`,
      );
    }
  });
  d.part({
    id: 'insert',
    name: foam ? 'Foam insert' : 'Insert board',
    group: 'insert',
    material: foam ? `EVA foam ${thickness} mm` : `Greyboard ${thickness} mm`,
    thicknessMm: thickness,
    outline,
    holes: pockets.map((p) => p.path),
    labels: pockets.length ? pockets.map((p) => ({ text: p.name, at: middle(p.path) })) : [{ text: 'Insert', at: centre }],
    notes: ['Pocket sizes are the finished opening. Add room if the product is wrapped or the foam is covered.'],
  });
  if (!want.covered_in) return;
  // One sheet over the top and down the sides, tucked into each pocket, and a loose piece on each pocket's floor.
  const cover = liningOf(want.covered_in);
  const down = Math.min(thickness, 40) + 10;
  d.part({
    id: 'insert-covering',
    name: 'Insert covering',
    group: 'covering',
    ...cover,
    outline: offsetPath(outline, down),
    folds: [{ line: 'fold_guide', path: outline }],
    labels: [{ text: 'Insert covering', at: centre }],
    notes: ['Goes over the insert before the pockets are slit, so the slit edges tuck down their sides.'],
  });
  pockets.forEach((p, i) =>
    d.part({
      id: `insert-pocket-${i + 1}-floor`,
      name: `Floor of the ${p.name}`,
      group: 'covering',
      ...cover,
      outline: p.path,
      labels: [{ text: 'Pocket floor', at: middle(p.path) }],
    }),
  );
}

function dividers(d: Drawing, spec: DielineSpec, cavity: Path, height: number): void {
  if ((spec.footprint ?? 'rectangle') !== 'rectangle') {
    throw new GeometryError('Dividers can only be drawn for a rectangular box. For another shape use a foam or board insert with pockets.');
  }
  const rows = spec.insert?.rows ?? 1;
  const columns = spec.insert?.columns ?? 1;
  if (rows * columns < 2) throw new GeometryError('Dividers need to know how many rows and columns.');
  const b = boundsOf(cavity);
  const L = b.maxX - b.minX - 2 * d.c - 1;
  const W = b.maxY - b.minY - 2 * d.c - 1;
  const H = Math.min(spec.insert?.thickness_mm ?? height - 2, height);
  const board = 1.5;
  const slot = board + 0.5;
  const strip = (id: string, name: string, length: number, count: number, crossings: number, fromTop: boolean) => {
    if (count < 1) return;
    const xs = Array.from({ length: crossings }, (_, i) => ((i + 1) * length) / (crossings + 1));
    const half = H / 2 + 0.5;
    const points = fromTop
      ? [
          { x: 0, y: 0 },
          { x: length, y: 0 },
          { x: length, y: H },
          ...[...xs].reverse().flatMap((x) => [
            { x: x + slot / 2, y: H },
            { x: x + slot / 2, y: H - half },
            { x: x - slot / 2, y: H - half },
            { x: x - slot / 2, y: H },
          ]),
          { x: 0, y: H },
        ]
      : [
          { x: 0, y: 0 },
          ...xs.flatMap((x) => [
            { x: x - slot / 2, y: 0 },
            { x: x - slot / 2, y: half },
            { x: x + slot / 2, y: half },
            { x: x + slot / 2, y: 0 },
          ]),
          { x: length, y: 0 },
          { x: length, y: H },
          { x: 0, y: H },
        ];
    d.part({
      id,
      name,
      group: 'insert',
      material: `Greyboard ${board} mm`,
      thicknessMm: board,
      perBox: count,
      outline: closedPath(points),
      labels: [{ text: name, at: { x: length / 2, y: H / 4 } }],
      notes: crossings ? [`Slots are ${slot} mm wide and half the height, so the strips drop into each other.`] : [],
    });
  };
  strip('divider-long', 'Long divider', L, rows - 1, columns - 1, true);
  strip('divider-short', 'Short divider', W, columns - 1, rows - 1, false);
  const cell = { l: (L - (columns - 1) * board) / columns, w: (W - (rows - 1) * board) / rows };
  d.check(
    'insert.cells',
    cell.l >= 10 && cell.w >= 10,
    `${rows * columns} compartments of about ${round(cell.l, 0)} x ${round(cell.w, 0)} mm.`,
    `The compartments would be only ${round(cell.l, 0)} x ${round(cell.w, 0)} mm.`,
  );
}

/* ------------------------------------------------------------------ *
 * Loose parts
 * ------------------------------------------------------------------ */

function loosePart(d: Drawing, p: DielineLoosePart, index: number): void {
  const id = `loose-${index + 1}`;
  const perBox = p.per_box ?? 1;
  const edge: EdgeProfile | null =
    p.edge && p.edge.profile !== 'plain' ? { kind: p.edge.profile, depth_mm: p.edge.depth_mm ?? 6, pitch_mm: p.edge.pitch_mm ?? 12 } : null;
  const covered = d.covered && p.covered !== false;
  if (p.kind === 'plate') {
    const plate = shapePath(shapeOf(p), p.width_mm, p.height_mm);
    const holes = (p.holes ?? []).map((h) => openingPath(h, { x: 0, y: 0 }));
    d.part({
      id,
      name: p.name,
      group: 'board',
      material: d.boardLabel,
      thicknessMm: d.t,
      perBox,
      outline: plate,
      holes,
      labels: [{ text: p.name, at: { x: 0, y: 0 } }],
    });
    if (covered) {
      plateCovering(d, {
        id: `${id}-covering`,
        name: `${p.name} covering`,
        plate: offsetPath(plate, d.c / 2),
        turnMm: Math.min(d.turnIn, Math.min(p.width_mm, p.height_mm) / 3),
        perBox,
        windows: holes,
      });
    }
    return;
  }
  if (p.kind === 'strip') {
    d.part({
      id,
      name: p.name,
      group: 'board',
      material: d.boardLabel,
      thicknessMm: d.t,
      perBox,
      outline: stripPath(p.width_mm, p.height_mm, edge),
      holes: (p.holes ?? []).map((h) => openingPath(h, { x: p.width_mm / 2, y: p.height_mm / 2 })),
      labels: [{ text: p.name, at: { x: p.width_mm / 2, y: p.height_mm / 2 } }],
      notes: edge ? ['Print and cut the covering with the board: a cut pattern cannot be turned in.'] : [],
    });
    return;
  }
  // A tube: a wall that stands on its own round a floor plan, such as a tower.
  const outside = shapePath(shapeOf(p), p.width_mm, p.depth_mm ?? p.width_mm);
  const probe = develop(outside, d.t);
  const at = { x: probe.sides.front, y: p.height_mm / 2 };
  const holes = (p.holes ?? []).map((h) => openingPath(h, at));
  wallStrip(d, { id, name: p.name, outside, height: p.height_mm, edge, perBox, holes });
  if (covered) {
    const windows = holes.map((h) => turnedWindow(h));
    const wrapOutside = offsetPath(outside, d.c / 2);
    const lap = 12;
    const round1 = develop(wrapOutside, 0);
    const length = round1.length;
    const plain = stripPath(length, p.height_mm, edge, round1.corners).points;
    d.part({
      id: `${id}-covering`,
      name: `${p.name} covering`,
      group: 'covering',
      material: d.coveringLabel,
      thicknessMm: d.c,
      perBox,
      outline: closedPath([
        ...plain,
        { x: -lap, y: p.height_mm - (edge ? edge.depth_mm : 0) - 1 },
        { x: -lap, y: 1 },
      ].filter((q, i, all) => !(i > 0 && q.x === all[i - 1].x && q.y === all[i - 1].y))),
      holes: windows.flatMap((w) => w.holes),
      slits: windows.flatMap((w) => w.slits),
      labels: [{ text: `${p.name} covering`, at: { x: length / 2, y: p.height_mm / 2 } }],
      notes: [`Goes round once and laps ${lap} mm.`, ...(edge ? ['Cut flush with the pattern, so match the covering to a printed or edge-coloured board.'] : ['Flush at both ends.'])],
      bleedMm: d.coveringBleed,
    });
  }
}
