/**
 * Laying a job's pieces out on the sheets or the roll they are cut from.
 *
 * Every cut goes right across what is left, as a guillotine makes it, so a
 * layout given here can really be cut. The search is greedy: fill one sheet as
 * well as possible, repeat it for as long as the pieces last, then plan the
 * next. It can miss a slightly better plan, but every plan it gives can be cut
 * exactly as drawn, so the sheets it counts are enough.
 */

export interface LayoutPiece {
  id: string;
  widthMm: number;
  heightMm: number;
  /** How many the whole job needs. */
  needed: number;
}

export interface PlacedPiece {
  id: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
}

export interface CutLayout {
  /** How many sheets, or lengths of roll, are cut this way. */
  count: number;
  widthMm: number;
  heightMm: number;
  placed: PlacedPiece[];
}

export interface LayoutOptions {
  /** Edge of the sheet that cannot be used, on all four sides; on a roll, both edges. */
  marginMm: number;
  /** Left between two pieces for the knife. */
  gapMm: number;
  /** False when the grain or a pattern fixes which way round a piece goes. */
  allowRotation: boolean;
}

export class LayoutError extends Error {}

interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Turn = { id: string; w: number; h: number };
type Left = Map<string, number>;

const EPS = 1e-6;
/** Beyond this many different layouts something is wrong with the request, not the search. */
const MAX_LAYOUTS = 400;

const turnsOf = (p: LayoutPiece, allowRotation: boolean): Turn[] => {
  const as = { id: p.id, w: p.widthMm, h: p.heightMm };
  return allowRotation && Math.abs(p.widthMm - p.heightMm) > EPS ? [as, { id: p.id, w: p.heightMm, h: p.widthMm }] : [as];
};

const fits = (size: number, room: number, gap: number) => Math.floor((room + gap + EPS) / (size + gap));

/** A block of equal pieces in the corner of a room, then the two strips left beside it. */
function placeBlock(room: Room, turn: Turn, across: number, down: number, gap: number, tallStrip: boolean): { placed: PlacedPiece[]; rest: Room[] } {
  const placed: PlacedPiece[] = [];
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      placed.push({ id: turn.id, x: room.x + i * (turn.w + gap), y: room.y + j * (turn.h + gap), widthMm: turn.w, heightMm: turn.h });
    }
  }
  const w = across * (turn.w + gap);
  const h = down * (turn.h + gap);
  const rest: Room[] = tallStrip
    ? [
        { x: room.x + w, y: room.y, w: room.w - w, h: room.h },
        { x: room.x, y: room.y + h, w: w - gap, h: room.h - h },
      ]
    : [
        { x: room.x + w, y: room.y, w: room.w - w, h: h - gap },
        { x: room.x, y: room.y + h, w: room.w, h: room.h - h },
      ];
  return { placed, rest: rest.filter((r) => r.w > 0 && r.h > 0) };
}

const areaOf = (placed: PlacedPiece[]) => placed.reduce((s, p) => s + p.widthMm * p.heightMm, 0);

/** Fill a room, trying every piece as the first block for `depth` levels and the best single one below that. */
function fill(room: Room, turns: Turn[], left: Left, gap: number, depth: number): PlacedPiece[] {
  const options: { turn: Turn; across: number; down: number; area: number }[] = [];
  for (const turn of turns) {
    const have = left.get(turn.id) ?? 0;
    const across = Math.min(fits(turn.w, room.w, gap), have);
    if (across < 1) continue;
    const down = Math.min(fits(turn.h, room.h, gap), Math.floor(have / across));
    if (down < 1) continue;
    options.push({ turn, across, down, area: across * down * turn.w * turn.h });
  }
  if (!options.length) return [];
  options.sort((a, b) => b.area - a.area || b.turn.w * b.turn.h - a.turn.w * a.turn.h);
  let best: PlacedPiece[] = [];
  let bestArea = -1;
  for (const o of depth > 0 ? options.slice(0, 8) : options.slice(0, 1)) {
    for (const tall of [true, false]) {
      const { placed, rest } = placeBlock(room, o.turn, o.across, o.down, gap, tall);
      const after = new Map(left);
      after.set(o.turn.id, (after.get(o.turn.id) ?? 0) - placed.length);
      const all = [...placed];
      for (const r of rest.sort((a, b) => b.w * b.h - a.w * a.h)) {
        const more = fill(r, turns, after, gap, depth - 1);
        for (const p of more) after.set(p.id, (after.get(p.id) ?? 0) - 1);
        all.push(...more);
      }
      const area = areaOf(all);
      if (area > bestArea + EPS) {
        best = all;
        bestArea = area;
      }
    }
  }
  return best;
}

