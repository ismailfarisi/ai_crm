import type { QuoteLineItem } from './types';

/** The tax a line gets from the organisation's tax rules. */
export interface LineTaxDecision {
  taxCodeId: string;
  taxCode: string;
  taxRate: number;
  taxReverseCharge: boolean;
}

/**
 * What saving a quote for a customer will tax its lines at. Null where no rule
 * or item code decides, which leaves the rate to whoever writes the quote.
 */
export interface SalesTaxPreviewDto {
  /** Typed and template lines, which carry no tax code of their own. */
  typed: LineTaxDecision | null;
  /** By catalog item id. */
  items: Record<string, LineTaxDecision | null>;
}

/** What the rules decide for one line, or null when the choice is a person's. */
export function salesTaxFor(
  line: Pick<QuoteLineItem, 'type' | 'catalogItemId'>,
  preview: SalesTaxPreviewDto | null | undefined,
): LineTaxDecision | null {
  if (!preview || (line.type ?? 'product') !== 'product') return null;
  const own = line.catalogItemId ? preview.items[line.catalogItemId] : undefined;
  return own === undefined ? preview.typed : own;
}

/**
 * Lines at the tax the server will store. Without it the editor showed 0% and
 * a total that jumped by the VAT on the first save. Returns the same array
 * when nothing changes.
 */
export function applySalesTax(
  items: QuoteLineItem[],
  preview: SalesTaxPreviewDto | null | undefined,
): QuoteLineItem[] {
  if (!preview) return items;
  let changed = false;
  const next = items.map((item) => {
    const tax = salesTaxFor(item, preview);
    if (
      !tax ||
      (item.taxCodeId === tax.taxCodeId &&
        Number(item.taxRate) === tax.taxRate &&
        Boolean(item.taxReverseCharge) === tax.taxReverseCharge)
    ) {
      return item;
    }
    changed = true;
    return { ...item, ...tax };
  });
  return changed ? next : items;
}
