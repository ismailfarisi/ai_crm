import { describe, expect, it } from 'vitest';
import { RSC_CARTON_TEMPLATE } from '../costing/templates/starters/packaging';
import { buildDieline } from './build';
import { dielineDxf } from './dxf';
import { DIELINE_EXAMPLES } from './examples';
import { dielineSpecFromCosting, dielineSpecFromRfqItem } from './from-costing';
import { boundsOf, clearanceInside, edgeLength, edgesOf, flatten, offsetPath, selfIntersects, signedArea, type Path } from './geometry';
import { dielinePdf } from './pdf';
import { dielineBlanks, dielineFilename } from './records';
import { DRAFT_NOTE } from './sheet';
import { shapePath } from './shapes';
import { dielineSpecSchema, type DielineSpec } from './spec';
import { dielineSvg } from './svg';
import type { DielineDrawing, DielinePart } from './types';

const example = (key: string): DielineSpec => {
  const found = DIELINE_EXAMPLES.find((e) => e.key === key);
  if (!found) throw new Error(`no example ${key}`);
  return found.spec;
};
const part = (d: DielineDrawing, id: string): DielinePart => {
  const found = d.parts.find((p) => p.id === id);
  if (!found) throw new Error(`no part ${id} in ${d.parts.map((p) => p.id).join(', ')}`);
  return found;
};
const failures = (d: DielineDrawing) => d.checks.filter((c) => c.status === 'fail').map((c) => c.message);
const perimeter = (p: Path) => edgesOf(p).reduce((s, e) => s + edgeLength(e), 0);
const box = (over: Partial<DielineSpec>): DielineSpec => ({ title: 'Box', style: 'rigid_lid_and_base', length_mm: 200, width_mm: 100, height_mm: 60, sizes_are: 'inside', ...over });

describe('every example', () => {
  for (const { key, spec } of DIELINE_EXAMPLES) {
    it(`${key} is drawn, folds up and passes its checks`, () => {
      const d = buildDieline(dielineSpecSchema.parse(spec));
      expect(failures(d)).toEqual([]);
      expect(d.ok).toBe(true);
      for (const p of d.parts) {
        expect(p.outline.closed).toBe(true);
        expect(signedArea(p.outline)).toBeGreaterThan(0);
        expect(selfIntersects(p.outline)).toBe(false);
        for (const h of p.holes) expect(clearanceInside(h, p.outline)).toBeGreaterThan(0);
        const b = boundsOf(p.outline);
        expect([b.minX, b.minY]).toEqual([expect.closeTo(0, 6), expect.closeTo(0, 6)]);
      }
    });
  }
});

