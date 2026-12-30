import { describe, expect, it } from 'vitest';
import { costQuickLine, isTradedCosting, priceForMargin, QuickCostError, type QuickCostInput } from './quick';
import { costTrade, isTradingTemplate, supplierPriceAt, type TradeInput } from './trade';

const JAR: TradeInput = {
  currency: 'USD',
  unitPrice: 0.6,
  priceBreaks: [
    { fromQuantity: 5000, unitPrice: 0.5 },
    { fromQuantity: 2000, unitPrice: 0.55 },
  ],
  minimumOrder: 1000,
  freight: 900,
  dutyPct: 0.05,
};
const line = (trade: TradeInput, overheadPct = 0): QuickCostInput => ({
  materials: [],
  hours: [],
  boughtIn: [],
  trade,
  overheadPct,
  costedForQuantity: 1,
});
const NOTHING = { materials: {}, workCenters: {} };

describe('goods bought and resold', () => {
  it("takes the best of the supplier's prices the quantity reaches", () => {
    expect([500, 1999, 2000, 4999, 5000, 9000].map((q) => supplierPriceAt(JAR, q))).toEqual([0.6, 0.6, 0.55, 0.55, 0.5, 0.5]);
  });

  it('lands the goods: the supplier’s currency, freight once, duty on both', () => {
    // 10,000 × 0.5 USD × 3.6725 = 18,362.50; duty is 5% of that and the 900 of freight.
    expect(costTrade(JAR, 10_000, 3.6725)).toEqual({
      supplierPrice: 0.5,
      rate: 3.6725,
      goods: 18_362.5,
      freight: 900,
      duty: 963.13,
      total: 20_225.63,
      leftOver: 0,
      leftOverCost: 0,
    });
  });

  it('says what a minimum order leaves on the shelf, and does not hide it in the cost', () => {
    const cost = costTrade(JAR, 300, 1);
    expect(cost.leftOver).toBe(700);
    expect(cost.leftOverCost).toBe(420);
    expect(cost.goods).toBe(180);
  });

  it('sells part of a roll', () => {
    expect(costQuickLine(line({ unitPrice: 40 }), NOTHING, 2.5).totalCost).toBe(100);
  });

  it('adds overhead, keeps freight whole when the quantity changes, and shows as bought in', () => {
    const cost = costQuickLine(line(JAR, 0.05), NOTHING, 2000, undefined, 3.6725);
    expect(cost.trade?.freight).toBe(900);
    expect(cost.boughtInCost).toBe(cost.trade?.total);
    expect(cost.totalCost).toBeCloseTo(cost.trade!.total * 1.05, 2);
  });

  it('gives no cost when the supplier’s currency has no rate', () => {
    expect(() => costQuickLine(line(JAR), NOTHING, 100, undefined, null)).toThrow(QuickCostError);
  });

  it('knows a line that is only bought from one the shop works on', () => {
    expect(isTradedCosting(line(JAR))).toBe(true);
    expect(isTradedCosting({ ...line(JAR), hours: [{ workCenterId: 'w', hours: 1 }] })).toBe(false);
    expect(isTradedCosting({ ...line(JAR), trade: null })).toBe(false);
  });

  it('knows the trading template and its copies', () => {
    expect(['bought-in-item', 'bought-in-item-2', 'bought-in-items', 'paper-bag', null].map(isTradingTemplate)).toEqual([
      true, true, false, false, false,
    ]);
  });

  it('prices a very cheap piece finer than a cent', () => {
    expect(priceForMargin(0.036, 0.2)).toBe(0.045);
    expect(priceForMargin(0.0333, 0.2)).toBe(0.0417);
    expect(priceForMargin(3.921, 0.2)).toBe(4.91);
  });
});
