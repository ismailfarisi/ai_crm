import { describe, expect, it } from 'vitest';
import { costTemplate } from '../costing/engine';
import type { ExprValue } from '../costing/expression';
import { STARTER_TEMPLATES } from '../costing/templates/starters';
import type { CostBreakdown, CostingCatalog, Material, TemplateParameter } from '../costing/types';
import { buildDieline } from './build';
import { dielineSpecFromCosting } from './from-costing';
import { costDielineMaterials, costedLayers, costSetupFor, type DielineCostSetup } from './material-cost';
import { costSetupFromTemplate, dielineMaterialSwap, specAtLineSize, templateTakesDieline, type CostableDieline } from './quote-material';
import type { DielineSpec } from './spec';

/**
 * A quote line's material must be the stock that line is priced with, whatever
 * its options are and whenever they were changed. Prices here are the starter
 * catalogs' own or invented.
 */

type Params = Record<string, ExprValue>;
const boxes = STARTER_TEMPLATES.filter((s) => templateTakesDieline(s.key));
const starter = (key: string) => {
  const found = boxes.find((s) => s.key === key);
  if (!found) throw new Error(key);
  return found;
};

/** Every layer the template has no sheet for gets one a person might choose, each at its own price. */
const chosen = (key: string, n: number): Material => ({
  id: `chosen:${key}`,
  sku: key,
  name: `Chosen for ${key}`,
  uom: 'SHEET',
  costPerUom: 7 + n,
  sheetWidthMm: 1500,
  sheetHeightMm: 2000,
  wastePct: 0,
});

class Shop {
  readonly template;
  readonly catalog: CostingCatalog;
  readonly quantity = 500;
  constructor(readonly key: string) {
    const s = starter(key);
    this.template = s.template;
    this.catalog = { ...s.catalog, materials: { ...s.catalog.materials } };
  }
  plain(parameters: Params): CostBreakdown {
    return costTemplate(this.template, this.catalog, parameters, this.quantity);
  }
  /** Drawn from a line, as the CRM does it: with the materials that line was costed with. */
  draw(parameters: Params, choose = false): CostableDieline {
    const line = this.plain(parameters);
    const spec = dielineSpecFromCosting(this.key, line.parameters, 'Box') as DielineSpec;
    const setup = costSetupFromTemplate(this.key, spec, this.quantity, line.materials, this.catalog.materials) as DielineCostSetup;
    if (choose) {
      costedLayers(buildDieline(spec), setup).forEach((need, i) => {
        if (setup.stock[need.key]) return;
        const m = (this.catalog.materials[`chosen:${need.key}`] ??= chosen(need.key, i));
        setup.stock[need.key] = { materialId: m.id };
      });
    }
    return { id: 'd1', number: 'DL-1', spec, costSetup: setup };
  }
  cost(dieline: CostableDieline, parameters: Params): CostBreakdown {
    const resolved = this.plain(parameters).parameters;
    return costTemplate(this.template, this.catalog, parameters, this.quantity, {
      swapMaterials: dielineMaterialSwap(dieline, this.key, resolved, this.catalog.materials),
    });
  }
}

const CORRUGATED = { length_mm: 400, width_mm: 300, height_mm: 300 };
const idsIn = (b: CostBreakdown) => b.materials.map((m) => m.materialId);

describe('a double wall carton', () => {
  const shop = new Shop('rsc-carton');
  const single = { ...CORRUGATED, board: 'single wall' };
  const double = { ...CORRUGATED, board: 'double wall' };

  it('is costed in double wall board', () => {
    const line = shop.cost(shop.draw(double), double);
    expect(line.dieline).toMatchObject({ used: true, redrawnAt: null });
    expect(idsIn(line)).toContain('corrugated-bc');
    expect(idsIn(line)).not.toContain('corrugated-c');
    expect(line.materialCost).toBeGreaterThan(shop.cost(shop.draw(single), single).materialCost * 1.2);
  });

  it.each([
    ['single to double', single, double],
    ['double to single', double, single],
  ])('follows the line when it goes from %s', (_, before, after) => {
    const line = shop.cost(shop.draw(before), after);
    expect(line.dieline).toMatchObject({ used: true, redrawnAt: expect.any(String) });
    expect(line.materialCost).toBe(shop.cost(shop.draw(after), after).materialCost);
  });

  it('keeps the thickness somebody measured on their own board', () => {
    const { spec } = shop.draw(double);
    expect(specAtLineSize({ ...spec, board_thickness_mm: 6.6 }, 'rsc-carton', double)?.changed).toBe(false);
    expect(shop.cost({ ...shop.draw(double), spec: { ...spec, board_thickness_mm: 6.6 }, costSetup: null }, double).dieline?.used).toBe(true);
  });
});

