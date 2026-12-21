import type { QuoteLineItem } from './types';

export const correctionFields = ['quantity', 'unitPrice', 'discount'] as const;
export type CorrectionField = typeof correctionFields[number];
export interface QuoteCorrection {
  lineId: string;
  field: CorrectionField;
  from: number;
  to: number;
}
export interface QuoteSuggestion extends QuoteCorrection {
  quoteId: string;
  quoteNumber: string | null;
  support: number;
}

// Only compare like-for-like products. Template versions and dimensions
// affect pricing, and the same product can be sold in different units.
export function correctionProduct(line: QuoteLineItem): string | null {
  if (line.type !== 'product') return null;
  const description = line.description?.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!line.catalogItemId && !line.templateId && !description) return null;
  return JSON.stringify([
    line.catalogItemId, line.templateId, line.templateVersion,
    Object.entries(line.parameters ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
    line.uom?.trim().toLowerCase(), line.sku, description,
  ]);
}

export function correctionValue(line: QuoteLineItem, field: CorrectionField) {
  return field === 'discount' ? line.discount ?? 0 : line[field];
}

export function quoteCorrections(before: QuoteLineItem[], after: QuoteLineItem[]): QuoteCorrection[] {
  const original = new Map(before.map(line => [line.id, line]));
  const edits: QuoteCorrection[] = [];
  for (const line of after) {
    const prior = original.get(line.id);
    if (!line.id || !prior || !correctionProduct(line) || correctionProduct(line) !== correctionProduct(prior)) continue;
    for (const field of correctionFields) {
      const from = correctionValue(prior, field);
      const to = correctionValue(line, field);
      if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) ||
          !Number.isFinite(to) || from === to || from < 0 || to < 0 ||
          (field === 'quantity' && !to) || (field === 'discount' && to > 100)) continue;
      edits.push({ lineId: line.id, field, from, to });
    }
  }
  return edits;
}
