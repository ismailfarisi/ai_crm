import { In, IsNull, type EntityManager } from 'typeorm';
import type { JobCostSourceDto } from '@saas/shared';
import { DeliveryNote } from '../credits/entities/credit-note.entity';
import { ExpenseClaim } from '../finance/entities/expense-claim.entity';
import { fxRateFor } from '../finance/fx';
import { StockMovement } from '../inventory/entities/stock-movement.entity';
import {
  SupplierBill,
  SupplierBillLine,
} from '../payables/entities/supplier-bill.entity';
import { PurchaseOrderLine } from '../purchasing/entities/purchase-order-line.entity';
import { PurchaseOrder } from '../purchasing/entities/purchase-order.entity';
import { TaxCode } from '../tax/entities/tax.entity';

/*
 * What customer orders cost beyond their work orders. Plain functions over an
 * `EntityManager`, many orders at a time, so the job page and the margins
 * report read the same sum: see `OrderCostService` for what counts and why.
 */

/** A bill is a cost once it is approved; a draft or a cancelled one is not. */
const POSTED_BILLS = ['APPROVED', 'PARTIALLY_PAID', 'PAID'] as const;
const POSTED_CLAIMS = ['APPROVED', 'PAID'] as const;
/** A purchase order counts as committed once someone approved it. */
const COMMITTED_POS = [
  'APPROVED',
  'SENT',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
] as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface BoughtInCost {
  counted: number;
  onOrder: number;
  sources: JobCostSourceDto[];
}

/** Stock that left on each order's delivery notes, at the average it left at. */
export async function deliveredStockCosts(
  manager: EntityManager,
  tenantId: string,
  orderIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!orderIds.length) return out;
  const notes = await manager.getRepository(DeliveryNote).find({
    where: { tenantId, salesOrderId: In(orderIds) },
    select: { id: true, salesOrderId: true },
  });
  if (!notes.length) return out;
  const orderOf = new Map(notes.map((n) => [n.id, n.salesOrderId]));
  const moves = await manager.getRepository(StockMovement).find({
    where: {
      tenantId,
      referenceType: 'DELIVERY_NOTE',
      referenceId: In(notes.map((n) => n.id)),
    },
  });
  for (const m of moves) {
    const orderId = orderOf.get(m.referenceId as string);
    if (!orderId) continue;
    const value =
      m.qtyDelta < 0
        ? -m.qtyDelta * Number(m.avgUnitCostAfter)
        : -m.qtyDelta * Number(m.unitCost);
    out.set(orderId, (out.get(orderId) ?? 0) + value);
  }
  for (const [id, value] of out) out.set(id, r2(value));
  return out;
}