describe('a paper bag', () => {
  const shop = new Shop('paper-bag');
  const size = { width_mm: 240, gusset_mm: 90, height_mm: 320 };
  const kraft = { ...size, paper: 'kraft 120gsm' };
  const art = { ...size, paper: 'art paper 210gsm' };

  it.each([
    ['art', art, kraft],
    ['kraft', kraft, art],
  ])('is costed in %s paper, also when it was drawn in the other', (_, paper, other) => {
    const bought = shop.plain(paper).materials.find((m) => m.key.endsWith('_sheet'))?.materialId as string;
    const line = shop.cost(shop.draw(paper), paper);
    expect(line.dieline?.used).toBe(true);
    expect(idsIn(line)).toContain(bought);
    expect(shop.cost(shop.draw(other), paper).materialCost).toBe(line.materialCost);
  });
});

describe('a mailer with a printed sheet', () => {
  const shop = new Shop('eflute-mailer');
  const parameters = { length_mm: 250, width_mm: 200, height_mm: 80 };
  const dieline = shop.draw(parameters);
  const line = shop.cost(dieline, parameters);
  const bought = (key: string) => shop.plain(parameters).materials.find((m) => m.key === key)?.materialId;

  it('costs the sheet as well as the board, cut to the same pieces', () => {
    const [board, sheet] = [bought('board'), bought('liner')].map((id) => line.materials.filter((m) => m.materialId === id));
    expect(line.dieline?.used).toBe(true);
    expect([board.length, sheet.length]).toEqual([1, 1]);
    expect(sheet[0].label).toBe('Printed ivory liner');
    // Both starter sheets are the same size, so as many are needed.
    expect(sheet[0].purchaseUnits).toBe(board[0].purchaseUnits);
    expect(idsIn(line)).toContain(bought('lam_glue'));
  });

  it('shows the sheet on the die line’s own page', () => {
    const drawing = buildDieline(dieline.spec);
    const page = costDielineMaterials(drawing, costSetupFor(dieline.spec, drawing, dieline.costSetup), shop.catalog.materials);
    expect(page.complete).toBe(true);
    expect(page.lines.map((l) => l.cost)).toEqual(line.materials.filter((m) => m.key.startsWith('dieline_')).map((m) => m.cost));
  });

  it('costs the sheet with a die line that was drawn without one', () => {
    expect(shop.cost({ ...dieline, costSetup: null }, parameters).materialCost).toBe(line.materialCost);
  });

  it('is not given the template’s E flute when it is drawn in another board', () => {
    const other = shop.cost({ ...dieline, spec: { ...dieline.spec, board: 'b_flute' } }, parameters);
    expect(other.dieline).toMatchObject({ used: false, problem: expect.stringMatching(/B-flute.*Choose what it is cut from/) });
  });
});

