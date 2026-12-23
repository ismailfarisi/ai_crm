/**
 * Moving-average stock valuation.
 *
 * Kept pure and shared so the receiving screen can show what a receipt will do
 * to the average cost before anyone commits it, and the API can compute the
 * same number on save. The browser copy is a preview; the server copy is what
 * gets stored.
 */

/** Why stock moved. The ledger is append-only; this is the vocabulary. */
export type StockMovementType =
  | 'RECEIPT'
  | 'ISSUE'
  | 'ADJUSTMENT'
  | 'RETURN'
  | 'TRANSFER'
  /** No quantity moves; the average rises by `unitCost` (a landed cost). */
  | 'REVALUATION';

export const STOCK_MOVEMENT_TYPES: StockMovementType[] = [
  'RECEIPT',
  'ISSUE',
  'ADJUSTMENT',
  'RETURN',
  'TRANSFER',
  'REVALUATION',
];

/** What a movement was caused by, so a quantity can always be explained. */
export type StockReferenceType =
  | 'GOODS_RECEIPT'
  | 'PURCHASE_ORDER'
  | 'WORK_ORDER'
  | 'DELIVERY_NOTE'
  | 'SUPPLIER_BILL'
  | 'MANUAL';

/**
 * Quantities and unit costs are held at 4dp, matching `Material.costPerUom`
 * and `SupplierMaterial.unitCost`. A unit cost gets divided (sheets into
 * pieces, kilos into grams) before being multiplied back up by an order
 * quantity, and rounding to two places there compounds.
 */
export const COST_DP = 4;
export const QTY_DP = 4;

