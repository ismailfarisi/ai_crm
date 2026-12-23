import { describe, expect, it } from 'vitest';
import { allocateByWeight, replayMovements, revalue, splitLandedCost } from './valuation';

describe('allocateByWeight', () => {
  it('splits by weight to the cent, and the parts add up', () => {
    const parts = allocateByWeight(100, [
      { id: 'a', weight: 1 },
      { id: 'b', weight: 1 },
      { id: 'c', weight: 1 },
    ]);
    expect(parts.map((p) => p.share)).toEqual([33.33, 33.33, 33.34]);
  });

  it('gives nothing to a line with no weight', () => {
    const parts = allocateByWeight(50, [
      { id: 'a', weight: 300 },
      { id: 'b', weight: 0 },
      { id: 'c', weight: 100 },
    ]);
    expect(parts.map((p) => p.share)).toEqual([37.5, 0, 12.5]);
  });
});

describe('splitLandedCost', () => {
  it('puts it all on the shelf when the whole delivery is still there', () => {
    // 1,000 m of foil at 0.50 on hand; 120 of duty and freight on it.
    expect(splitLandedCost({ qtyOnHand: 1000, avgUnitCost: 0.5 }, 1000, 120)).toEqual({
      unitIncrease: 0.12,
      toStock: 120,
      toCostOfSales: 0,
    });
  });

  it('expenses the share of what was already used', () => {
    // 400 of the 1,000 received are left: 40% of the cost stays in stock.
    expect(splitLandedCost({ qtyOnHand: 400, avgUnitCost: 0.5 }, 1000, 120)).toEqual({
      unitIncrease: 0.12,
      toStock: 48,
      toCostOfSales: 72,
    });
  });

  it('spreads the shelf share over everything on hand, from any delivery', () => {
    // 1,500 on hand, 1,000 of them from this delivery: 120 over 1,500 units.
    const r = splitLandedCost({ qtyOnHand: 1500, avgUnitCost: 0.5 }, 1000, 120);
    expect(r.unitIncrease).toBe(0.08);
    expect(r.toStock + r.toCostOfSales).toBe(120);
  });

  it('sends everything to cost of sales when nothing is on hand', () => {
    expect(splitLandedCost({ qtyOnHand: 0, avgUnitCost: 0.5 }, 1000, 120)).toEqual({
      unitIncrease: 0,
      toStock: 0,
      toCostOfSales: 120,
    });
    expect(splitLandedCost({ qtyOnHand: -5, avgUnitCost: 0.5 }, 10, 3).toCostOfSales).toBe(3);
  });
});

describe('revaluation in the movement ledger', () => {
  it('replays a revaluation as a rise in the average, with no quantity', () => {
    const position = replayMovements([
      { type: 'RECEIPT', qtyDelta: 1000, unitCost: 0.5 },
      { type: 'ISSUE', qtyDelta: -600, unitCost: 0 },
      { type: 'REVALUATION', qtyDelta: 0, unitCost: 0.12 },
    ]);
    expect(position).toEqual({ qtyOnHand: 400, avgUnitCost: 0.62 });
  });

  it('leaves an empty position alone', () => {
    expect(revalue({ qtyOnHand: 0, avgUnitCost: 0.5 }, 0.1)).toEqual({ qtyOnHand: 0, avgUnitCost: 0.5 });
  });
});
