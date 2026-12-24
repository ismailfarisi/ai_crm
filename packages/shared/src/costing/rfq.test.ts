import { describe, expect, it } from 'vitest';
import { costTemplate } from './engine';
import {
  RFQ_EXTRACTION_JSON_SCHEMA,
  RFQ_ITEM_JSON_SCHEMA,
  fitParametersToTemplate,
  mapRfqItemToTemplate,
  rfqExtractionSchema,
  rfqItemSpecSchema,
  type RfqItemSpec,
} from './rfq';
import { findStarterTemplate } from './templates/starters';

const blank: RfqItemSpec = {
  kind: 'other',
  description: 'thing',
  quantity: null,
  length_mm: null,
  width_mm: null,
  height_mm: null,
  diameter_mm: null,
  print_colours: null,
  print_both_sides: null,
  print_inside: null,
  lamination: null,
  foil: null,
  deboss: null,
  ribbon: null,
  magnet: null,
  collar: null,
  insert: null,
  peel_seal: null,
  tear_strip: null,
  wax_seal: null,
  kraft_sleeve: null,
  fold: null,
  board_wall: null,
  source: null,
  supplier_unit_price: null,
  freight_per_order: null,
  covering: null,
  extras: null,
  gusset_mm: null,
  bag_material: null,
  handle: null,
  closure: null,
  label_material: null,
  label_shape: null,
  quantities: null,
  alternative_of: null,
};

// The Lumen Botanicals request, as the model should read it.
const cylinder: RfqItemSpec = {
  ...blank,
  kind: 'rigid_cylinder',
  description: 'Rigid cylinder with gold collar',
  diameter_mm: 72,
  height_mm: 128,
  print_colours: 1,
  foil: true,
  deboss: true,
  collar: true,
  insert: 'flocked EVA',
  ribbon: true,
};
const mailer: RfqItemSpec = {
  ...blank,
  kind: 'shipping_mailer',
  description: 'E-flute mailer',
  length_mm: 192,
  width_mm: 146,
  height_mm: 79,
  print_colours: 1,
  print_inside: true,
  peel_seal: true,
  tear_strip: true,
  insert: 'paperboard cradle',
  wax_seal: true,
};
const card: RfqItemSpec = {
  ...blank,
  kind: 'folded_card',
  description: 'Folded insert card',
  width_mm: 88,
  height_mm: 124,
  print_colours: 1,
  print_both_sides: true,
};

const price = (spec: RfqItemSpec, quantity: number) => {
  const mapping = mapRfqItemToTemplate(spec);
  const starter = findStarterTemplate(mapping.templateKey!)!;
  const fitted = fitParametersToTemplate(mapping.parameters, starter.template.parameters);
  return costTemplate(starter.template, starter.catalog, fitted.parameters, quantity);
};

