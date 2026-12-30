import { isTradingTemplate, supplierPriceAt } from '../costing/trade';
import type { MaterialUom } from '../costing/types';
import type { QuoteLineItem } from '../quotes/types';

/** Something on a quote line that is bought finished and passed on to the customer. */
export interface TradedGoods {
  /** What the customer knows it by, and so what it is called on the shelf. */
  name: string;
  uom: MaterialUom;
  quantity: number;
  /** What the supplier charges for one at this quantity, in `currency`. */
  supplierPrice: number;
  /** Null: the books' own currency. */
  currency: string | null;
  supplierId: string | null;
  minimumOrder: number | null;
  leadTimeDays: number | null;
}

const MEASURES: Record<string, MaterialUom> = {
  kg: 'KG',
  m: 'METRE',
  'linear m': 'METRE',
  'm²': 'M2',
  'm³': 'M3',
  sheet: 'SHEET',
};

/** The unit goods are kept in stock by. A roll, a box or a piece is one of something. */
export function stockUnitFor(uom: string | null | undefined): MaterialUom {
  return MEASURES[uom?.trim() ?? ''] ?? 'EACH';
}

/**
 * What a line buys and resells, or null when the shop makes it. Goods from the
 * product list are not told from here: the list says which are kept in stock.
 */
export function tradedGoodsOf(item: QuoteLineItem): TradedGoods | null {
  const name = item.description?.trim();
  if ((item.type ?? 'product') !== 'product' || item.catalogItemId || !name) return null;
  const quantity = Number(item.quantity) || 0;
  const goods = { name, uom: stockUnitFor(item.uom), quantity, leadTimeDays: item.leadTimeDays ?? null };

  const trade = item.quickCost?.trade;
  if (trade) {
    return {
      ...goods,
      supplierPrice: supplierPriceAt(trade, quantity),
      currency: trade.currency || null,
      supplierId: trade.supplierId || null,
      minimumOrder: trade.minimumOrder || null,
    };
  }

  // A template line: the trading template, or one the shop could make but buys in.
  const parameters = item.parameters ?? {};
  const price = Number(parameters.supplier_unit_price);
  const boughtIn = isTradingTemplate(item.sku) || parameters.source === 'buy from factory';
  if (!item.templateId || !boughtIn || !(price > 0)) return null;
  return { ...goods, supplierPrice: price, currency: null, supplierId: null, minimumOrder: null };
}
