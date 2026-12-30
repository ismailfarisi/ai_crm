import { ceilToStep, quoteLineSubtotal, type QuoteLineItem } from '@saas/shared';
import { Button } from '@/components/ui/button';
import { formatMoney } from '@/lib/utils';

/** The quantity a line's price was worked out for, and what it kept there. */
export interface PricedAt {
  quantity: number;
  unitPrice: number;
  /** Fraction of the line's subtotal, or null when it was not priced or already lost money. */
  marginPct: number | null;
}

export interface PriceOffer extends PricedAt {
  /** The unit price for the line's quantity now. */
  offer: number;
}

export function pricedAtOf(line: QuoteLineItem): PricedAt {
  const subtotal = quoteLineSubtotal(line);
  const cost = Number(line.cost?.totalCost);
  const marginPct = subtotal > 0 && Number.isFinite(cost) ? (subtotal - cost) / subtotal : null;
  return {
    quantity: Number(line.quantity) || 0,
    unitPrice: Number(line.unitPrice) || 0,
    marginPct: marginPct !== null && marginPct >= 0 ? marginPct : null,
  };
}

/** The unit price that keeps the margin a quick-costed line had, at a new cost. */
export function priceAtSameMargin(was: PricedAt, unitCost: number, discountPct: number): number | null {
  const keep = (1 - (was.marginPct ?? 1)) * (1 - Math.min(100, Math.max(0, discountPct)) / 100);
  if (!(keep > 0) || !(unitCost > 0)) return null;
  const price = unitCost / keep;
  // To the cent, as people quote; finer only for pieces that cost a few cents.
  return ceilToStep(price, price < 0.5 ? 0.0001 : 0.01);
}

/**
 * What to offer on a template line: the template's own price, unless the line
 * was sold at a margin of the estimator's choosing. Then that margin is kept,
 * or a price agreed at 60 would come back as the template's 195.
 */
export function templateOffer(
  was: PricedAt,
  own: number | undefined,
  unitCost: number | null | undefined,
  discountPct: number,
): number | null {
  const same = unitCost ? priceAtSameMargin(was, unitCost, discountPct) : null;
  if (same === null || own === undefined) return own ?? same;
  // Within 5%: only the template's own rounding between them.
  return Math.abs(own - same) <= same * 0.05 ? own : same;
}

/** Whether the price for the new quantity is worth a line on the screen. */
export function worthOffering(line: QuoteLineItem, offer: PriceOffer | undefined): offer is PriceOffer {
  if (!offer) return false;
  const price = Number(line.unitPrice) || 0;
  return (
    Number(line.quantity) !== offer.quantity &&
    price === offer.unitPrice &&
    Math.abs(offer.offer - price) >= Math.max(0.0001, price * 0.005)
  );
}

/** Finer than a cent only where the price itself is. */
const unitMoney = (value: number, currency: string): string =>
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
    ? formatMoney(value, currency)
    : `${currency} ${Number(value.toFixed(4))}`;

/** Says the price is for another quantity, and offers the one for this quantity. */
export function PriceOfferNote({
  line,
  lineNo,
  offer,
  currency,
  onUse,
  onKeep,
}: {
  line: QuoteLineItem;
  lineNo: number;
  offer: PriceOffer;
  currency: string;
  onUse: () => void;
  onKeep: () => void;
}) {
  const quantity = (value: number) => value.toLocaleString('en-GB');
  const price = unitMoney(offer.offer, currency);
  return (
    <div role="status" className="mt-2 rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-ink">
      <p className="tabular-nums">
        This price was for {quantity(offer.quantity)}. For {quantity(Number(line.quantity) || 0)} it would be {price} each.
      </p>
      <span className="mt-1.5 flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onUse} aria-label={`Line ${lineNo}: use ${price}`}>
          Use {price}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onKeep} aria-label={`Line ${lineNo}: keep its price`}>
          Keep {unitMoney(offer.unitPrice, currency)}
        </Button>
      </span>
    </div>
  );
}
