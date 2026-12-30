import type { QuoteDto } from '@saas/shared';

type SearchableQuote = Pick<QuoteDto, 'title' | 'quoteNumber' | 'customerName' | 'items'>;

/**
 * Lower case, with sizes written one way: "200 × 150 × 60mm", "200 X 150 x 60"
 * and "200x150x60" all read as "200x150x60".
 */
const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/×/g, 'x')
    .replace(/(\d)\s*(?:mm|cm|m)?\s*x\s*(?=\d)/g, '$1x')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The quotes that hold every word typed, in the title, number, customer or
 * any line. An old quote is remembered by what was in it ("rigid", "200x150")
 * more often than by its number.
 */
export function searchQuotes<T extends SearchableQuote>(quotes: T[], search: string): T[] {
  const words = normalise(search).split(' ').filter(Boolean);
  if (words.length === 0) return quotes;
  return quotes.filter((quote) => {
    const haystack = normalise(
      [
        quote.title,
        quote.quoteNumber,
        quote.customerName,
        ...(quote.items ?? []).flatMap((line) => [line.description, line.sku]),
      ]
        .filter(Boolean)
        .join(' \n '),
    );
    return words.every((word) => haystack.includes(word));
  });
}
