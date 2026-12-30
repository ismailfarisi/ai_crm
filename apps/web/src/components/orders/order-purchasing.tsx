'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ShoppingCart } from 'lucide-react';
import { PERMISSIONS, uomWord, type MaterialUom, type SalesOrderDto } from '@saas/shared';
import { Button } from '@/components/ui/button';
import { useCreatePurchaseOrder, useSuggestPurchaseOrders } from '@/hooks/use-purchase-orders';
import type { PurchaseSuggestionDto } from '@/lib/api/endpoints/purchasing';
import { useCan } from '@/lib/session-context';
import { formatMoney, formatUnitPrice } from '@/lib/utils';

const amount = (qty: number, uom: string) =>
  `${qty.toLocaleString('en-GB', { maximumFractionDigits: 3 })} ${uomWord(uom as MaterialUom, qty)}`;

/**
 * What an order needs from suppliers: the goods it resells and the material it
 * is made from, one draft purchase order to a supplier. Worked out when asked,
 * and again after each order, which then leaves out what is already ordered.
 */
export function OrderPurchasing({ order }: { order: SalesOrderDto }) {
  const canOrder = useCan({ permission: PERMISSIONS.PURCHASE_ORDER_CREATE });
  const canSeeQuote = useCan({ permission: PERMISSIONS.QUOTE_READ });
  const suggest = useSuggestPurchaseOrders();
  const create = useCreatePurchaseOrder();
  const [plan, setPlan] = useState<PurchaseSuggestionDto | null>(null);
  const [buying, setBuying] = useState<string | null>(null);

  if (!canOrder || !canSeeQuote || !order.quoteId || order.status === 'CANCELLED' || order.status === 'CLOSED') return null;

  const work = async () => setPlan(await suggest.mutateAsync({ quoteId: order.quoteId, salesOrderId: order.id }));
  const buy = async (from: PurchaseSuggestionDto['orders'][number]) => {
    setBuying(from.supplierId);
    try {
      await create.mutateAsync({
        supplierId: from.supplierId,
        expectedDate: null,
        notes: null,
        sourceQuoteId: order.quoteId,
        salesOrderId: order.id,
        lines: from.lines.map((line) => ({
          materialId: line.materialId,
          description: line.description,
          qtyOrdered: line.qtyOrdered,
          uom: line.uom as MaterialUom,
          unitCost: line.unitCost,
        })),
      });
      await work();
    } catch {
      // Said by the hook; the list stays so it can be tried again.
    } finally {
      setBuying(null);
    }
  };

  return (
    <section className="mb-6 rounded-2xl border border-border bg-surface" aria-labelledby="buying-heading">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 id="buying-heading" className="text-sm font-medium text-ink">
          What to buy
        </h2>
        <Button size="sm" variant="secondary" loading={suggest.isPending} onClick={() => void work().catch(() => undefined)}>
          <ShoppingCart className="size-4" aria-hidden />
          {plan ? 'Work it out again' : 'Work out what to buy'}
        </Button>
      </div>
      {!plan ? (
        <p className="px-4 py-3 text-sm text-ink-subtle">Lists the goods and material this order needs, by supplier.</p>
      ) : (
        <div className="divide-y divide-line">
          {plan.orders.length === 0 && plan.unsourced.length === 0 && (
            <p className="px-4 py-3 text-sm text-ink-subtle">
              {plan.ordered.length ? 'Everything this order needs is on a purchase order.' : 'This order needs nothing from a supplier.'}
            </p>
          )}
          {plan.orders.map((from) => (
            <div key={from.supplierId} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-ink">
                  {from.supplierName}
                  <span className="ms-2 font-normal text-ink-muted tabular-nums">{formatMoney(from.totalAmount, from.currency)}</span>
                </h3>
                <Button size="sm" variant="outline" loading={buying === from.supplierId} disabled={create.isPending} onClick={() => void buy(from)}>
                  Create draft order
                </Button>
              </div>
              <ul className="space-y-1 text-sm text-ink">
                {from.lines.map((line) => (
                  <li key={line.materialId} className="flex flex-wrap justify-between gap-x-3">
                    <span>
                      {line.description}
                      {line.note && <span className="block text-xs text-ink-muted">{line.note}</span>}
                    </span>
                    <span className="tabular-nums text-ink-muted">
                      {amount(line.qtyOrdered, line.uom)} at {formatUnitPrice(line.unitCost, from.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {plan.unsourced.length > 0 && (
            <div className="space-y-2 px-4 py-3">
              <h3 className="text-sm font-medium text-ink">Needs a supplier</h3>
              <ul className="space-y-1 text-sm text-ink">
                {plan.unsourced.map((item) => (
                  <li key={item.materialId ?? item.materialName}>
                    <span className="flex flex-wrap justify-between gap-x-3">
                      <span>{item.materialName}</span>
                      <span className="tabular-nums text-ink-muted">{amount(item.purchaseUnits, item.uom)}</span>
                    </span>
                    <span className="block text-xs text-ink-muted">{item.reason}</span>
                  </li>
                ))}
              </ul>
              <Link href="/purchasing/suppliers" className="text-xs text-brand underline-offset-2 hover:underline">
                Open suppliers
              </Link>
            </div>
          )}
          {plan.ordered.length > 0 && (
            <p className="px-4 py-3 text-xs text-ink-muted">
              Already ordered for this job:{' '}
              {plan.ordered.map((item) => `${amount(item.qtyOrdered, item.uom)} of ${item.materialName}`).join(', ')}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