describe('sizes worked out by hand', () => {
  it('tuck end carton: panels are the inside plus one board, 15 mm glue flap', () => {
    const p = part(buildDieline(box({ style: 'tuck_end', length_mm: 80, width_mm: 40, height_mm: 120, board_thickness_mm: 0.5 })), 'carton');
    // 80.5 + 40.5 + 80.5 + 40 (the panel under the seam is half a millimetre short) + 15
    expect(p.blankWidthMm).toBe(256.5);
    // 121 walls, a 40 mm lid and a 20 mm tuck at each end
    expect(p.blankHeightMm).toBe(241);
  });

  it('a rigid box blank is what the costing template buys board for', () => {
    const d = buildDieline(box({ width_mm: 150, covering: 'printed_paper', board_thickness_mm: 2 }));
    expect([part(d, 'base-board').blankWidthMm, part(d, 'base-board').blankHeightMm]).toEqual([200 + 2 * 60 + 4 * 2, 150 + 2 * 60 + 4 * 2]);
    // The template allows 6 boards for the lid. The drawing adds the covering's own thickness.
    expect(part(d, 'lid-board').blankWidthMm - (200 + 2 * 25 + 6 * 2)).toBeCloseTo(2.3, 1);
  });

  it('a covering reaches round the board by its turn-in', () => {
    const d = buildDieline(box({ covering: 'pu_leather', board_thickness_mm: 2, turn_in_mm: 18 }));
    const extra = part(d, 'base-covering').blankWidthMm - part(d, 'base-board').blankWidthMm;
    // 18 mm turned in at each end, and half its own thickness on each side.
    expect(extra).toBe(2 * 18 + 1);
  });

  it('the wall of a round box is pi times the middle of its board', () => {
    const d = buildDieline(box({ style: 'rigid_shoulder', footprint: 'round', length_mm: 90, width_mm: 90, height_mm: 130, sizes_are: 'outside', board_thickness_mm: 1.5, covering: 'printed_paper' }));
    // 90 closed, less 0.2 covering on each side, less half a board on each side.
    expect(part(d, 'base-wall').blankWidthMm).toBeCloseTo(Math.PI * (90 - 0.4 - 1.5), 1);
    expect(d.outsideMm).toEqual({ length: 90, width: 90, height: 130 });
  });

  it('the ring of a shoulder box holds the lid up at the gap that shows', () => {
    for (const footprint of ['rectangle', 'oval', 'round'] as const) {
      for (const covering of ['none', 'printed_paper', 'pu_leather'] as const) {
        const d = buildDieline(box({ style: 'rigid_shoulder', footprint, length_mm: 200, width_mm: 200, height_mm: 60, covering, reveal_mm: 5, lid_height_mm: 21 }));
        expect(failures(d)).toEqual([]);
        // From the floor of the base to the ceiling of the lid, less the covering turned over the ring's top.
        const skin = covering === 'none' ? 0 : part(d, 'collar-covering').thicknessMm;
        expect(part(d, 'collar').blankHeightMm + skin, `${footprint} ${covering}`).toBeCloseTo(60, 1);
      }
    }
  });

  it('with no gap to show, the lid rests on the base and the ring stops short', () => {
    const d = buildDieline(box({ style: 'rigid_shoulder', height_mm: 60, reveal_mm: 0, lid_height_mm: 21 }));
    expect(failures(d)).toEqual([]);
    expect(part(d, 'collar').blankHeightMm).toBe(39 + 15);
  });

  it('a wall is as long as the shape it stands round', () => {
    for (const footprint of ['oval', 'hexagon', 'heart', 'star', 'octagon', 'arch'] as const) {
      const d = buildDieline(box({ footprint, length_mm: 220, width_mm: 200, covering: 'none', board_thickness_mm: 2 }));
      expect(failures(d)).toEqual([]);
      const inside = shapePath({ kind: footprint }, 220, 200);
      const middle = perimeter(offsetPath(inside, 1));
      const outer = perimeter(offsetPath(inside, 2));
      const wall = part(d, 'base-wall').blankWidthMm;
      // Curves are measured on the middle of the board and straights on its outside.
      expect(wall).toBeGreaterThan(middle - 0.5);
      if (footprint !== 'heart' && footprint !== 'star') expect(wall).toBeLessThan(outer + 0.5);
    }
  });

  it('allows for the corners of a star that point inwards', () => {
    const d = buildDieline(box({ footprint: 'star', length_mm: 220, width_mm: 220, covering: 'none', board_thickness_mm: 2 }));
    const outer = perimeter(offsetPath(shapePath({ kind: 'star' }, 220, 220), 2));
    const points = shapePath({ kind: 'star' }, 220, 220).points;
    // How far each inward corner turns, from the outline itself.
    const turns = points.map((p, i) => {
      const a = points[(i + points.length - 1) % points.length];
      const b = points[(i + 1) % points.length];
      const t = Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x);
      return Math.atan2(Math.sin(t), Math.cos(t));
    });
    const inward = turns.filter((t) => t < -0.1);
    expect(inward).toHaveLength(8);
    // The board hinges on its inner face there: two boards' thickness times the tangent of half the turn, on both sides.
    const extra = inward.reduce((s, t) => s + 2 * 2 * Math.tan(-t / 2), 0);
    expect(part(d, 'base-wall').blankWidthMm).toBeCloseTo(outer + extra, 1);
  });

  it('works an outside size back to the same box', () => {
    for (const style of ['tuck_end', 'folding_tray', 'mailer', 'shipping_carton', 'rigid_lid_and_base', 'rigid_shoulder', 'rigid_magnetic', 'rigid_drawer'] as const) {
      const d = buildDieline(box({ style, length_mm: 240, width_mm: 180, height_mm: 90, sizes_are: 'outside' }));
      expect(failures(d), style).toEqual([]);
      const o = d.outsideMm as { length: number; width: number; height: number };
      for (const [got, want] of [[o.length, 240], [o.width, 180], [o.height, 90]]) expect(Math.abs(got - want), style).toBeLessThan(0.05);
    }
  });

  it('turns a groove round where the wall bends inwards', () => {
    const notes = part(buildDieline(example('heart')), 'base-wall').notes.join(' ');
    expect(notes).toMatch(/Folds the other way at .* mm from the left end/);
    expect(part(buildDieline(example('octagon')), 'base-wall').notes.join(' ')).not.toMatch(/other way/);
  });
});

