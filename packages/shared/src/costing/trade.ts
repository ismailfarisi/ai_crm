/**
 * Goods bought and resold with no making: what the supplier charges, in the
 * supplier's currency, and what it takes to land them.
 */
export interface TradePriceBreak {
  /** The supplier's price from this quantity up. */
  fromQuantity: number;
  unitPrice: number;
}

export interface TradeInput {
  supplierId?: string | null;
  /** Kept beside the id, so an old quote still names who it was priced from. */
  supplierName?: string | null;
  /** What the supplier charges in. Empty: the books' own currency. */
  currency?: string | null;
  unitPrice: number;
  priceBreaks?: TradePriceBreak[];
  /** The least the supplier sells. */
  minimumOrder?: number | null;
  /** Freight for the whole order, in the books' currency. */
  freight?: number | null;
  /** Customs duty, 0-1 of goods and freight together. */
  dutyPct?: number | null;
}

/** What a trade costs for one quantity, in the books' currency unless said otherwise. */
export interface TradeCost {
  /** The supplier's price at this quantity, in the supplier's currency. */
  supplierPrice: number;
  /** How much of the books' currency one unit of the supplier's is worth. */
  rate: number;
  goods: number;
  freight: number;
  duty: number;
  total: number;
  /** How many more the supplier's minimum makes the shop buy; 0 when the line covers it. */
  leftOver: number;
  /** What those cost before freight and duty. Not in `total`: they stay in stock. */
  leftOverCost: number;
}

/** The starter template for goods resold as bought, and copies of it. */
export const TRADING_TEMPLATE_KEY = 'bought-in-item';

export function isTradingTemplate(templateKey: string | null | undefined): boolean {
  return new RegExp(`^${TRADING_TEMPLATE_KEY}(-\\d+)?$`).test(templateKey ?? '');
}

/** What the supplier charges for one at this quantity: the best break it reaches. */
export function supplierPriceAt(trade: Pick<TradeInput, 'unitPrice' | 'priceBreaks'>, quantity: number): number {
  let best: TradePriceBreak | null = null;
  for (const row of trade.priceBreaks ?? []) {
    if (row.fromQuantity <= quantity && (!best || row.fromQuantity > best.fromQuantity)) best = row;
  }
  return best?.unitPrice ?? trade.unitPrice;
}

const money = (value: number): number => Math.round(value * 100) / 100;

export function costTrade(trade: TradeInput, quantity: number, rate: number): TradeCost {
  const supplierPrice = supplierPriceAt(trade, quantity);
  const goods = supplierPrice * rate * quantity;
  const freight = Number(trade.freight) || 0;
  const duty = (goods + freight) * (Number(trade.dutyPct) || 0);
  const leftOver = Math.max(0, (Number(trade.minimumOrder) || 0) - quantity);
  return {
    supplierPrice,
    rate,
    goods: money(goods),
    freight: money(freight),
    duty: money(duty),
    total: money(goods + freight + duty),
    leftOver,
    leftOverCost: money(leftOver * supplierPrice * rate),
  };
}
