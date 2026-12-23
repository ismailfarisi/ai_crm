/**
 * Rounding a suggested order quantity up to what the supplier will sell.
 *
 * A supplier's minimum order quantity can turn 22 m of foil into 1,000 m.
 * That may be the right call, but it must never be silent: the line has to
 * say what was needed, what is being ordered and how much will be left over,
 * or the total looks wrong and the surplus sits on a shelf unexplained.
 */
export interface MinimumOrderResult {
  /** What to order: the need, or the minimum when the need is below it. */
  qty: number;
  /** What the demand actually called for. */
  qtyNeeded: number;
  roundedUpToMoq: boolean;
  /** Ordered beyond the need because of the minimum. 0 when not rounded. */
  surplusQty: number;
  /** For the person reviewing the suggestion. Absent when nothing changed. */
  note?: string;
}

const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10_000) / 10_000;
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });

export function applyMinimumOrder(
  qtyNeeded: number,
  minOrderQty: number | null | undefined,
  context: { supplierName?: string | null; uom?: string | null } = {},
): MinimumOrderResult {
  const needed = round4(Math.max(0, qtyNeeded));
  const moq = minOrderQty != null && Number(minOrderQty) > 0 ? round4(Number(minOrderQty)) : null;
  if (moq == null || needed >= moq) {
    return { qty: needed, qtyNeeded: needed, roundedUpToMoq: false, surplusQty: 0 };
  }
  const unit = context.uom ? ` ${context.uom.toLowerCase()}` : '';
  const surplus = round4(moq - needed);
  const who = context.supplierName ? `${context.supplierName}'s` : 'the supplier’s';
  return {
    qty: moq,
    qtyNeeded: needed,
    roundedUpToMoq: true,
    surplusQty: surplus,
    note: `Needed ${fmt(needed)}${unit}; raised to ${who} minimum order of ${fmt(moq)}${unit} (${fmt(surplus)}${unit} more than needed)`,
  };
}