describe('bleed', () => {
  it('runs the same distance outside every printed piece', () => {
    for (const { spec } of DIELINE_EXAMPLES) {
      for (const p of buildDieline(spec).parts) {
        for (const b of p.bleed) {
          const want = p.material.includes('corrugated') ? 8 : 3;
          expect(Math.abs(clearanceInside(p.outline, b) - want), `${spec.title}: ${p.name}`).toBeLessThan(0.05);
        }
      }
    }
  });
});

describe('what it refuses', () => {
  const refused = (spec: DielineSpec): string => {
    const d = buildDieline(spec);
    expect(d.ok).toBe(false);
    return failures(d).join(' ');
  };

  it('asks for a missing size instead of assuming one', () => {
    const d = buildDieline(box({ height_mm: null }));
    expect(d.parts).toEqual([]);
    expect(refused(box({ height_mm: null }))).toBe('What is the height of "Box", in mm?');
    expect(refused(box({ footprint: 'round', length_mm: null, width_mm: null }))).toContain('length and width');
  });
  it('a pocket that runs off its insert, or into another', () => {
    expect(refused(box({ insert: { kind: 'foam', pockets: [{ shape: 'round', width_mm: 98, height_mm: 98 }] } }))).toMatch(/from the edge of the insert|does not fit/);
    expect(
      refused(
        box({
          insert: {
            kind: 'foam',
            pockets: [
              { shape: 'round', width_mm: 50, height_mm: 50, from_centre_x_mm: -20, label: 'cup' },
              { shape: 'round', width_mm: 50, height_mm: 50, from_centre_x_mm: 20, label: 'jar' },
            ],
          },
        }),
      ),
    ).toContain('The cup and jar overlap.');
  });
  it('a window too close to the edge of its panel', () => {
    expect(refused(box({ cutouts: [{ on: 'lid', shape: 'rectangle', width_mm: 205, height_mm: 60 }] }))).toMatch(/leaves only/);
  });
  it('a shape its style cannot be', () => {
    expect(refused(box({ style: 'rigid_drawer', footprint: 'heart' }))).toContain('always rectangular');
    expect(refused(box({ style: 'folding_tray', footprint: 'star', width_mm: 200 }))).toContain('inward corners');
  });
  it('an outline that crosses itself', () => {
    const outline = [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ];
    expect(refused(box({ footprint: 'polygon', footprint_outline: outline }))).not.toBe('');
  });
  it('a composed shape that does not close, or that nothing proves', () => {
    const pyramid = example('pyramid');
    const steep = { ...pyramid, panels: pyramid.panels?.map((p) => (p.joined_to ? { ...p, fold_degrees: 90 } : p)) };
    expect(refused(steep)).toMatch(/should meet when it is folded, but stay/);
    expect(refused({ ...pyramid, panels_meet: [] })).toContain('it cannot be checked');
    expect(refused({ ...pyramid, height_mm: 120 })).toMatch(/but 120 x 80 x 80 mm was asked for/);
    expect(refused({ ...pyramid, panels: pyramid.panels?.map((p) => (p.id === 'side1' ? { ...p, joined_to: 'side2' } : p.id === 'side2' ? { ...p, joined_to: 'side1' } : p)) })).toMatch(/ring|not free/);
  });
});

describe('any size', () => {
  it('draws a sound box or says why not, and never throws', () => {
    // A fixed sequence, so a failure can be run again.
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const between = (a: number, b: number) => Math.round((a + rnd() * (b - a)) * 10) / 10;
    const styles = ['tuck_end', 'sleeve', 'folding_tray', 'mailer', 'shipping_carton', 'paper_bag', 'rigid_lid_and_base', 'rigid_shoulder', 'rigid_magnetic', 'rigid_drawer'] as const;
    const shapes = ['rectangle', 'rounded_rectangle', 'round', 'oval', 'hexagon', 'octagon', 'heart', 'arch', 'pointed_arch', 'star'] as const;
    let drawn = 0;
    for (let i = 0; i < 160; i++) {
      const style = styles[i % styles.length];
      const shaped = style === 'rigid_lid_and_base' || style === 'rigid_shoulder';
      const spec = box({
        style,
        length_mm: between(60, 420),
        width_mm: between(50, 300),
        height_mm: between(25, 260),
        footprint: shaped ? shapes[Math.floor(rnd() * shapes.length)] : null,
        covering: style.startsWith('rigid') ? (rnd() > 0.5 ? 'pu_leather' : 'printed_paper') : null,
        sizes_are: rnd() > 0.5 ? 'inside' : 'outside',
      });
      const d = buildDieline(spec);
      if (d.ok) {
        drawn++;
        for (const p of d.parts) expect(selfIntersects(p.outline), JSON.stringify(spec)).toBe(false);
      } else {
        expect(failures(d).length, JSON.stringify(spec)).toBeGreaterThan(0);
      }
    }
    expect(drawn).toBeGreaterThan(120);
  }, 60_000);
});

