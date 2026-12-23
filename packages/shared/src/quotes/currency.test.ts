import { describe, expect, it } from 'vitest';
import { convertQuoteLine } from './currency';
import type { QuoteLineItem } from './types';

const line: QuoteLineItem = {
  id: 'l1',
  type: 'product',
  description: 'Rigid box',
  quantity: 500,
  unitPrice: 9.35,
  discount: 10,
  subtotal: 4207.5,
  cost: { unitCost: 6.05, totalCost: 3025, source: 'COMPUTED', materialCost: 1000, laborCost: 319.6 },
};

describe('convertQuoteLine', () => {
  it('restates price, subtotal and every part of the cost in the other currency', () => {
    const usd = convertQuoteLine(line, 1 / 3.6725);
    // Up to the next 0.0001, as template prices are, so converting never sells under the price.
    expect(usd.unitPrice).toBe(2.546);
    expect(usd.subtotal).toBe(1145.7);
    expect(usd.cost).toMatchObject({ unitCost: 1.6474, totalCost: 823.69, materialCost: 272.29, laborCost: 87.03 });
    expect(usd.cost?.source).toBe('COMPUTED');
    // The margin is the same whichever currency it is read in.
    expect(1 - 823.69 / 1145.7).toBeCloseTo(1 - 3025 / 4207.5, 3);
  });

  it('leaves headings, unpriced lines and a rate of 1 alone', () => {
    const heading: QuoteLineItem = { id: 'h', type: 'section', description: 'Boxes' };
    expect(convertQuoteLine(heading, 2)).toBe(heading);
    expect(convertQuoteLine(line, 1)).toBe(line);
    expect(convertQuoteLine({ ...line, unitPrice: 0, subtotal: 0, cost: null }, 2)).toMatchObject({ unitPrice: 0, cost: null });
  });
});
