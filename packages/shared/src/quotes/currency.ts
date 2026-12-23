import { ceilToStep, UNIT_PRICE_STEP } from '../costing/engine';
import { quoteLineSubtotal, type QuoteLineCostSnapshot, type QuoteLineItem } from './types';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

/** A line's cost restated in another currency: every amount times `factor`. */
export function convertLineCost(cost: QuoteLineCostSnapshot, factor: number): QuoteLineCostSnapshot {
  if (factor === 1) return cost;
  const next: QuoteLineCostSnapshot = {
    ...cost,
    unitCost: round4(Number(cost.unitCost) * factor),
    totalCost: round2(Number(cost.totalCost) * factor),
  };
  for (const part of [
    'materialCost',
    'machineCost',
    'laborCost',
    'toolingCost',
    'overheadCost',
    'boughtInCost',
  ] as const) {
    if (next[part] != null) next[part] = round2(Number(next[part]) * factor);
  }
  return next;
}

/**
 * A quote line restated in another currency.
 *
 * The catalog is kept in the organisation's base currency; a quote can be in
 * the customer's. Putting the catalog's figures on such a quote unchanged
 * sells an AED 9.35 box for $9.35 and shows a margin that is not there.
 *
 * `factor` is how much of the new currency one unit of the old one is worth.
 * The price goes up to the next price step, as template prices do.
 */
export function convertQuoteLine(line: QuoteLineItem, factor: number): QuoteLineItem {
  if (line.type !== 'product' || factor === 1) return line;
  const next: QuoteLineItem = {
    ...line,
    unitPrice: ceilToStep((Number(line.unitPrice) || 0) * factor, UNIT_PRICE_STEP),
  };
  if (line.cost) next.cost = convertLineCost(line.cost, factor);
  next.subtotal = quoteLineSubtotal(next);
  return next;
}
