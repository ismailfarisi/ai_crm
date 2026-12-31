import { describe, expect, it } from 'vitest';
import type { QuoteLineItem } from '../quotes/types';
import { stockUnitFor, tradedGoodsOf } from './traded-goods';

const line = (over: Partial<QuoteLineItem>): QuoteLineItem => ({
  id: 'l1',
  type: 'product',
  description: 'Glass jar 250 ml',
  quantity: 5000,
  uom: 'Pieces',
  ...over,
});
const quickCost = {
  materials: [],
  hours: [],
  boughtIn: [],
  overheadPct: 0,
  costedForQuantity: 1,
  trade: { supplierId: 's1', currency: 'USD', unitPrice: 0.5, priceBreaks: [{ fromQuantity: 5000, unitPrice: 0.42 }], minimumOrder: 1000 },
};

describe('tradedGoodsOf', () => {
  it('reads the goods, the supplier and the price this quantity gets', () => {
    expect(tradedGoodsOf(line({ quickCost, leadTimeDays: 30 }))).toEqual({
      name: 'Glass jar 250 ml',
      uom: 'EACH',
      quantity: 5000,
      supplierPrice: 0.42,
      currency: 'USD',
      supplierId: 's1',
      minimumOrder: 1000,
      leadTimeDays: 30,
    });
  });

  it('counts the trading template, and a made product bought from a factory', () => {
    const bought = { supplier_unit_price: 3.5 };
    expect(tradedGoodsOf(line({ templateId: 't', sku: 'bought-in-item', parameters: bought }))?.supplierPrice).toBe(3.5);
    expect(
      tradedGoodsOf(line({ templateId: 't', sku: 'paper-bag', parameters: { ...bought, source: 'buy from factory' } }))?.supplierPrice,
    ).toBe(3.5);
  });

  it('leaves out what the shop makes, what the product list names, and lines with no goods', () => {
    expect(tradedGoodsOf(line({ templateId: 't', sku: 'paper-bag', parameters: { source: 'make in-house', supplier_unit_price: 3 } }))).toBeNull();
    expect(tradedGoodsOf(line({ catalogItemId: 'c', quickCost }))).toBeNull();
    expect(tradedGoodsOf(line({ quickCost: { ...quickCost, trade: null } }))).toBeNull();
    expect(tradedGoodsOf(line({ type: 'note', quickCost }))).toBeNull();
    expect(tradedGoodsOf(line({ description: ' ', quickCost }))).toBeNull();
  });

  it('keeps a measure as a measure and counts everything else', () => {
    expect(['kg', 'm', 'm²', 'Roll', 'Pieces', undefined].map(stockUnitFor)).toEqual(['KG', 'METRE', 'M2', 'EACH', 'EACH', 'EACH']);
  });
});
