import { describe, expect, it } from 'vitest';
import {
  comparePoToQuote,
  descriptionSimilarity,
  poReadingSchema,
  PO_READING_JSON_SCHEMA,
  type PoCheckQuote,
  type PoReading,
} from './po-check';

const quote: PoCheckQuote = {
  quoteNumber: 'QT-2026-0004',
  customerName: 'Client LLC',
  currency: 'AED',
  subtotal: 9500,
  total: 9975,
  lines: [
    { description: 'Rigid box 200x150x80 with gold foil', quantity: 1000, unitPrice: 8.5 },
    { description: 'Tissue paper printed 1 colour', quantity: 1000, unitPrice: 1 },
  ],
};

const po = (overrides: Partial<PoReading> = {}): PoReading => ({
  is_purchase_order: true,
  po_number: 'PO-9912',
  po_date: '2026-12-20',
  customer_name: 'Client LLC',
  quote_number: 'QT-2026-0004',
  currency: 'AED',
  lines: [
    { description: 'Rigid box 200x150x80 gold foil', quantity: 1000, unit_price: 8.5, line_total: 8500 },
    { description: 'Printed tissue paper', quantity: 1000, unit_price: 1, line_total: 1000 },
  ],
  subtotal: 9500,
  tax: 475,
  total: 9975,
  delivery_date: '2027-01-15',
  payment_terms: '30 days',
  ...overrides,
});

describe('comparePoToQuote', () => {
  it('finds nothing when the PO matches the quote', () => {
    expect(comparePoToQuote(po(), quote)).toEqual([]);
  });

  it('flags a changed quantity and unit price on the matched line', () => {
    const diffs = comparePoToQuote(
      po({
        lines: [
          { description: 'Rigid box 200x150x80 gold foil', quantity: 1200, unit_price: 8, line_total: 9600 },
          { description: 'Printed tissue paper', quantity: 1000, unit_price: 1, line_total: 1000 },
        ],
        subtotal: 10600,
        total: 11130,
      }),
      quote,
    );
    expect(diffs.map((d) => d.kind)).toEqual(['quantity', 'unit_price', 'total']);
    expect(diffs[0].text).toContain('orders 1200');
    expect(diffs[1].text).toContain('8.00 each');
  });

  it('flags lines on one side only', () => {
    const diffs = comparePoToQuote(
      po({
        lines: [
          { description: 'Rigid box 200x150x80 gold foil', quantity: 1000, unit_price: 8.5, line_total: 8500 },
          { description: 'Satin ribbon bow', quantity: 1000, unit_price: 0.5, line_total: 500 },
        ],
        subtotal: 9000,
        total: 9450,
      }),
      quote,
    );
    expect(diffs.map((d) => d.kind)).toEqual(['extra_line', 'missing_line', 'total']);
  });

  it('flags another currency and another quote number', () => {
    const diffs = comparePoToQuote(po({ currency: 'usd', quote_number: 'QT-2026-0009' }), quote);
    expect(diffs.map((d) => d.kind)).toEqual(['quote_number', 'currency']);
  });

  it('works out the unit price from the line total when none is printed', () => {
    const diffs = comparePoToQuote(
      po({
        lines: [
          { description: 'Rigid box 200x150x80 gold foil', quantity: 1000, unit_price: null, line_total: 8000 },
          { description: 'Printed tissue paper', quantity: 1000, unit_price: 1, line_total: 1000 },
        ],
        subtotal: null,
        total: null,
      }),
      quote,
    );
    expect(diffs).toEqual([expect.objectContaining({ kind: 'unit_price' })]);
  });

  it('pairs lines in order when the words do not match but the counts do', () => {
    const diffs = comparePoToQuote(
      po({
        lines: [
          { description: 'Item A', quantity: 1000, unit_price: 8.5, line_total: 8500 },
          { description: 'Item B', quantity: 1000, unit_price: 1, line_total: 1000 },
        ],
      }),
      quote,
    );
    expect(diffs).toEqual([]);
  });

  it('says when only the tax makes the totals differ', () => {
    const diffs = comparePoToQuote(po({ total: 9500 }), quote);
    expect(diffs).toEqual([
      expect.objectContaining({ kind: 'total', text: expect.stringContaining('subtotal matches') }),
    ]);
  });

  it('ignores rounding in prices', () => {
    expect(comparePoToQuote(po({ total: 9975.02 }), quote)).toEqual([]);
  });
});

describe('descriptionSimilarity', () => {
  it('scores shared words', () => {
    expect(descriptionSimilarity('Kraft paper bag', 'paper bag kraft')).toBe(1);
    expect(descriptionSimilarity('Kraft paper bag', 'Rigid box')).toBe(0);
  });
});

describe('PO_READING_JSON_SCHEMA', () => {
  it('requires every field it lists, for strict structured output', () => {
    expect([...PO_READING_JSON_SCHEMA.required].sort()).toEqual(
      Object.keys(PO_READING_JSON_SCHEMA.properties).sort(),
    );
  });

  it('matches the zod schema', () => {
    expect(poReadingSchema.safeParse(po()).success).toBe(true);
  });
});
