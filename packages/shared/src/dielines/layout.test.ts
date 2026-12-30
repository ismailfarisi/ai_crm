import { describe, expect, it } from 'vitest';
import { LayoutError, layOutOnRoll, layOutOnSheets, type CutLayout, type LayoutPiece } from './layout';

const options = { marginMm: 10, gapMm: 3, allowRotation: true };

const cutOf = (layouts: CutLayout[]) => {
  const got: Record<string, number> = {};
  for (const l of layouts) for (const p of l.placed) got[p.id] = (got[p.id] ?? 0) + l.count;
  return got;
};

/** Every piece inside the sheet's margin, and no two closer than the knife needs. */
function expectCuttable(layouts: CutLayout[], margin: { x: number; y: number }, gap = 3) {
  for (const l of layouts) {
    for (const p of l.placed) {
      expect(p.x).toBeGreaterThanOrEqual(margin.x - 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(margin.y - 1e-6);
      expect(p.x + p.widthMm).toBeLessThanOrEqual(l.widthMm - margin.x + 1e-6);
      expect(p.y + p.heightMm).toBeLessThanOrEqual(l.heightMm - margin.y + 1e-6);
    }
    l.placed.forEach((a, i) =>
      l.placed.slice(i + 1).forEach((b) => {
        const apart = Math.max(b.x - a.x - a.widthMm, a.x - b.x - b.widthMm, b.y - a.y - a.heightMm, a.y - b.y - b.heightMm);
        expect(apart, `${a.id} and ${b.id}`).toBeGreaterThanOrEqual(gap - 1e-6);
      }),
    );
  }
}

describe('laying pieces out on sheets', () => {
  it('fills a sheet as a person would by hand', () => {
    // 680 x 980 usable: 200 + 3 goes 3 across and 4 down.
    const layouts = layOutOnSheets([{ id: 'a', widthMm: 200, heightMm: 240, needed: 24 }], { widthMm: 700, heightMm: 1000 }, options);
    expect(layouts.reduce((n, l) => n + l.count, 0)).toBe(2);
    expect(layouts[0].placed).toHaveLength(12);
  });

  it('cuts exactly what is asked, inside the sheet and without overlaps, for many mixes', () => {
    let seed = 7;
    const rnd = (from: number, to: number) => {
      seed = (seed * 48271) % 2147483647;
      return from + (seed % (to - from + 1));
    };
    for (let round = 0; round < 60; round++) {
      const pieces: LayoutPiece[] = Array.from({ length: rnd(1, 5) }, (_, i) => ({ id: `p${i}`, widthMm: rnd(30, 600), heightMm: rnd(30, 600), needed: rnd(1, 140) }));
      const layouts = layOutOnSheets(pieces, { widthMm: 700, heightMm: 1000 }, options);
      expectCuttable(layouts, { x: 10, y: 10 });
      expect(cutOf(layouts)).toEqual(Object.fromEntries(pieces.map((p) => [p.id, p.needed])));
      const need = pieces.reduce((s, p) => s + p.widthMm * p.heightMm * p.needed, 0);
      expect(layouts.reduce((n, l) => n + l.count, 0)).toBeGreaterThanOrEqual(Math.ceil(need / 700_000));
    }
  });

  it('never needs more sheets than cutting each piece on its own', () => {
    const pieces = [
      { id: 'big', widthMm: 500, heightMm: 600, needed: 10 },
      { id: 'small', widthMm: 150, heightMm: 300, needed: 30 },
    ];
    const sheet = { widthMm: 700, heightMm: 1000 };
    const sheets = (l: CutLayout[]) => l.reduce((n, x) => n + x.count, 0);
    const alone = pieces.reduce((n, p) => n + sheets(layOutOnSheets([p], sheet, options)), 0);
    // The small ones fit beside the big ones, so nothing extra is bought for them.
    expect(sheets(layOutOnSheets(pieces, sheet, options))).toBeLessThan(alone);
  });

  it('does not turn a piece when the grain fixes it', () => {
    const piece = { id: 'long', widthMm: 900, heightMm: 100, needed: 1 };
    expect(layOutOnSheets([piece], { widthMm: 700, heightMm: 1000 }, options)[0].placed[0]).toMatchObject({ widthMm: 100, heightMm: 900 });
    expect(() => layOutOnSheets([piece], { widthMm: 700, heightMm: 1000 }, { ...options, allowRotation: false })).toThrow(LayoutError);
  });

  it('says which piece is too big', () => {
    expect(() => layOutOnSheets([{ id: 'Lid board', widthMm: 800, heightMm: 990, needed: 1 }], { widthMm: 700, heightMm: 1000 }, options)).toThrow(
      'Lid board is 800 x 990 mm, too big for a 700 x 1000 mm sheet.',
    );
  });
});

describe('laying pieces out on a roll', () => {
  it('counts the length of the rows', () => {
    // 1380 / 453 is 3 across; 9 pieces are 3 rows of 303 mm.
    const layouts = layOutOnRoll([{ id: 'cover', widthMm: 450, heightMm: 300, needed: 9 }], 1400, { ...options, allowRotation: false });
    expect(layouts.reduce((s, l) => s + l.count * l.heightMm, 0)).toBeCloseTo(909, 6);
  });

  it('cuts exactly what is asked across the width', () => {
    const pieces = [
      { id: 'case', widthMm: 640, heightMm: 460, needed: 17 },
      { id: 'tray', widthMm: 380, heightMm: 300, needed: 17 },
      { id: 'tab', widthMm: 60, heightMm: 40, needed: 51 },
    ];
    const layouts = layOutOnRoll(pieces, 1370, options);
    expect(cutOf(layouts)).toEqual({ case: 17, tray: 17, tab: 51 });
    expectCuttable(layouts, { x: 10, y: 0 });
  });

  it('refuses a piece wider than the roll', () => {
    expect(() => layOutOnRoll([{ id: 'Case covering', widthMm: 1500, heightMm: 1450, needed: 1 }], 1400, options)).toThrow('too big for a 1400 mm roll');
  });
});
