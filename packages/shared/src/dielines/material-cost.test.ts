import { describe, expect, it } from 'vitest';
import { costTemplate, calculatePriceBreaks } from '../costing/engine';
import { costQuickLine, quickCostSnapshot, type QuickCostInput } from '../costing/quick';
import { RIGID_BOX_TEMPLATE, SAMPLE_CATALOG } from '../costing/templates/rigid-box';
import type { CostingCatalog, Material } from '../costing/types';
import { stripLineCosts } from '../quotes/types';
import { buildDieline } from './build';
import { dielineSpecFromCosting } from './from-costing';
import { costDielineMaterials, costSetupFor, countedParts, stockNeeds, type DielineCostSetup, type PricedMaterial } from './material-cost';
import { costSetupFromTemplate, dielineForQuickCost, dielineMaterialSwap, missingDielineSwap, specAtLineSize, type CostableDieline } from './quote-material';
import type { DielineSpec } from './spec';

// Every price here is invented for the test.
const board: PricedMaterial = { id: 'board', name: 'Test board 2 mm', uom: 'SHEET', costPerUom: 10, sheetWidthMm: 700, sheetHeightMm: 1000, costConfirmedAt: '2026-01-01T00:00:00Z' };
const wrap: PricedMaterial = { id: 'wrap', name: 'Test wrap', uom: 'METRE', costPerUom: 4, sheetWidthMm: 1000 };
const lining: PricedMaterial = { id: 'lining', name: 'Test lining', uom: 'SHEET', costPerUom: 2, sheetWidthMm: 700, sheetHeightMm: 1000, costConfirmedAt: '2026-01-01T00:00:00Z' };
const glue: PricedMaterial = { id: 'glue', name: 'Test glue', uom: 'KG', costPerUom: 5 };
const magnet: PricedMaterial = { id: 'magnet', name: 'Test magnet', uom: 'EACH', costPerUom: 0.5 };
const materials = Object.fromEntries([board, wrap, lining, glue, magnet].map((m) => [m.id, m]));

const box: DielineSpec = { title: 'Box', style: 'rigid_lid_and_base', length_mm: 200, width_mm: 150, height_mm: 60, sizes_are: 'inside', covering: 'printed_paper' };

const stocked = (spec: DielineSpec, quantity: number, more: Partial<DielineCostSetup> = {}) => {
  const drawing = buildDieline(spec);
  const needs = stockNeeds(drawing);
  const setup = costSetupFor(spec, drawing);
  return {
    drawing,
    setup: {
      ...setup,
      quantity,
      stock: Object.fromEntries(needs.map((n, i) => [n.key, { materialId: n.group === 'board' || n.group === 'carton' ? 'board' : i === 1 ? 'wrap' : 'lining' }])),
      parts: setup.parts.map((p) => ({ ...p, materialId: p.key === 'glue' ? 'glue' : p.key === 'magnets' ? 'magnet' : 'wrap' })),
      ...more,
    },
  };
};

