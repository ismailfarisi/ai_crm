import { describe, expect, it } from 'vitest';
import { ceilToStep, costTemplate } from './engine';
import { quoteLineSubtotal } from '../quotes/types';
import { RIGID_BOX_TEMPLATE } from './templates/rigid-box';
import {
  STARTER_INDUSTRIES,
  STARTER_TEMPLATES,
  findStarterTemplate,
  previewStarterTemplate,
} from './templates/starters';
import { createProductTemplateSchema } from '../schemas/catalog';

const starter = (key: string) => {
  const found = findStarterTemplate(key);
  if (!found) throw new Error(`No starter ${key}`);
  return found;
};

const cost = (key: string, overrides: Record<string, string | number | boolean> = {}, quantity?: number) => {
  const { template, catalog, example } = starter(key);
  return costTemplate(template, catalog, { ...example.parameters, ...overrides }, quantity ?? example.quantity);
};

describe('starter template library', () => {
  it('has a starter for every industry, priced in AED', () => {
    for (const industry of STARTER_INDUSTRIES) {
      expect(STARTER_TEMPLATES.some((s) => s.industry === industry.id)).toBe(true);
    }
    for (const s of STARTER_TEMPLATES) expect(s.template.currency).toBe('AED');
  });

  it('only box templates draw a rigid box blank', () => {
    const drawn = STARTER_TEMPLATES.filter((s) => s.template.blankPreview === 'RIGID_BOX').map((s) => s.key);
    expect(drawn).toEqual(['rigid-box']);
  });

  it.each(STARTER_TEMPLATES.map((s) => [s.key, s] as const))(
    '%s names only primitives its own catalog defines',
    (_key, s) => {
      for (const line of s.template.materials) expect(s.catalog.materials[line.materialId]).toBeDefined();
      for (const line of s.template.operations) expect(s.catalog.workCenters[line.workCenterId]).toBeDefined();
      for (const line of s.template.tooling ?? []) expect(s.catalog.tooling[line.toolingId]).toBeDefined();
      for (const material of Object.values(s.catalog.materials)) expect(material.sku).toBeTruthy();
    },
  );

  it.each(STARTER_TEMPLATES.map((s) => [s.key, s] as const))(
    '%s costs its example job and every option combination without error',
    (_key, s) => {
      const preview = previewStarterTemplate(s);
      expect(preview.example.unitPrice).toBeGreaterThan(preview.example.unitCost);
      expect(preview.materials).toHaveLength(s.template.materials.length);

      for (const parameter of s.template.parameters) {
        const values =
          parameter.type === 'ENUM' ? (parameter.options ?? []) : parameter.type === 'BOOLEAN' ? [true, false] : [];
        for (const value of values) {
          const result = costTemplate(s.template, s.catalog, { ...s.example.parameters, [parameter.key]: value }, s.example.quantity);
          expect(result.totalCost).toBeGreaterThan(0);
        }
      }
    },
  );

  it('rigid box keeps the demo model and re-rates it in AED', () => {
    const { catalog } = starter('rigid-box');
    expect(catalog.materials['greyboard-2mm'].costPerUom).toBe(6.79); // 1.85 USD × 3.6725
    const ops = starter('rigid-box').template.operations;
    // The demo operations stay as they are; foil and deboss are added on top, off by default.
    expect(ops.slice(0, RIGID_BOX_TEMPLATE.operations.length)).toEqual(RIGID_BOX_TEMPLATE.operations);
    expect(ops.slice(RIGID_BOX_TEMPLATE.operations.length).map((o) => o.key)).toEqual(['foil_stamp', 'deboss_press']);
  });

  it('rigid box: foil and deboss are off by default and add a block, film and press time when on', () => {
    const plain = cost('rigid-box');
    expect(plain.operations.some((o) => o.key === 'foil_stamp' || o.key === 'deboss_press')).toBe(false);
    expect(plain.tooling.some((t) => t.toolingId === 'foil-block' || t.toolingId === 'deboss-block')).toBe(false);

    const finished = cost('rigid-box', { foil: true, deboss: true });
    expect(finished.operations.map((o) => o.key)).toEqual(expect.arrayContaining(['foil_stamp', 'deboss_press']));
    expect(finished.tooling.map((t) => t.toolingId)).toEqual(expect.arrayContaining(['foil-block', 'deboss-block']));
    expect(finished.materials.find((m) => m.key === 'foil_used')!.cost).toBeGreaterThan(0);
    expect(finished.totalCost).toBeGreaterThan(plain.totalCost);
  });

  it('rigid cylinder: the Lumen Botanicals spec costs collar, foil, deboss, EVA and ribbon', () => {
    const result = cost('rigid-cylinder');
    const keys = result.materials.map((m) => m.key);
    expect(keys).toEqual(expect.arrayContaining(['tube', 'collar_tube', 'collar_wrap', 'eva', 'ribbon', 'foil_used']));
    expect(result.tooling.map((t) => t.toolingId)).toEqual(
      expect.arrayContaining(['foil-block', 'deboss-block', 'insert-die']),
    );
    expect(result.price.unitPrice).toBeGreaterThan(result.unitCost);

    const bare = cost('rigid-cylinder', { collar: false, foil: false, deboss: false, insert: 'none', ribbon: false });
    expect(bare.materials.some((m) => ['collar_tube', 'collar_wrap', 'eva', 'ribbon', 'foil_used'].includes(m.key))).toBe(
      false,
    );
    expect(bare.totalCost).toBeLessThan(result.totalCost);
  });

  it('bought from a factory: supplier price and freight replace making it, and still carry margin', () => {
    const bought = cost('rigid-cylinder', { source: 'buy from factory', supplier_unit_price: 6, freight_per_order: 900 }, 500);
    const keys = bought.materials.map((m) => m.key);
    expect(keys).toEqual(['bought_in', 'freight']);
    // Only the inspection on arrival is left of the in-house operations.
    expect(bought.operations.map((o) => o.key)).toEqual(['qc_pack']);
    expect(bought.tooling).toHaveLength(0);
    // 500 × 6 + 900 freight.
    expect(bought.materialCost).toBeCloseTo(3900, 2);
    expect(bought.price.unitPrice).toBeGreaterThan(3900 / 500);
  });

  // 500 jars with no supplier price came out at 0.40 each and a 96% margin.
  it.each(['bought-in-item', 'paper-bag', 'fabric-bag', 'rigid-cylinder', 'eflute-mailer', 'folded-card'])(
    '%s says when the price it is bought at was never typed',
    (key) => {
      const source: Record<string, string> = key === 'bought-in-item' ? {} : { source: 'buy from factory' };
      const without = cost(key, { ...source, supplier_unit_price: 0, freight_per_order: 900 }, 500);
      expect(without.missingPrices).toHaveLength(1);
      expect(without.missingPrices![0]).toMatch(/unit price/i);
      expect(cost(key, { ...source, supplier_unit_price: 0.01 }, 500).missingPrices).toEqual([]);
    },
  );

  it('does not ask for a supplier price on anything made in-house, or for the freight', () => {
    for (const { template, catalog, example } of STARTER_TEMPLATES) {
      expect(costTemplate(template, catalog, example.parameters, example.quantity).missingPrices).toEqual([]);
    }
  });

  it('mailer: E-flute blank, peel-and-seal and tear strip tapes, cradle and wax seal', () => {
    const result = cost('eflute-mailer');
    const keys = result.materials.map((m) => m.key);
    expect(keys).toEqual(
      expect.arrayContaining(['board', 'liner', 'peel_seal_tape', 'tear_tape', 'cradle_board', 'wax_seal_sticker']),
    );
    expect(keys).not.toContain('sleeve');
    const sleeved = cost('eflute-mailer', { kraft_sleeve: true });
    expect(sleeved.materials.map((m) => m.key)).toContain('sleeve');
    const noTapes = cost('eflute-mailer', { peel_seal: false, tear_strip: false });
    expect(noTapes.materials.some((m) => m.key === 'peel_seal_tape' || m.key === 'tear_tape')).toBe(false);
    expect(noTapes.totalCost).toBeLessThan(result.totalCost);
  });

  it('folded card: printing both sides costs more than one side', () => {
    const both = cost('folded-card');
    const one = cost('folded-card', { sides: 'one side' });
    expect(both.totalCost).toBeGreaterThan(one.totalCost);
    expect(both.materials.find((m) => m.key === 'card')!.perSheet).toBeGreaterThan(1);
  });

  it('RSC carton: two blanks a sheet, whole sheets plus waste, cutter time from sheets', () => {
    const result = cost('rsc-carton');
    const board = result.materials.find((m) => m.key === 'board_single')!;
    // Blank 2×400 + 2×300 + 35 = 1435 wide, 300 + 300 = 600 high on a 2180 × 1380 usable sheet.
    expect(board.perSheet).toBe(2);
    // 1000 boxes ÷ 2 = 500 sheets, + 3% waste = 515.
    expect(board.purchaseUnits).toBe(515);
    expect(board.cost).toBe(3862.5);
    const cut = result.operations.find((o) => o.key === 'cut_crease')!;
    // 515 sheets at 400 an hour = 77.25 min, + 2% scrap = 78.8; + 15 setup = 93.8 min at 80 AED/h.
    expect(cut.chargedMinutes).toBeCloseTo(93.8, 1);
    expect(cut.cost).toBeCloseTo(125.07, 1);
    expect(result.price.unitPrice).toBeGreaterThan(5);
    expect(result.price.unitPrice).toBeLessThan(10);
  });

  it('RSC carton: no print means no ink, no plate and a shorter slotter setup', () => {
    const result = cost('rsc-carton', { print: 'none' });
    expect(result.materials.some((m) => m.key === 'ink')).toBe(false);
    expect(result.tooling).toHaveLength(0);
    expect(result.operations.find((o) => o.key === 'print_slot')!.setupMinutes).toBe(20);
  });

  it('labels: 42 up on SRA3 and a die only for custom shapes', () => {
    const result = cost('label-run');
    const paper = result.materials.find((m) => m.key === 'paper')!;
    // 60×40 with a 3 mm gutter: 6 across × 7 down on 430 × 300 usable.
    expect(paper.perSheet).toBe(42);
    // 5000 ÷ 42 = 119.05 sheets, + 2% waste = 121.4, bought as 122.
    expect(paper.purchaseUnits).toBe(122);
    expect(result.tooling).toHaveLength(0);
    expect(result.price.unitPrice).toBeLessThan(0.2);

    const shaped = cost('label-run', { shape: 'custom die' });
    expect(shaped.tooling.map((t) => t.toolingId)).toEqual(['label-die']);
    expect(shaped.operations.some((o) => o.key === 'kiss_cut')).toBe(false);
  });

  it('sign: panel and letters are cut in parallel, LEDs and install are options', () => {
    const result = cost('acrylic-letter-sign');
    // 8 letters × 200 mm ÷ 60 mm a module = 26.7 → 27, + 5% waste = 28.35 → 29.
    expect(result.materials.find((m) => m.key === 'leds')!.purchaseUnits).toBe(29);
    expect(result.operations.find((o) => o.key === 'route_panel')!.branch).toBe('panel');
    expect(result.operations.find((o) => o.key === 'laser_letters')!.branch).toBe('letters');
    expect(result.price.unitPrice).toBeGreaterThan(1500);
    expect(result.price.unitPrice).toBeLessThan(5000);

    const plain = cost('acrylic-letter-sign', { lit: false, install: false });
    expect(plain.materials.some((m) => m.key === 'leds' || m.key === 'driver')).toBe(false);
    expect(plain.operations.some((o) => o.key === 'install' || o.key === 'wire')).toBe(false);
    expect(plain.price.unitPrice).toBeLessThan(result.price.unitPrice);
  });

  it('sheet metal: 48 parts a sheet and laser time from cut length and pierces', () => {
    const result = cost('sheet-metal-part');
    const sheet = result.materials.find((m) => m.key === 'mild_steel')!;
    // 300×200 with a 5 mm gutter on 2480 × 1230 usable: 8 × 6.
    expect(sheet.perSheet).toBe(48);
    expect(sheet.purchaseUnits).toBe(2);
    const laser = result.operations.find((o) => o.key === 'laser')!;
    // 50 × (1.4 m ÷ 8 m/min + 6 × 0.02) = 14.75 min, + 2% scrap = 15.05.
    expect(laser.runMinutes).toBeCloseTo(15.05, 2);

    expect(cost('sheet-metal-part', { bends: 4 }).tooling.map((t) => t.toolingId)).toEqual(['bend-fixture']);
    expect(cost('sheet-metal-part', { metal: 'stainless 304 1.5 mm' }).materialCost).toBeGreaterThan(
      result.materialCost,
    );
  });

  it('cabinet: board by area at a nesting yield, hardware per door, install optional', () => {
    const result = cost('cabinet-carcass');
    // Carcass (2×720×560 + 3×600×560) + door 600×720 = 2.2512 m² ÷ 2.9768 ÷ 0.82
    // = 0.922 sheets a cabinet; six cabinets buy 6 sheets.
    expect(result.materials.find((m) => m.key === 'mfc')!.purchaseUnits).toBe(6);
    // Two doors under 900 mm: two hinges each.
    expect(result.materials.find((m) => m.key === 'hinge')!.purchaseUnits).toBe(24);
    expect(result.operations.some((o) => o.key === 'install')).toBe(true);
    expect(result.price.unitPrice).toBeGreaterThan(500);
    expect(result.price.unitPrice).toBeLessThan(1200);

    const sprayed = cost('cabinet-carcass', { board: 'sprayed MDF', install: false });
    expect(sprayed.materials.some((m) => m.key === 'edge')).toBe(false);
    expect(sprayed.operations.map((o) => o.key)).toContain('spray');
    expect(sprayed.operations.map((o) => o.key)).not.toContain('install');
  });

  it('shared primitives are identical wherever they appear', () => {
    const seen = new Map<string, string>();
    for (const s of STARTER_TEMPLATES) {
      for (const wc of Object.values(s.catalog.workCenters)) {
        const json = JSON.stringify(wc);
        const before = seen.get(`wc:${wc.name}`);
        if (before) expect(json).toBe(before);
        seen.set(`wc:${wc.name}`, json);
      }
      for (const m of Object.values(s.catalog.materials)) {
        const json = JSON.stringify(m);
        const before = seen.get(`m:${m.sku}`);
        if (before) expect(json).toBe(before);
        seen.set(`m:${m.sku}`, json);
      }
    }
  });

  it('every starter passes the template schema once ids are swapped for uuids', () => {
    const uuid = '00000000-0000-4000-8000-000000000000';
    for (const s of STARTER_TEMPLATES) {
      const { template } = s;
      const parsed = createProductTemplateSchema.safeParse({
        templateKey: s.key,
        name: template.name,
        description: template.description,
        currency: template.currency,
        blankPreview: template.blankPreview ?? null,
        parameters: template.parameters,
        derived: template.derived ?? [],
        materials: template.materials.map((m) => ({ ...m, materialId: uuid })),
        operations: template.operations.map((o) => ({ ...o, workCenterId: uuid })),
        tooling: (template.tooling ?? []).map((t) => ({ ...t, toolingId: uuid })),
        pricing: template.pricing,
      });
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    }
  });
});

describe('unit price precision', () => {
  // A label is priced to a tenth of a fil. Rounding that unit price to the cent
  // made the quote line (quantity × unit price) disagree with the engine total.
  it.each([1000, 10_000, 50_000])('label run of %i: quantity × unit price is the total', (quantity) => {
    const result = cost('label-run', {}, quantity);
    const line = quoteLineSubtotal({ quantity, unitPrice: result.price.unitPrice, discount: 0 });
    expect(line).toBe(result.price.totalPrice);
  });

  it('rounds up to the increment without float noise', () => {
    expect(ceilToStep(0.07, 0.01)).toBe(0.07);
    expect(ceilToStep(0.0701, 0.01)).toBe(0.08);
    expect(ceilToStep(0.074, 0.001)).toBe(0.074);
    expect(ceilToStep(1.15, 0.05)).toBe(1.15);
    expect(ceilToStep(21.428571, 0.0001)).toBe(21.4286);
  });
});