describe('what the template cannot settle', () => {
  it('keeps the estimate for a round box, whose tube is not cut from a sheet', () => {
    const shop = new Shop('rigid-cylinder');
    const line = shop.cost(shop.draw({}), {});
    expect(line.dieline).toMatchObject({ used: false, problem: expect.stringMatching(/The template buys .*tube.* and .*Choose on the die line/) });
    expect(line.materialCost).toBe(shop.plain({}).materialCost);
  });

  it('keeps the estimate when base and lid are wrapped in two papers', () => {
    const shop = new Shop('rigid-box');
    shop.catalog.materials.gold = { ...shop.catalog.materials['artpaper-157'], id: 'gold', name: 'Test gold paper', costPerUom: 9 };
    const template = { ...shop.template, materials: shop.template.materials.map((m) => (m.key === 'wrap_lid' ? { ...m, materialId: 'gold' } : m)) };
    const two = Object.assign(new Shop('rigid-box'), { template, catalog: shop.catalog });
    const parameters = { length_mm: 200, width_mm: 150, height_mm: 60 };
    expect(two.cost(two.draw(parameters), parameters).dieline).toMatchObject({ used: false, problem: expect.stringMatching(/ and Test gold paper for this layer/) });
  });

  it.each(['eflute-mailer', 'folded-card', 'paper-bag', 'rigid-cylinder'])('adds no board to a %s that is bought in', (key) => {
    const shop = new Shop(key);
    const bought = { source: 'buy from factory', supplier_unit_price: 2 };
    const line = shop.cost(shop.draw({}, true), bought);
    expect(line.dieline).toMatchObject({ used: false, problem: expect.stringMatching(/buys the box in/) });
    expect(line.totalCost).toBe(shop.plain(bought).totalCost);
  });

  it.each([
    [{ covering: 'printed paper' }, { covering: 'PU leather' }, /The line has PU leather and the die line has printed paper/],
    [{ lining: 'none' }, { lining: 'velvet' }, /a soft lining and the die line has no lining/],
    [{ closure: 'none' }, { closure: 'magnetic' }, /a magnetic closure and the die line has no magnets/],
    [{ insert: 'board' }, { insert: 'foam' }, /a foam insert and the die line has a board insert/],
  ])('says so when a handmade box was drawn with %j and is priced with %j', (before, after, words) => {
    const shop = new Shop('handmade-rigid-box');
    const line = shop.cost(shop.draw(before, true), after);
    expect(line.dieline).toMatchObject({ used: false, problem: expect.stringMatching(words) });
    expect(line.materials).toEqual(shop.plain(after).materials);
  });
});

/* ------------------------------------------------------------------ *
 * Every option of every template that takes a die line
 * ------------------------------------------------------------------ */

/** Each option at each of its values, and numbers that shape the box a little larger, one at a time. */
const variants = (parameters: TemplateParameter[], usual: Params): Params[] =>
  parameters.flatMap((p): Params[] => {
    if (p.type === 'ENUM') return (p.options ?? []).map((value) => ({ ...usual, [p.key]: value }));
    if (p.type === 'BOOLEAN') return [true, false].map((value) => ({ ...usual, [p.key]: value }));
    const base = Number(usual[p.key] ?? p.defaultValue);
    return p.unit === 'mm' && base ? [{ ...usual, [p.key]: Math.min(p.max ?? Infinity, Math.round(base * 1.1 * 10) / 10) }] : [];
  });

describe.each(boxes.map((b) => b.key))('every option of %s', (key) => {
  const shop = new Shop(key);
  const usual = starter(key).example.parameters as Params;
  const looksLike = (v: Params) => JSON.stringify([dielineSpecFromCosting(key, shop.plain(v).parameters, 'Box'), idsIn(shop.plain(v))]);
  const seen = new Set([looksLike(usual)]);
  // Only what changes the box or what is bought for it, once each.
  const all = variants(shop.template.parameters, usual).filter((v) => {
    const look = looksLike(v);
    if (v.source === 'buy from factory' || seen.has(look)) return false;
    seen.add(look);
    return true;
  });

  it('is costed in the stock the line was priced with, or keeps its estimate', () => {
    for (const parameters of [usual, ...all]) {
      const plain = shop.plain(parameters);
      const line = shop.cost(shop.draw(parameters), parameters);
      const at = JSON.stringify(parameters);
      if (!line.dieline?.used) {
        expect(line.materials, at).toEqual(plain.materials);
        continue;
      }
      for (const m of plain.materials) expect(idsIn(line), `${at}: ${m.label}`).toContain(m.materialId);
    }
  }, 30_000);

  it('costs a line whose option was changed later as if it had been drawn that way', () => {
    expect(all.length).toBeGreaterThan(2);
    let used = 0;
    // Each change both ways: away from the usual box, and back to it.
    const changes = all.flatMap((v) => [
      { before: usual, after: v },
      { before: v, after: usual },
    ]);
    for (const { before, after } of changes) {
      const line = shop.cost(shop.draw(before, true), after);
      const at = `${JSON.stringify(before)} then ${JSON.stringify(after)}`;
      const plain = shop.plain(after);
      if (!line.dieline?.used) {
        expect(line.materials, at).toEqual(plain.materials);
        continue;
      }
      used++;
      // An insert only the line has stays at the template's own figure.
      const insert = plain.materials.find((m) => m.key.startsWith('insert_'));
      if (insert && line.materials.some((m) => m.key === insert.key)) continue;
      expect(line.materialCost, at).toBe(shop.cost(shop.draw(after, true), after).materialCost);
    }
    expect(used).toBeGreaterThan(0);
  }, 30_000);
});