describe('what a die line takes in material', () => {
  it('costs one layer the way a person would work it out', () => {
    const card: DielineSpec = { title: 'Card', style: 'folded_card', width_mm: 97, height_mm: 194, fold: 'side' };
    const drawing = buildDieline(card);
    const [need] = stockNeeds(drawing);
    // 194 x 194 flat with 3 mm of bleed all round.
    expect(need.pieces).toMatchObject([{ widthMm: 200, heightMm: 200, perBox: 1 }]);
    const cost = costDielineMaterials(drawing, { quantity: 100, spoilagePct: 0.05, stock: { [need.key]: { materialId: 'board', setupUnits: 2 } }, parts: [] }, materials);
    // 3 across and 4 down is 12 a sheet; 105 pieces are 9 sheets, and 2 to set up.
    expect(cost).toMatchObject({ cutFor: 105, totalCost: 110, costPerBox: 1.1, complete: true, estimates: [] });
    expect(cost.lines[0].purchaseUnits).toBe(11);
    expect(cost.lines[0].usedPct).toBeCloseTo((100 * 194 * 194) / (11 * 700_000), 3);
    expect(cost.lines[0].working.join(' ')).toContain('11 sheets of 700 x 1000 mm at 10 = 110.00.');
  });

  it('adds up every layer and counted part of a rigid box', () => {
    const { drawing, setup } = stocked(box, 100);
    const cost = costDielineMaterials(drawing, setup, materials);
    expect(cost.complete).toBe(true);
    expect(cost.lines.map((l) => l.materialId)).toEqual(['board', 'wrap', 'lining', 'glue']);
    expect(cost.totalCost).toBeCloseTo(cost.lines.reduce((s, l) => s + l.cost, 0), 2);
    expect(cost.costPerBox).toBeCloseTo(cost.totalCost / 100, 4);
    // The two nobody confirmed.
    expect(cost.estimates).toEqual(['Test wrap', 'Test glue']);
    // What is bought covers what is cut.
    for (const line of cost.lines.filter((l) => l.usedPct !== null)) expect(line.usedPct).toBeGreaterThan(0.3);
    for (const line of cost.lines.filter((l) => l.usedPct !== null)) expect(line.usedPct).toBeLessThan(1);
  });

  it('takes less a box in a bigger run, and never less in all', () => {
    const totals = [1, 10, 100, 1000].map((q) => {
      const { drawing, setup } = stocked(box, q);
      return costDielineMaterials(drawing, setup, materials);
    });
    for (let i = 1; i < totals.length; i++) {
      expect(totals[i].totalCost).toBeGreaterThan(totals[i - 1].totalCost);
      expect(totals[i].costPerBox).toBeLessThanOrEqual(totals[i - 1].costPerBox);
    }
  });

  it.each([
    ['nothing chosen', undefined, 'Choose what it is cut from.'],
    ['a material that is gone', 'gone', 'Its material has been removed from the catalog.'],
    ['one sold by the piece', 'magnet', 'Test magnet is not bought by the sheet or off a roll, so pieces cannot be laid out on it.'],
    ['one with no price', 'free', 'Free board has no price in the catalog.'],
    ['a roll with no width', 'bare', 'Give Bare roll its roll width in the catalog.'],
    ['a sheet that is too small', 'tiny', /too big for a 100 x 100 mm sheet/],
  ])('says why there is no figure for %s, and never calls it complete', (_, materialId, words) => {
    const { drawing, setup } = stocked(box, 100);
    const [first] = stockNeeds(drawing);
    const stock = { ...setup.stock };
    if (materialId) stock[first.key] = { materialId };
    else delete stock[first.key];
    const more = {
      ...materials,
      free: { ...board, id: 'free', name: 'Free board', costPerUom: 0 },
      bare: { ...wrap, id: 'bare', name: 'Bare roll', sheetWidthMm: undefined },
      tiny: { ...board, id: 'tiny', name: 'Offcut', sheetWidthMm: 100, sheetHeightMm: 100 },
    };
    const cost = costDielineMaterials(drawing, { ...setup, stock }, more);
    expect(cost.complete).toBe(false);
    expect(cost.lines[0].problem).toMatch(words);
  });

  it('counts magnets, ribbon, tape and glue from the drawing', () => {
    const parts = (spec: DielineSpec) => Object.fromEntries(countedParts(spec, buildDieline(spec)).map((p) => [p.key, p.perBox]));
    expect(parts({ ...box, style: 'rigid_magnetic' }).magnets).toBeGreaterThanOrEqual(4);
    expect(parts({ ...box, style: 'rigid_drawer' }).ribbon).toBe(0.15);
    // Four corners, each as tall as the box.
    expect(parts({ ...box, style: 'rigid_collapsible' }).tape).toBeCloseTo(0.24, 6);
    expect(parts({ title: 'Mailer', style: 'mailer', length_mm: 200, width_mm: 150, height_mm: 60 })).toEqual({});
  });

  it('keeps what a person chose when the box changes, and lets go of parts it no longer has', () => {
    const magnetic: DielineSpec = { ...box, style: 'rigid_magnetic' };
    const saved = {
      ...costSetupFor(magnetic, buildDieline(magnetic)),
      parts: [
        { key: 'magnets', label: 'Magnets', perBox: 99, materialId: 'magnet' },
        { key: 'glue', label: 'Glue', perBox: 9, materialId: 'glue', leftOut: true },
        { key: 'extra-1', label: 'Tissue', perBox: 1, materialId: 'magnet' },
      ],
    };
    const again = costSetupFor(magnetic, buildDieline(magnetic), saved);
    expect(again.parts.find((p) => p.key === 'magnets')).toMatchObject({ materialId: 'magnet' });
    expect(again.parts.find((p) => p.key === 'magnets')?.perBox).toBeLessThan(99);
    const plain = costSetupFor(box, buildDieline(box), saved);
    expect(plain.parts.map((p) => p.key)).toEqual(['glue', 'extra-1']);
    expect(costDielineMaterials(buildDieline(box), plain, materials).lines.map((l) => l.key)).not.toContain('part:glue');
  });
});

