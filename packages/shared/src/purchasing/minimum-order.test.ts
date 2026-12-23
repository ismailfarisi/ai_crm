import { describe, expect, it } from 'vitest';
import { applyMinimumOrder } from './minimum-order';

describe('applyMinimumOrder', () => {
  it('raises a small need to the minimum and says by how much', () => {
    const r = applyMinimumOrder(22, 1000, { supplierName: 'Foil Works', uom: 'M' });
    expect(r).toMatchObject({ qty: 1000, qtyNeeded: 22, roundedUpToMoq: true, surplusQty: 978 });
    expect(r.note).toBe("Needed 22 m; raised to Foil Works's minimum order of 1,000 m (978 m more than needed)");
  });

  it('leaves a need at or above the minimum alone, with no note', () => {
    expect(applyMinimumOrder(1200, 1000)).toEqual({ qty: 1200, qtyNeeded: 1200, roundedUpToMoq: false, surplusQty: 0 });
    expect(applyMinimumOrder(1000, 1000).roundedUpToMoq).toBe(false);
  });

  it('ignores a missing or zero minimum', () => {
    expect(applyMinimumOrder(5, null).qty).toBe(5);
    expect(applyMinimumOrder(5, 0).qty).toBe(5);
  });
});