describe('reading an RFQ into a template', () => {
  it('asks how many when the request gives no quantity, and prices nothing at zero', () => {
    const mapping = mapRfqItemToTemplate(cylinder);
    expect(mapping.templateKey).toBe('rigid-cylinder');
    expect(mapping.quantity).toBeNull();
    expect(mapping.missing.map((m) => m.field)).toEqual(['quantity']);
    expect(mapping.missing[0].question).toContain('How many');
  });

  it('prices the Lumen Botanicals cylinder, mailer and card once a quantity is known', () => {
    for (const spec of [cylinder, mailer, card]) {
      const mapping = mapRfqItemToTemplate({ ...spec, quantity: 1000 });
      expect(mapping.missing).toEqual([]);
      const result = price(spec, 1000);
      expect(result.price.unitPrice).toBeGreaterThan(0);
      expect(result.price.unitPrice).toBeGreaterThan(result.unitCost);
    }
    const cyl = price(cylinder, 1000);
    expect(cyl.materials.map((m) => m.key)).toEqual(
      expect.arrayContaining(['collar_tube', 'eva', 'ribbon', 'foil_used']),
    );
    const mail = price(mailer, 1000);
    expect(mail.materials.map((m) => m.key)).toEqual(
      expect.arrayContaining(['peel_seal_tape', 'tear_tape', 'cradle_board', 'wax_seal_sticker']),
    );
    expect(mail.materials.map((m) => m.key)).not.toContain('sleeve');
  });

  it('asks for the size it still needs', () => {
    const mapping = mapRfqItemToTemplate({ ...mailer, quantity: 500, height_mm: null });
    expect(mapping.missing).toHaveLength(1);
    expect(mapping.missing[0].field).toBe('dimensions');
    expect(mapping.missing[0].question).toContain('height');
  });

  it('leaves add-ons the request does not mention off', () => {
    const mapping = mapRfqItemToTemplate({ ...cylinder, quantity: 100, foil: null, ribbon: null, insert: null });
    expect(mapping.parameters).toMatchObject({ foil: false, ribbon: false, insert: 'none' });
  });

  it('buying from a factory needs the factory price', () => {
    const asked = mapRfqItemToTemplate({ ...card, quantity: 500, source: 'buy' });
    expect(asked.missing.map((m) => m.field)).toEqual(['supplier_price']);

    const known = mapRfqItemToTemplate({ ...card, quantity: 500, source: 'buy', supplier_unit_price: 1.2, freight_per_order: 300 });
    expect(known.missing).toEqual([]);
    expect(known.parameters).toMatchObject({ source: 'buy from factory', supplier_unit_price: 1.2, freight_per_order: 300 });
    const result = price({ ...card, source: 'buy', supplier_unit_price: 1.2, freight_per_order: 300 }, 500);
    expect(result.materialCost).toBeCloseTo(500 * 1.2 + 300, 2);
  });

  it('has no template for other items and asks for a price instead', () => {
    const mapping = mapRfqItemToTemplate({ ...blank, description: 'Silk scarf', quantity: 50 });
    expect(mapping.templateKey).toBeNull();
    expect(mapping.missing[0].field).toBe('product');
  });

  it('fits options to the installed template and says when it had to', () => {
    const starter = findStarterTemplate('rigid-cylinder')!;
    const fitted = fitParametersToTemplate(
      { print: '2 colour', diameter_mm: 5000, magnet: true, nonsense: false },
      starter.template.parameters,
    );
    expect(fitted.parameters.print).toBe('4 colour');
    expect(fitted.parameters.diameter_mm).toBeLessThan(5000);
    expect(fitted.parameters).not.toHaveProperty('magnet');
    expect(fitted.parameters).not.toHaveProperty('nonsense');
    expect(fitted.assumptions).toHaveLength(3);
  });

  it('the JSON schema and the zod schema agree on the fields', () => {
    expect(Object.keys(RFQ_ITEM_JSON_SCHEMA.properties).sort()).toEqual(Object.keys(blank).sort());
    expect([...RFQ_ITEM_JSON_SCHEMA.required].sort()).toEqual(Object.keys(blank).sort());
    expect(RFQ_EXTRACTION_JSON_SCHEMA.properties.items.items).toBe(RFQ_ITEM_JSON_SCHEMA);
    expect(rfqExtractionSchema.safeParse({ customerName: null, customerEmail: null, currency: null, items: [cylinder] }).success).toBe(true);
  });

  it('prices PU leather and short runs of rigid boxes on the handmade template', () => {
    const leather = mapRfqItemToTemplate({
      ...blank,
      kind: 'rigid_box',
      description: 'PU leather presentation box',
      quantity: 500,
      length_mm: 300,
      width_mm: 220,
      height_mm: 80,
      covering: 'PU leather',
      magnet: true,
      deboss: true,
    });
    expect(leather.templateKey).toBe('handmade-rigid-box');
    expect(leather.parameters).toMatchObject({ covering: 'PU leather', closure: 'magnetic', deboss: true, insert: 'none' });

    const short = mapRfqItemToTemplate({ ...blank, kind: 'rigid_box', description: 'Artwork box', quantity: 3, length_mm: 600, width_mm: 400, height_mm: 300 });
    expect(short.templateKey).toBe('handmade-rigid-box');
    expect(short.assumptions.join(' ')).toContain('PU leather');

    const long = mapRfqItemToTemplate({ ...blank, kind: 'rigid_box', description: 'Gift box', quantity: 1000, length_mm: 200, width_mm: 150, height_mm: 60 });
    expect(long.templateKey).toBe('rigid-box');

    const starter = findStarterTemplate('handmade-rigid-box')!;
    const fitted = fitParametersToTemplate(leather.parameters, starter.template.parameters);
    expect(fitted.assumptions).toEqual([]);
    const result = costTemplate(starter.template, starter.catalog, fitted.parameters, 500);
    expect(result.price.unitPrice).toBeGreaterThan(0);
  });

  it('prices paper bags, reading W x H x D as width, height and gusset', () => {
    const mapping = mapRfqItemToTemplate({
      ...blank,
      kind: 'paper_bag',
      description: 'Shopping bag',
      quantity: 1000,
      width_mm: 250,
      height_mm: 320,
      gusset_mm: 100,
      bag_material: 'kraft paper',
      handle: 'rope',
      print_colours: 1,
    });
    expect(mapping.templateKey).toBe('paper-bag');
    expect(mapping.missing).toEqual([]);
    expect(mapping.parameters).toMatchObject({
      width_mm: 250,
      height_mm: 320,
      gusset_mm: 100,
      paper: 'kraft 120gsm',
      handle: 'cotton rope',
      print: '1 colour',
    });
    const starter = findStarterTemplate('paper-bag')!;
    const fitted = fitParametersToTemplate(mapping.parameters, starter.template.parameters);
    expect(costTemplate(starter.template, starter.catalog, fitted.parameters, 1000).price.unitPrice).toBeGreaterThan(0);
  });

  it('asks for the gusset of a paper bag rather than guessing it', () => {
    const mapping = mapRfqItemToTemplate({ ...blank, kind: 'paper_bag', description: 'Bag', quantity: 500, width_mm: 200, height_mm: 250 });
    expect(mapping.missing.map((m) => m.field)).toEqual(['dimensions']);
  });

  it('prices dust bags as fabric bags with a drawstring', () => {
    const mapping = mapRfqItemToTemplate({
      ...blank,
      kind: 'fabric_bag',
      description: 'Cotton dust bag',
      quantity: 300,
      width_mm: 350,
      height_mm: 450,
      bag_material: 'cotton',
      closure: 'drawstring',
      print_colours: 3,
    });
    expect(mapping.templateKey).toBe('fabric-bag');
    expect(mapping.parameters).toMatchObject({ fabric: 'cotton', closure: 'drawstring', print: '2 colour', gusset_mm: 0, handles: false });
    expect(mapping.assumptions.join(' ')).toContain('two-colour');
    const starter = findStarterTemplate('fabric-bag')!;
    const fitted = fitParametersToTemplate(mapping.parameters, starter.template.parameters);
    expect(costTemplate(starter.template, starter.catalog, fitted.parameters, 300).price.unitPrice).toBeGreaterThan(0);
  });

  it('prices labels on the label template', () => {
    const mapping = mapRfqItemToTemplate({
      ...blank,
      kind: 'label',
      description: 'Round sticker',
      quantity: 5000,
      diameter_mm: 50,
      label_material: 'clear',
      label_shape: 'custom',
      lamination: 'gloss',
    });
    expect(mapping.templateKey).toBe('label-run');
    expect(mapping.parameters).toMatchObject({ label_w_mm: 50, label_h_mm: 50, stock: 'clear PP', shape: 'custom die', finish: 'gloss laminate' });
  });

  it('prices a bought-in item from the supplier price, or asks for it', () => {
    const asked = mapRfqItemToTemplate({ ...blank, kind: 'bought_in', description: 'Strawberry punnet 250 g', quantity: 50000 });
    expect(asked.templateKey).toBe('bought-in-item');
    expect(asked.missing.map((m) => m.field)).toEqual(['supplier_price']);

    const priced = mapRfqItemToTemplate({
      ...blank,
      kind: 'bought_in',
      description: 'Leno bag 10 kg',
      quantity: 20000,
      supplier_unit_price: 0.32,
      freight_per_order: 900,
    });
    expect(priced.missing).toEqual([]);
    const starter = findStarterTemplate('bought-in-item')!;
    const unit = costTemplate(starter.template, starter.catalog, priced.parameters, 20000).price.unitPrice;
    // Supplier price plus freight per piece, before overhead and margin.
    expect(unit).toBeGreaterThan(0.32 + 900 / 20000);
  });

  it('keeps extra quantities and alternatives in the schema', () => {
    const parsed = rfqItemSpecSchema.safeParse({ ...cylinder, quantities: [1000, 2000], alternative_of: 0 });
    expect(parsed.success).toBe(true);
  });
});