const round = (value: number, dp: number): number => {
  const factor = 10 ** dp;
  // `Number.EPSILON` nudges values that land exactly on a rounding boundary in
  // binary float (0.615 stored as 0.6149999…) up to where a person expects.
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

export const roundCost = (value: number): number => round(value, COST_DP);
export const roundQty = (value: number): number => round(value, QTY_DP);

export interface StockPosition {
  qtyOnHand: number;
  avgUnitCost: number;
}

export interface ReceiptValuation extends StockPosition {
  /** What the received goods were worth, at the price actually paid. */
  receiptValue: number;
  /**
   * Change in the value of stock on hand, as qty × the rounded average.
   *
   * Not what a receipt posts: that is `receiptValue`, the price actually paid.
   * The two differ by the rounding in a four-place average, and posting this
   * one would leave that rounding stranded in goods-received-not-invoiced
   * when the supplier's bill clears the exact figure. It is what an *issue*
   * posts, where no bill will ever come to clear it.
   */
  valueDelta: number;
}

/**
 * Folds a receipt into a position.
 *
 * The weighted average is the whole point: stock bought at two prices cannot
 * be told apart on the shelf, so the cost of what leaves has to be the blend
 * of what came in.
 *
 *   newAvg = (qtyOnHand × avgUnitCost + qtyReceived × unitCost) / totalQty
 *
 * Two cases are deliberately not averaged:
 *
 * - Nothing on hand: the new average *is* the price just paid. Averaging
 *   against a stale cost on a zero balance would carry a dead number forward.
 * - Stock currently negative (issued more than was received, which the
 *   adjustment path allows): averaging across the sign change produces a
 *   meaningless figure, so the incoming price wins outright.
 */
export function applyReceipt(
  position: StockPosition,
  qtyReceived: number,
  unitCost: number,
): ReceiptValuation {
  if (!(qtyReceived > 0)) {
    throw new RangeError('Received quantity must be above zero');
  }
  if (unitCost < 0) {
    throw new RangeError('Unit cost cannot be negative');
  }

  const qtyBefore = position.qtyOnHand;
  const qtyAfter = roundQty(qtyBefore + qtyReceived);
  const receiptValue = roundCost(qtyReceived * unitCost);

  const avgUnitCost =
    qtyBefore <= 0
      ? roundCost(unitCost)
      : roundCost((qtyBefore * position.avgUnitCost + qtyReceived * unitCost) / qtyAfter);

  // Signed: stock that has gone negative is carried at a negative value (that
  // is what its issues posted), so coming back up from below zero has to be
  // measured from there, not from nothing.
  const valueBefore = roundCost(qtyBefore * position.avgUnitCost);
  const valueAfter = roundCost(qtyAfter * avgUnitCost);

  return {
    qtyOnHand: qtyAfter,
    avgUnitCost,
    receiptValue,
    valueDelta: roundCost(valueAfter - valueBefore),
  };
}

/**
 * Takes stock out at the current average.
 *
 * The average does not move on the way out — that is what makes it a *moving*
 * average rather than a running recalculation. Issuing more than is on hand is
 * allowed here rather than refused, because the physical stock has already
 * gone; the resulting negative balance is a signal to go and count, not a
 * state to forbid at the arithmetic layer.
 */
export function applyIssue(position: StockPosition, qtyIssued: number): ReceiptValuation {
  if (!(qtyIssued > 0)) {
    throw new RangeError('Issued quantity must be above zero');
  }

  const qtyAfter = roundQty(position.qtyOnHand - qtyIssued);
  const issueValue = roundCost(qtyIssued * position.avgUnitCost);

  return {
    qtyOnHand: qtyAfter,
    avgUnitCost: position.avgUnitCost,
    receiptValue: issueValue,
    valueDelta: roundCost(-issueValue),
  };
}

/**
 * Whether a receipt of `qty` against a line is acceptable.
 *
 * Suppliers routinely send a little over or under. `tolerancePct` is the
 * tenant's own allowance; without it, every short delivery would need an
 * order amendment before the goods could be booked in.
 */
export function isReceiptWithinTolerance(
  qtyOrdered: number,
  qtyAlreadyReceived: number,
  qtyNow: number,
  tolerancePct: number,
): boolean {
  const permitted = qtyOrdered * (1 + Math.max(0, tolerancePct));
  return roundQty(qtyAlreadyReceived + qtyNow) <= roundQty(permitted);
}

/** Stock is low when what is on hand, less what is spoken for, is at or below the trigger. */
export function needsReorder(
  item: { qtyOnHand: number; qtyReserved: number; qtyOnOrder: number; reorderPoint: number | null },
): boolean {
  if (item.reorderPoint == null) return false;
  const available = item.qtyOnHand - item.qtyReserved + item.qtyOnOrder;
  return roundQty(available) <= item.reorderPoint;
}

/**
 * Replays a movement ledger into a position.
 *
 * `stock_items` is a cached projection of `stock_movements`; this is the
 * function that proves the two agree. A divergence means something wrote a
 * quantity without recording why, which is the bug worth catching early.
 */
export function replayMovements(
  movements: { type: StockMovementType; qtyDelta: number; unitCost: number }[],
): StockPosition {
  let position: StockPosition = { qtyOnHand: 0, avgUnitCost: 0 };

  for (const movement of movements) {
    if (movement.type === 'REVALUATION') {
      position = revalue(position, movement.unitCost);
      continue;
    }
    if (movement.qtyDelta > 0) {
      const next = applyReceipt(position, movement.qtyDelta, movement.unitCost);
      position = { qtyOnHand: next.qtyOnHand, avgUnitCost: next.avgUnitCost };
    } else if (movement.qtyDelta < 0) {
      const next = applyIssue(position, -movement.qtyDelta);
      position = { qtyOnHand: next.qtyOnHand, avgUnitCost: next.avgUnitCost };
    }
  }

  return position;
}

/* ------------------------------------------------------------------ *
 * Landed cost
 * ------------------------------------------------------------------ */

/**
 * Raises the average of the stock on hand by `unitIncrease` per unit: duty,
 * freight or clearing that arrived on a later bill. No quantity moves. With
 * nothing on hand there is nothing to carry it, so the position is unchanged.
 */
export function revalue(position: StockPosition, unitIncrease: number): StockPosition {
  if (!(position.qtyOnHand > 0)) return { ...position };
  return {
    qtyOnHand: position.qtyOnHand,
    avgUnitCost: roundCost(position.avgUnitCost + unitIncrease),
  };
}

/**
 * Splits an amount across lines in proportion to their weights (received
 * value), to the cent, the last line taking the rounding so the parts add up
 * exactly. Lines with no weight get nothing; all-zero weights split nothing.
 */
export function allocateByWeight<T extends { weight: number }>(
  amount: number,
  lines: T[],
): (T & { share: number })[] {
  const cents = Math.round(amount * 100);
  const total = lines.reduce((s, l) => s + Math.max(0, l.weight), 0);
  if (!(total > 0)) return lines.map((l) => ({ ...l, share: 0 }));
  let given = 0;
  const weighted = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.weight > 0);
  const last = weighted[weighted.length - 1]?.i;
  return lines.map((l, i) => {
    if (!(l.weight > 0)) return { ...l, share: 0 };
    const part = i === last ? cents - given : Math.round((cents * l.weight) / total);
    given += part;
    return { ...l, share: part / 100 };
  });
}

/**
 * How much of a landed cost the stock still on hand can carry.
 *
 * `share` is what one purchase's goods at one location attract; `receivedQty`
 * is how many of them came in there. Stock is a moving average, so which
 * units left cannot be told apart: the part of the delivery still on the
 * shelf is taken as `min(on hand, received)`. That part raises the average of
 * everything on hand (the per-unit increase is rounded to the 4dp an average
 * is held at); the rest went out already, to jobs and deliveries, and is a
 * cost of what was sold.
 *
 * `toStock` is exactly what the stock valuation rises by (qty on hand × the
 * per-unit increase, to the cent), so the inventory account and the shelf
 * move together; `toCostOfSales` is the remainder, so the two always add up to
 * `share`.
 */
export function splitLandedCost(
  position: StockPosition,
  receivedQty: number,
  share: number,
): { unitIncrease: number; toStock: number; toCostOfSales: number } {
  const onHand = Math.max(0, position.qtyOnHand);
  const carried = Math.min(onHand, Math.max(0, receivedQty));
  const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  if (!(carried > 0) || !(receivedQty > 0) || !(share > 0)) {
    return { unitIncrease: 0, toStock: 0, toCostOfSales: money(share) };
  }
  const onShelf = money((share * carried) / receivedQty);
  const unitIncrease = roundCost(onShelf / onHand);
  const toStock = money(onHand * unitIncrease);
  return { unitIncrease, toStock, toCostOfSales: money(share - toStock) };
}