/* ------------------------------------------------------------------ *
 * Files
 * ------------------------------------------------------------------ */

const dxfPairs = (file: string) => {
  const rows = file.split('\r\n');
  return Array.from({ length: Math.floor(rows.length / 2) }, (_, i) => [Number(rows[2 * i]), rows[2 * i + 1]] as const);
};
/** The closed polylines of one layer, as their points. */
function polylines(file: string, layer: string): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let points: { x: number; y: number }[] | null = null;
  let type = '';
  for (const [code, value] of dxfPairs(file)) {
    if (code === 0) {
      type = value;
      points = null;
    } else if (code === 8 && type === 'LWPOLYLINE' && value === layer) out.push((points = []));
    else if (code === 10 && points) points.push({ x: Number(value), y: 0 });
    else if (code === 20 && points) points[points.length - 1].y = Number(value);
  }
  return out;
}
const span = (ps: { x: number; y: number }[]) => [Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x)), Math.max(...ps.map((p) => p.y)) - Math.min(...ps.map((p) => p.y))];

const asText = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

describe('the files', () => {
  const drawing = buildDieline(example('mailer'));
  const mailer = part(drawing, 'mailer');

  it('the CAD file is in millimetres at full size, with a square to prove it', () => {
    const file = dielineDxf(drawing);
    const pairs = dxfPairs(file);
    const units = pairs.findIndex(([, v]) => v === '$INSUNITS');
    expect(pairs[units + 1]).toEqual([70, '4']);
    const widest = polylines(file, 'CUT').map(span).sort((a, b) => b[0] - a[0])[0];
    expect(widest[0]).toBeCloseTo(mailer.blankWidthMm, 1);
    expect(widest[1]).toBeCloseTo(mailer.blankHeightMm, 1);
    expect(span(polylines(file, 'NOTES')[0])).toEqual([100, 100]);
    expect(file).toContain(DRAFT_NOTE);
    expect(dielineDxf(drawing, 'approved')).not.toContain(DRAFT_NOTE);
  });

  it('the PDF page is cut to the piece at 100%', () => {
    const file = asText(dielinePdf(drawing));
    const trim = [...file.matchAll(/\/TrimBox \[([\d. -]+)\]/g)].map((m) => m[1].split(' ').map((v) => (Number(v) * 25.4) / 72));
    expect(trim).toHaveLength(drawing.parts.length);
    expect(trim[0][2] - trim[0][0]).toBeCloseTo(mailer.blankWidthMm, 2);
    expect(trim[0][3] - trim[0][1]).toBeCloseTo(mailer.blankHeightMm, 2);
    expect(file).toContain('/Separation /CUT');
    expect(file).toContain(DRAFT_NOTE);
    // The cross-reference table points at the objects it says it does.
    const start = Number(/startxref\n(\d+)/.exec(file)?.[1]);
    expect(file.slice(start, start + 4)).toBe('xref');
    const rows = file.slice(start).match(/^\d{10} 00000 n /gm) ?? [];
    rows.forEach((row, i) => expect(file.slice(Number(row.slice(0, 10))).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });

  it('text from a request cannot break the files', () => {
    const nasty = buildDieline({ ...example('card'), title: 'A) Tj <script>"x"&\\ صندوق' });
    const svg = dielineSvg(nasty);
    expect(svg).not.toContain('<script>');
    expect(asText(dielinePdf(nasty))).toContain('A\\) Tj <script>');
    expect(dielineDxf({ ...nasty, title: 'one\r\n0\r\nEOF' }).match(/^EOF$/gm)).toHaveLength(1);
  });

  it('names a draft as a draft', () => {
    expect(dielineFilename({ number: 'DL-0004', title: 'Oval box / "collar"', status: 'DRAFT', revision: 2 }, 'dxf')).toBe('DL-0004-oval-box-collar-r2-DRAFT.dxf');
    expect(dielineFilename({ number: 'DL-0004', title: 'صندوق', status: 'APPROVED', revision: 2 }, 'pdf')).toBe('DL-0004-r2-approved.pdf');
  });

  it('lists what the board is bought by', () => {
    const blanks = dielineBlanks(buildDieline(box({ width_mm: 150, covering: 'printed_paper' })));
    const base = blanks.find((b) => b.partId === 'base-board');
    // 328 x 278 on 1000 x 700, 10 mm margin and 3 mm between: two rows of three, or three rows of two when turned.
    expect(base).toMatchObject({ widthMm: 328, heightMm: 278, perSheet: 6 });
  });
});

describe('from a costed line', () => {
  it('draws the box the price is for', () => {
    const spec = dielineSpecFromCosting('rigid-box', { length_mm: 200, width_mm: 150, height_mm: 100, board_thickness_mm: 2, turn_in_mm: 15, finish: 'matt' }, 'Gift box');
    const d = buildDieline(spec as DielineSpec);
    expect(failures(d)).toEqual([]);
    // The template's own formulas for the base, and a lid three tenths of the height.
    expect(part(d, 'base-board').blankWidthMm).toBe(200 + 200 + 8);
    expect(spec?.lid_height_mm).toBe(30);
  });

  it('covers the carton, bag, card, tube, mailer and handmade templates', () => {
    const cases: [string, Record<string, number | string | boolean>][] = [
      ['rsc-carton', { length_mm: 400, width_mm: 300, height_mm: 300, board: 'single wall' }],
      ['paper-bag', { width_mm: 250, gusset_mm: 100, height_mm: 300, paper: 'art paper 210gsm' }],
      ['folded-card', { folded_w_mm: 88, folded_h_mm: 124, fold: 'side' }],
      ['rigid-cylinder', { diameter_mm: 72, height_mm: 128, lid_height_mm: 40, collar: true, collar_height_mm: 8, wall_mm: 1.5 }],
      ['eflute-mailer', { length_mm: 192, width_mm: 146, height_mm: 79 }],
      ['handmade-rigid-box', { length_mm: 300, width_mm: 220, height_mm: 80, covering: 'PU leather', closure: 'magnetic', insert: 'foam', insert_depth_mm: 40 }],
    ];
    for (const [key, params] of cases) {
      const d = buildDieline(dielineSpecFromCosting(key, params, key) as DielineSpec);
      expect(failures(d), key).toEqual([]);
    }
    const handmade = buildDieline(dielineSpecFromCosting(...(cases[5] as [string, never]), 'box') as DielineSpec);
    expect(handmade.outsideMm).toEqual({ length: 300, width: 220, height: 80 });
    expect(RSC_CARTON_TEMPLATE.id).toBe('rsc-carton');
  });

  it('draws a double wall carton from its own thickness', () => {
    const spec = dielineSpecFromCosting('rsc-carton', { length_mm: 300, width_mm: 200, height_mm: 200, board: 'double wall' }, 'Carton');
    expect(spec?.board_thickness_mm).toBe(7);
    expect(failures(buildDieline(spec as DielineSpec))).toEqual([]);
  });

  it('has nothing to draw for goods that are not cut from a blank', () => {
    for (const key of ['label-run', 'fabric-bag', 'bought-in-item', 'sheet-metal-part']) expect(dielineSpecFromCosting(key, {}, 'x')).toBeNull();
  });

  it('asks for the size a request left out', () => {
    const spec = dielineSpecFromRfqItem({ kind: 'rigid_box', description: 'Watch box', quantity: 50, length_mm: 120, width_mm: 120 });
    expect(spec).toMatchObject({ style: expect.stringContaining('rigid'), length_mm: 120, height_mm: null });
    expect(failures(buildDieline(spec as DielineSpec))[0]).toBe('What is the height of "Watch box", in mm?');
  });
});

it('flattens a circle to its own size', () => {
  const b = boundsOf(shapePath({ kind: 'round' }, 50, 50));
  expect(b.maxX - b.minX).toBeCloseTo(50, 6);
  expect(flatten(shapePath({ kind: 'round' }, 50, 50)).length).toBeGreaterThan(20);
});
