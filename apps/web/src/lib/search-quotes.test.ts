import { describe, expect, it } from 'vitest';
import type { QuoteDto } from '@saas/shared';
import { searchQuotes } from './search-quotes';

const quote = (id: string, title: string, customerName: string, lines: string[]) =>
  ({
    id,
    title,
    quoteNumber: `QT-${id}`,
    customerName,
    items: lines.map((description, i) => ({ id: `${id}-${i}`, type: 'product', description, sku: `SKU-${id}-${i}` })),
  }) as unknown as QuoteDto;

const quotes = [
  quote('1', 'Gift set', 'Larkspur Foods', ['Rigid box 200 × 150 × 60mm', 'Foam insert']),
  quote('2', 'Mailers', 'Brightwater', ['Folding carton 90x90x40']),
];
const found = (text: string) => searchQuotes(quotes, text).map((q) => q.id);

describe('searchQuotes', () => {
  it('finds a quote by what is in its lines, not only its title', () => {
    expect(found('rigid')).toEqual(['1']);
    expect(found('carton')).toEqual(['2']);
    expect(found('sku-2-0')).toEqual(['2']);
  });

  it('reads a size however it is typed', () => {
    for (const size of ['200x150x60', '200 x 150', '200X150 X60', '200 × 150 × 60mm']) expect(found(size)).toEqual(['1']);
    expect(found('90 × 90')).toEqual(['2']);
  });

  it('needs every word, across title, number, customer and lines', () => {
    expect(found('larkspur foam')).toEqual(['1']);
    expect(found('larkspur carton')).toEqual([]);
    expect(found('qt-2')).toEqual(['2']);
  });

  it('returns everything for an empty search', () => {
    expect(found('  ')).toEqual(['1', '2']);
  });
});