const countOf = (placed: PlacedPiece[]): Left => {
  const counts: Left = new Map();
  for (const p of placed) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
  return counts;
};

/** How often a layout can be repeated before one of its pieces runs out. */
const repeats = (counts: Left, left: Left) => Math.max(1, Math.min(...[...counts].map(([id, n]) => Math.floor((left.get(id) ?? 0) / n))));

function run(pieces: LayoutPiece[], next: (left: Left, turns: Turn[]) => Omit<CutLayout, 'count'>, allowRotation: boolean): CutLayout[] {
  const left: Left = new Map(pieces.map((p) => [p.id, p.needed]));
  const turns = pieces.flatMap((p) => turnsOf(p, allowRotation));
  const out: CutLayout[] = [];
  while ([...left.values()].some((n) => n > 0)) {
    if (out.length >= MAX_LAYOUTS) throw new LayoutError('There are too many different pieces to lay out.');
    const layout = next(left, turns.filter((t) => (left.get(t.id) ?? 0) > 0));
    const counts = countOf(layout.placed);
    const count = repeats(counts, left);
    for (const [id, n] of counts) left.set(id, (left.get(id) ?? 0) - n * count);
    out.push({ ...layout, count });
  }
  return out;
}

const cannotFit = (p: LayoutPiece, on: string) =>
  new LayoutError(`${p.id} is ${Math.round(p.widthMm)} x ${Math.round(p.heightMm)} mm, too big for ${on}.`);

/** The sheets a job takes. Pieces of different kinds share a sheet when that saves one. */
export function layOutOnSheets(pieces: LayoutPiece[], sheet: { widthMm: number; heightMm: number }, options: LayoutOptions): CutLayout[] {
  const wanted = pieces.filter((p) => p.needed > 0);
  const { marginMm: m, gapMm: gap, allowRotation } = options;
  const room: Room = { x: m, y: m, w: sheet.widthMm - 2 * m, h: sheet.heightMm - 2 * m };
  for (const p of wanted) {
    if (!turnsOf(p, allowRotation).some((t) => t.w <= room.w + EPS && t.h <= room.h + EPS)) {
      throw cannotFit(p, `a ${sheet.widthMm} x ${sheet.heightMm} mm sheet`);
    }
  }
  const plan = (set: LayoutPiece[]) =>
    run(set, (left, turns) => ({ widthMm: sheet.widthMm, heightMm: sheet.heightMm, placed: fill(room, turns, left, gap, 2) }), allowRotation);
  const total = (layouts: CutLayout[]) => layouts.reduce((s, l) => s + l.count, 0);
  const together = plan(wanted);
  if (wanted.length < 2) return together;
  const apart = wanted.flatMap((p) => plan([p]));
  // Cut apart is simpler on the floor, so it wins a tie.
  return total(apart) <= total(together) ? apart : together;
}

/** The lengths of roll a job takes: rows right across it, each as long as its longest piece. */
export function layOutOnRoll(pieces: LayoutPiece[], rollWidthMm: number, options: LayoutOptions): CutLayout[] {
  const wanted = pieces.filter((p) => p.needed > 0);
  const { marginMm: m, gapMm: gap, allowRotation } = options;
  const usable = rollWidthMm - 2 * m;
  for (const p of wanted) {
    if (!turnsOf(p, allowRotation).some((t) => t.w <= usable + EPS)) throw cannotFit(p, `a ${rollWidthMm} mm roll`);
  }
  return run(
    wanted,
    (left, turns) => {
      let best: Omit<CutLayout, 'count'> | null = null;
      let bestShare = -1;
      for (const lead of turns) {
        const have = left.get(lead.id) ?? 0;
        const across = Math.min(fits(lead.w, usable, gap), have);
        if (across < 1) continue;
        const row: Room = { x: m, y: 0, w: usable, h: lead.h };
        const { placed, rest } = placeBlock(row, lead, across, 1, gap, true);
        const after = new Map(left);
        after.set(lead.id, have - across);
        const all = [...placed, ...rest.flatMap((r) => fill(r, turns, after, gap, 1))];
        const share = areaOf(all) / (rollWidthMm * (lead.h + gap));
        if (share > bestShare + EPS) {
          best = { widthMm: rollWidthMm, heightMm: lead.h + gap, placed: all };
          bestShare = share;
        }
      }
      if (!best) throw new LayoutError('Nothing fits across this roll.');
      return best;
    },
    allowRotation,
  );
}
