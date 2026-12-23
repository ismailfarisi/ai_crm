import { describe, expect, it } from 'vitest';
import { applySalesTax, type SalesTaxPreviewDto } from './sales-tax';
import type { QuoteLineItem } from './types';

const vat = { taxCodeId: 'sr', taxCode: 'SR', taxRate: 5, taxReverseCharge: false };
const zero = { taxCodeId: 'zr', taxCode: 'ZR', taxRate: 0, taxReverseCharge: false };
const preview: SalesTaxPreviewDto = { typed: vat, items: { book: zero } };
const line = (over: Partial<QuoteLineItem> = {}): QuoteLineItem => ({
  id: 'l',
  type: 'product',
  description: 'Box',
  quantity: 1,
  unitPrice: 10,
  taxRate: 0,
  ...over,
});

describe('applySalesTax', () => {
  it('shows each line at the rate saving will give it', () => {
    const [typed, book, heading] = applySalesTax(
      [line(), line({ catalogItemId: 'book', taxRate: 5 }), { id: 'h', type: 'section', description: 'Extras' }],
      preview,
    );
    expect(typed).toMatchObject(vat);
    expect(book).toMatchObject(zero);
    expect(heading).toEqual({ id: 'h', type: 'section', description: 'Extras' });
  });

  it('keeps the chosen rate where nothing decides it, or nothing is known yet', () => {
    const items = [line({ taxRate: 15 })];
    expect(applySalesTax(items, { typed: null, items: {} })[0].taxRate).toBe(15);
    expect(applySalesTax(items, null)).toBe(items);
  });

  it('falls back to the typed-line answer for an item not asked about yet', () => {
    expect(applySalesTax([line({ catalogItemId: 'new' })], preview)[0].taxRate).toBe(5);
  });

  it('returns the same lines when they are already right', () => {
    const items = [line({ ...vat })];
    expect(applySalesTax(items, preview)).toBe(items);
  });
});
