import { describe, expect, it } from 'vitest';
import { buildDieline } from './build';
import type { DielineSpec } from './spec';
import type { DielineDrawing } from './types';

const base: DielineSpec = { title: 'Box', style: 'rigid_hinged', length_mm: 200, width_mm: 150, height_mm: 80, sizes_are: 'outside', covering: 'pu_leather' };
const draw = (change: Partial<DielineSpec>) => {
  const d = buildDieline({ ...base, ...change });
  expect(d.checks.filter((c) => c.status === 'fail')).toEqual([]);
  return d;
};
const part = (d: DielineDrawing, id: string) => {
  const p = d.parts.find((x) => x.id === id);
  if (!p) throw new Error(`No ${id} in ${d.parts.map((x) => x.id).join(', ')}`);
  return { w: Math.round(p.blankWidthMm * 10) / 10, h: Math.round(p.blankHeightMm * 10) / 10, n: p.perBox, magnets: p.magnets.length, material: p.material };
};
const ids = (d: DielineDrawing) => d.parts.map((p) => p.id);

describe('a fold-flat magnetic box', () => {
  const d = draw({ style: 'rigid_collapsible' });
  it('has the case of a magnetic box and four loose walls instead of a tray', () => {
    const magnetic = draw({ style: 'rigid_magnetic' });
    for (const id of ['case-base', 'case-spine', 'case-lid', 'case-flap', 'case-covering']) expect(part(d, id)).toEqual(part(magnetic, id));
    expect(ids(d)).not.toContain('tray-board');
    expect(part(d, 'side-wall-board').n).toBe(2);
  });
  it('sets its side walls between the front and the back', () => {
    // 192 across the front; the sides fit inside two boards and two thicknesses of leather.
    expect(part(d, 'front-wall-board').w).toBe(192);
    expect(part(d, 'side-wall-board').w).toBeLessThan(150 - 2 * 2 - 2 * 1);
  });
  it('has magnets in the front wall and in the flap that meets it', () => {
    expect(part(d, 'front-wall-board').magnets).toBe(2);
    expect(part(d, 'case-flap').magnets).toBe(2);
    expect(part(d, 'back-wall-board').magnets).toBe(0);
  });
});

describe('a hinged-lid box', () => {
  it('is the size asked for, with lid and base meeting', () => {
    const d = draw({});
    expect(d.outsideMm).toEqual({ length: 200, width: 150, height: 80 });
    expect(ids(d)).toEqual(expect.arrayContaining(['base-board', 'lid-board', 'hinge-outside', 'hinge-inside']));
    expect(part(d, 'base-board').magnets).toBe(2);
    expect(ids(draw({}))).not.toContain('collar');
  });
  it('leaves the magnets out when it is not to have any', () => {
    expect(draw({ closure: 'none' }).parts.every((p) => p.magnets.length === 0)).toBe(true);
  });
  it('takes a collar, which stands higher than the base it is in', () => {
    const d = draw({ collar: true });
    const inBase = (part(d, 'base-board').w - 200 + 2) / 2;
    expect(part(d, 'collar').h).toBeGreaterThan(inBase);
    expect(ids(d)).toContain('collar-covering');
  });
  it('can have a curved floor, and says what that does to the hinge', () => {
    const d = draw({ footprint: 'oval', closure: 'none' });
    expect(part(d, 'hinge-outside').w).toBeLessThan(100);
    expect(d.assumptions.join(' ')).toContain('The back is curved');
  });
});

describe('linings', () => {
  it('covers only the floor unless asked to go further', () => {
    expect(ids(draw({ style: 'rigid_lid_and_base' })).filter((id) => id.includes('liner'))).toEqual(['floor-liner']);
    const floor = draw({ style: 'rigid_lid_and_base', lining: 'fabric', lining_covers: 'floor' });
    expect(ids(floor).filter((id) => id.includes('liner'))).toEqual(['floor-liner']);
    expect(part(floor, 'floor-liner').material).toContain('Velvet');
  });
  it('goes up the walls and into the lid, as long as the walls it covers', () => {
    const d = draw({ style: 'rigid_lid_and_base', lining: 'fabric', lining_covers: 'all' });
    expect(ids(d)).toEqual(expect.arrayContaining(['floor-liner', 'base-wall-liner', 'lid-liner', 'lid-wall-liner']));
    const inside = d.insideMm as { length: number; width: number; height: number };
    const round = 2 * (inside.length + inside.width);
    expect(part(d, 'base-wall-liner').w).toBeGreaterThanOrEqual(round);
    expect(part(d, 'base-wall-liner').w).toBeLessThan(round + 30);
    expect(part(d, 'base-wall-liner').h).toBeLessThanOrEqual(inside.height);
  });
  it('covers an insert, with enough to go into its pockets and a disc for each floor', () => {
    const insert = { kind: 'foam' as const, thickness_mm: 20, pockets: [{ shape: 'round' as const, width_mm: 50, height_mm: 50 }] };
    const bare = draw({ style: 'rigid_lid_and_base', insert });
    expect(ids(bare)).not.toContain('insert-covering');
    const d = draw({ style: 'rigid_lid_and_base', insert: { ...insert, covered_in: 'fabric' } });
    expect(part(d, 'insert-covering').w).toBeGreaterThan(part(d, 'insert').w + 20);
    expect(part(d, 'insert-pocket-1-floor')).toMatchObject({ w: 50, h: 50, n: 1 });
  });
});