/* ------------------------------------------------------------------ *
 * Into the quote line
 * ------------------------------------------------------------------ */

const PARAMS = { length_mm: 200, width_mm: 150, height_mm: 80, board_thickness_mm: 2 };
const catalog: CostingCatalog = { ...SAMPLE_CATALOG, materials: { ...SAMPLE_CATALOG.materials, lining: lining as Material } };
const drawnFrom = (parameters: Record<string, number>, change: Partial<DielineSpec> = {}): CostableDieline => {
  const spec = { ...(dielineSpecFromCosting('rigid-box', parameters, 'Box') as DielineSpec), ...change };
  const liner = stockNeeds(buildDieline(spec)).find((n) => n.key.includes('lining'))?.key as string;
  return { id: 'd1', number: 'DL-1', spec, costSetup: { stock: { [liner]: { materialId: 'lining' } } } };
};
const costed = (dieline: CostableDieline, parameters = PARAMS, quantity = 500) =>
  costTemplate(RIGID_BOX_TEMPLATE, catalog, parameters, quantity, { swapMaterials: dielineMaterialSwap(dieline, 'rigid-box', parameters, catalog.materials) });

describe('the die line’s material in a line costed from a template', () => {
  const plain = costTemplate(RIGID_BOX_TEMPLATE, catalog, PARAMS, 500);
  const measured = costed(drawnFrom(PARAMS));

  it('replaces the cut layers and leaves labour, machines, tooling and pricing alone', () => {
    expect(measured.dieline).toMatchObject({ used: true, problem: null, number: 'DL-1', redrawnAt: null });
    expect(measured.materials.map((m) => m.key)).not.toContain('board_base');
    expect(measured.materials.map((m) => m.key)).not.toContain('wrap_lid');
    for (const same of ['machineCost', 'laborCost', 'amortizedToolingCost', 'overheadPct', 'totalMinutes', 'operations', 'tooling'] as const) {
      expect(measured[same], same).toEqual(plain[same]);
    }
    expect(measured.materialCost).toBeCloseTo(measured.materials.reduce((s, m) => s + m.cost, 0), 1);
    expect(measured.totalCost).toBeCloseTo(measured.directCost * (1 + measured.overheadPct), 1);
    // The unit price is rounded up a little, so the margin is the template's or just over it.
    expect(measured.price.marginPct).toBeGreaterThanOrEqual(RIGID_BOX_TEMPLATE.pricing.rate);
    expect(measured.price.marginPct).toBeLessThan(RIGID_BOX_TEMPLATE.pricing.rate + 0.02);
  });

  it('keeps the template’s own glue when nobody has said which glue', () => {
    const own = plain.materials.find((m) => m.key === 'glue');
    expect(measured.materials.find((m) => m.key === 'glue')).toEqual(own);
  });

  it('gives the same material as the die line’s own page', () => {
    const d = drawnFrom(PARAMS);
    const setup = costSetupFromTemplate('rigid-box', d.spec, 500, RIGID_BOX_TEMPLATE.materials, catalog.materials) as DielineCostSetup;
    const page = costDielineMaterials(buildDieline(d.spec), { ...setup, stock: { ...setup.stock, ...d.costSetup?.stock }, parts: [] }, catalog.materials);
    expect(page.complete).toBe(true);
    const fromDieline = measured.materials.filter((m) => m.key.startsWith('dieline_'));
    expect(fromDieline.map((m) => [m.label, m.purchaseUnits, m.cost])).toEqual(page.lines.map((l) => [l.label, l.purchaseUnits, l.cost]));
  });

  it('draws the box again when the line’s size changes', () => {
    const bigger = { ...PARAMS, length_mm: 260, height_mm: 100 };
    const line = costed(drawnFrom(PARAMS), bigger);
    expect(line.dieline).toMatchObject({ used: true, redrawnAt: expect.stringMatching(/^270/) });
    expect(line.materialCost).toBeGreaterThan(measured.materialCost);
    // The same as a die line drawn at that size in the first place.
    expect(line.materialCost).toBe(costed(drawnFrom(bigger), bigger).materialCost);
  });

  it('lays the sheets out again when the quantity changes', () => {
    const swapMaterials = dielineMaterialSwap(drawnFrom(PARAMS), 'rigid-box', PARAMS, catalog.materials);
    const breaks = calculatePriceBreaks(RIGID_BOX_TEMPLATE, catalog, PARAMS, [50, 500, 5000], { swapMaterials });
    expect(breaks[0].unitCost).toBeGreaterThan(breaks[1].unitCost);
    expect(breaks[1].unitCost).toBe(measured.unitCost);
    expect(breaks[2].unitCost).toBeLessThan(breaks[1].unitCost);
  });

  it('names the prices nobody has confirmed', () => {
    const names = RIGID_BOX_TEMPLATE.materials.map((m) => catalog.materials[m.materialId].name);
    expect(measured.dieline?.estimates.length).toBeGreaterThan(0);
    for (const name of measured.dieline?.estimates ?? []) expect(names).toContain(name);
    expect(measured.dieline?.estimates).not.toContain('Test lining');
  });

  it.each([
    ['a layer has no material', { ...drawnFrom(PARAMS), costSetup: null }, /lining.*Choose what it is cut from/],
    ['the box cannot be made', drawnFrom(PARAMS, { insert: { kind: 'foam', thickness_mm: 20, pockets: [{ shape: 'round', width_mm: 400, height_mm: 400 }] } }), /check to fix/],
    ['it is another kind of box', { ...drawnFrom(PARAMS), spec: { title: 'M', style: 'mailer', length_mm: 200, width_mm: 150, height_mm: 80 } as DielineSpec }, /different kind of box/],
  ])('keeps the template’s estimate and says why when %s', (_, dieline, words) => {
    const line = costed(dieline);
    expect(line.dieline).toMatchObject({ used: false, problem: expect.stringMatching(words) });
    expect(line.totalCost).toBe(plain.totalCost);
    expect(line.materials).toEqual(plain.materials);
  });

  it('keeps the estimate when the die line has been deleted', () => {
    const line = costTemplate(RIGID_BOX_TEMPLATE, catalog, PARAMS, 500, { swapMaterials: missingDielineSwap('d1', catalog.materials) });
    expect(line).toMatchObject({ totalCost: plain.totalCost, dieline: { used: false, problem: 'Its die line has been deleted.' } });
  });

  it('takes the size from the line and everything else from the die line', () => {
    const at = specAtLineSize({ ...drawnFrom(PARAMS).spec, covering: 'pu_leather', length_mm: 100 }, 'rigid-box', PARAMS);
    expect(at).toMatchObject({ changed: true, spec: { length_mm: 200, covering: 'pu_leather' } });
    expect(specAtLineSize(drawnFrom(PARAMS).spec, 'rigid-box', PARAMS)?.changed).toBe(false);
    // The same figures meant as outside sizes are another box.
    expect(specAtLineSize({ ...drawnFrom(PARAMS).spec, sizes_are: 'outside' }, 'rigid-box', PARAMS)).toMatchObject({ changed: true, spec: { sizes_are: 'inside' } });
    expect(specAtLineSize(box, 'label-run', {})).toBeNull();
  });
});