/** Purchase orders, supplier bills and expense claims linked to each order. */
export async function boughtInCosts(
  manager: EntityManager,
  tenantId: string,
  orderIds: string[],
): Promise<Map<string, BoughtInCost>> {
  const out = new Map<string, BoughtInCost>();
  if (!orderIds.length) return out;
  const add = (
    orderId: string | null | undefined,
    source: JobCostSourceDto,
  ) => {
    if (!orderId) return;
    const cost = out.get(orderId) ?? { counted: 0, onOrder: 0, sources: [] };
    cost.sources.push(source);
    cost.counted = r2(cost.counted + source.counted);
    cost.onOrder = r2(cost.onOrder + source.onOrder);
    out.set(orderId, cost);
  };

  const pos = await manager.getRepository(PurchaseOrder).find({
    where: {
      tenantId,
      salesOrderId: In(orderIds),
      status: In([...COMMITTED_POS]),
    },
  });
  const poIds = pos.map((p) => p.id);
  const orderOfPo = new Map(pos.map((p) => [p.id, p.salesOrderId]));
  const bills = await manager.getRepository(SupplierBill).find({
    where: [
      ...(poIds.length
        ? [
            {
              tenantId,
              purchaseOrderId: In(poIds),
              status: In([...POSTED_BILLS]),
            },
          ]
        : []),
      {
        tenantId,
        purchaseOrderId: IsNull(),
        salesOrderId: In(orderIds),
        status: In([...POSTED_BILLS]),
      },
    ],
  });
  const billLines = bills.length
    ? await manager
        .getRepository(SupplierBillLine)
        .find({ where: { tenantId, billId: In(bills.map((b) => b.id)) } })
    : [];
  const billById = new Map(bills.map((b) => [b.id, b]));

  // Billed quantity and value per order line, from posted bills only.
  const billed = new Map<string, { qty: number; value: number }>();
  for (const line of billLines) {
    if (!line.purchaseOrderLineId) continue;
    const bill = billById.get(line.billId)!;
    const prev = billed.get(line.purchaseOrderLineId) ?? { qty: 0, value: 0 };
    billed.set(line.purchaseOrderLineId, {
      qty: prev.qty + Number(line.qty),
      value: prev.value + Number(line.lineTotal) * Number(bill.fxRate || 1),
    });
  }

  if (pos.length) {
    const poLines = await manager
      .getRepository(PurchaseOrderLine)
      .find({ where: { tenantId, purchaseOrderId: In(poIds) } });
    for (const po of pos) {
      let rate = 1;
      try {
        rate = await fxRateFor(manager, tenantId, po.currency, po.orderDate);
      } catch {
        rate = 1;
      }
      let counted = 0;
      let onOrder = 0;
      const descriptions: string[] = [];
      for (const line of poLines.filter((l) => l.purchaseOrderId === po.id)) {
        // Stock goes on the shelf and counts when it is issued to the job.
        if (line.materialId) continue;
        descriptions.push(line.description);
        const b = billed.get(line.id) ?? { qty: 0, value: 0 };
        const received = Number(line.qtyReceived);
        const receivedUnit =
          received > 0 ? Number(line.receivedValueBase) / received : 0;
        const unbilledReceived = Math.max(0, received - b.qty);
        counted += b.value + unbilledReceived * receivedUnit;
        const done = Math.max(received, b.qty);
        onOrder +=
          Math.max(0, Number(line.qtyOrdered) - done) *
          Number(line.unitCost) *
          rate;
      }
      if (!descriptions.length) continue;
      add(po.salesOrderId, {
        kind: 'PURCHASE_ORDER',
        id: po.id,
        number: po.poNumber,
        party: po.supplierName,
        description: descriptions.join(', '),
        counted: r2(counted),
        onOrder: r2(onOrder),
      });
    }
  }

  // Bill lines that match no order line: a bill with no PO, or freight added to one.
  const blocked = await blockedTaxCodes(manager, tenantId, bills);
  for (const bill of bills) {
    // A landed cost (duty, freight) went into the stock's average, and
    // counts when that stock is issued to the job, like the stock itself.
    const extra = billLines.filter(
      (l) =>
        l.billId === bill.id &&
        !l.purchaseOrderLineId &&
        !l.landedCostPurchaseOrderId,
    );
    if (!extra.length) continue;
    const orderId = bill.purchaseOrderId
      ? orderOfPo.get(bill.purchaseOrderId)
      : bill.salesOrderId;
    const rate = Number(bill.fxRate || 1);
    const net = extra.reduce((s, l) => s + Number(l.lineTotal), 0);
    // Blocked VAT cannot be claimed back, so it is part of the cost. On a
    // PO bill only the extra lines' share of it belongs here.
    const subtotal = Number(bill.subtotalAmount) || net;
    const tax =
      bill.taxCodeId && blocked.has(bill.taxCodeId)
        ? Number(bill.taxAmount) * (subtotal > 0 ? net / subtotal : 0)
        : 0;
    add(orderId, {
      kind: 'SUPPLIER_BILL',
      id: bill.id,
      number: bill.billNumber,
      party: bill.supplierName,
      description: extra.map((l) => l.description).join(', '),
      counted: r2((net + tax) * rate),
      onOrder: 0,
    });
  }

  const claims = await manager.getRepository(ExpenseClaim).find({
    where: {
      tenantId,
      salesOrderId: In(orderIds),
      status: In([...POSTED_CLAIMS]),
    },
  });
  for (const claim of claims) {
    const net = Number(claim.amount) - Number(claim.recoverableTax ?? 0);
    add(claim.salesOrderId, {
      kind: 'EXPENSE_CLAIM',
      id: claim.id,
      number: claim.claimNumber,
      party: claim.employeeName,
      description: claim.merchantName
        ? `${claim.category} · ${claim.merchantName}`
        : claim.category,
      counted: r2(net * Number(claim.fxRate || 1)),
      onOrder: 0,
    });
  }

  return out;
}

async function blockedTaxCodes(
  manager: EntityManager,
  tenantId: string,
  bills: SupplierBill[],
): Promise<Set<string>> {
  const ids = [
    ...new Set(bills.map((b) => b.taxCodeId).filter((x): x is string => !!x)),
  ];
  if (!ids.length) return new Set();
  const codes = await manager
    .getRepository(TaxCode)
    .find({ where: { tenantId, id: In(ids) } });
  return new Set(
    codes.filter((c) => c.treatment === 'BLOCKED').map((c) => c.id),
  );
}
