import { quoteCorrections, type QuoteLineItem } from '@saas/shared';
import { validateCorrections, suggestCorrections } from './quote-corrections';
import type { Quote } from './entities/quote.entity';

const line: QuoteLineItem = {
  id: 'one',
  type: 'product',
  description: 'Carton',
  quantity: 5,
  unitPrice: 10,
  parameters: { width: 10 },
};
const target = {
  customerId: 'c',
  currency: 'AED',
  createdBy: 'AI',
  status: 'DRAFT',
  items: [line],
} as Quote;
function source(price = 11, id = 's') {
  const after = {
    ...target,
    id,
    quoteNumber: 'Q-1',
    items: [{ ...line, unitPrice: price }],
  };
  const edits = quoteCorrections(target.items, after.items);
  return {
    ...after,
    aiCorrections: validateCorrections(
      target,
      after,
      after.items,
      edits,
      'staff',
    ),
  };
}
it('uses a matching prior price and counts distinct sources without leaking audit fields', () => {
  const next = { ...target, items: [{ ...line, id: 'new' }] };
  expect(
    suggestCorrections(next, [source(), source(), source(11, 'two')]),
  ).toEqual([
    {
      lineId: 'new',
      field: 'unitPrice',
      from: 10,
      to: 11,
      quoteId: 's',
      quoteNumber: 'Q-1',
      support: 2,
    },
  ]);
});
it('skips conflicting or subsequently changed corrections', () => {
  expect(suggestCorrections(target, [source(), source(12, 'two')])).toEqual([]);
  expect(suggestCorrections(target, [{ ...source(), items: [line] }])).toEqual(
    [],
  );
});
it('keeps prices scoped to customer, currency, product details and quantity', () => {
  for (const change of [
    { customerId: 'other' },
    { currency: 'USD' },
    { items: [{ ...line, quantity: 6 }] },
    { items: [{ ...line, parameters: { width: 12 } }] },
  ]) {
    expect(suggestCorrections({ ...target, ...change }, [source()])).toEqual(
      [],
    );
  }
});
it('rejects edits to human quotes and values that only changed during recosting', () => {
  const after = source();
  const edits = quoteCorrections(target.items, after.items);
  expect(() =>
    validateCorrections(
      { ...target, createdBy: 'HUMAN' } as Quote,
      after,
      after.items,
      edits,
      'staff',
    ),
  ).toThrow();
  expect(() =>
    validateCorrections(target, after, target.items, edits, 'staff'),
  ).toThrow();
});
it('ignores notes, new lines and replacements and identifies a cleared discount', () => {
  const items = [{ ...line, discount: 5 }];
  expect(
    quoteCorrections(items, [
      { ...line, type: 'note' },
      { ...line, id: 'new' },
      { ...line, description: 'Different' },
    ]),
  ).toEqual([]);
  expect(quoteCorrections(items, [line])).toEqual([
    { lineId: 'one', field: 'discount', from: 5, to: 0 },
  ]);
});