describe('the die line’s material in a typed line', () => {
  const { setup } = stocked(box, 1);
  const dieline: CostableDieline = { id: 'd1', number: 'DL-1', spec: box, costSetup: setup };
  const input: QuickCostInput = { materials: [], hours: [], boughtIn: [{ description: 'Hand making', amount: 300 }], dielineId: 'd1', overheadPct: 0.1, costedForQuantity: 100 };
  const at = (quantity: number, d = dieline) => costQuickLine(input, { materials: {}, workCenters: {} }, quantity, dielineForQuickCost(d, quantity, materials));

  it('adds it to what the estimator entered', () => {
    const page = costDielineMaterials(buildDieline(box), { ...setup, quantity: 100 }, materials);
    const line = at(100);
    expect(line.materialCost).toBe(page.totalCost);
    expect(line.totalCost).toBeCloseTo((page.totalCost + 300) * 1.1, 1);
    expect(quickCostSnapshot(line).dieline).toMatchObject({ used: true, number: 'DL-1', estimates: ['Test wrap', 'Test glue'] });
  });

  it('works it out again for another quantity, not in proportion', () => {
    expect(at(1).materialCost).toBeGreaterThan(at(100).materialCost / 100);
  });

  it('claims no cost at all when a layer has none', () => {
    expect(() => at(100, { ...dieline, costSetup: null })).toThrow(/DL-1 has no cost yet\. Greyboard 2 mm: Choose what it is cut from\./);
    expect(() => costQuickLine(input, { materials: {}, workCenters: {} }, 100)).toThrow('has been deleted');
  });

  it('is hidden with the rest of the cost', () => {
    const [line] = stripLineCosts([{ id: 'l', type: 'product', description: 'Box', quickCost: input, cost: quickCostSnapshot(at(100)) }]);
    expect(JSON.stringify(line)).not.toContain('DL-1');
  });
});
