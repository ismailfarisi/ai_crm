import { BadRequestException, NotFoundException } from '@nestjs/common';
import { IsNull, type EntityManager } from 'typeorm';
import { allocateByWeight, splitLandedCost } from '@saas/shared';
import { PurchaseOrder } from '../purchasing/entities/purchase-order.entity';
import { GoodsReceipt } from './entities/goods-receipt.entity';
import { StockItem } from './entities/stock-item.entity';
import { StockLocation } from './entities/stock-location.entity';
import { StockMovement } from './entities/stock-movement.entity';

const money = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

export interface LandedCostResult {
  poNumber: string;
  /** What the stock on hand was revalued by, in base currency. */
  toStock: number;
  /** The part that belongs to goods already issued or delivered. */
  toCostOfSales: number;
}

/**
 * Carries a landed cost (duty, freight, clearing) into the stock that a
 * purchase order brought in.
 *
 * A plain function over the caller's `EntityManager`, like `fx.ts`: the bill
 * that carries the cost is approved inside the payables transaction, and the
 * stock has to move in that same transaction or not at all.
 *
 * The amount (base currency) is spread over the order's received material
 * lines by received value, then over the locations each line was received
 * at by quantity. At each material and location the part of the delivery
 * still on the shelf raises the moving average of what is on hand (a
 * `REVALUATION` movement, no quantity); the part already used is returned as
 * `toCostOfSales` for the caller to expense. `toStock + toCostOfSales` is
 * always exactly `amountBase`.
 *
 * What is "still on the shelf" is an estimate: a moving average cannot tell
 * which units left, so it is `min(on hand, received from this order)`.
 * Costs already charged to a work order's actual cost stay as they were; the
 * share for used stock goes to cost of sales, not back to the job.
 */
export async function carryLandedCost(
  manager: EntityManager,
  params: {
    tenantId: string;
    purchaseOrderId: string;
    amountBase: number;
    billId: string;
    billNumber: string;
    actorId: string | null;
  },
): Promise<LandedCostResult> {
  const { tenantId } = params;
  const order = await manager.getRepository(PurchaseOrder).findOne({
    where: { id: params.purchaseOrderId, tenantId, deletedAt: IsNull() },
  });
  if (!order) {
    throw new NotFoundException(
      'The purchase order named for a landed cost was not found',
    );
  }

  const received = (order.lines ?? []).filter(
    (l) =>
      l.materialId &&
      Number(l.qtyReceived) > 0 &&
      Number(l.receivedValueBase) > 0,
  );
  if (!received.length) {
    throw new BadRequestException(
      `${order.poNumber} has no materials received yet, so there is no stock to carry the landed cost. Book in the delivery first.`,
    );
  }

  const shares = allocateByWeight(
    money(params.amountBase),
    received.map((line) => ({ line, weight: Number(line.receivedValueBase) })),
  );

  // Where each line's goods were put, from the receipts.
  const receipts = await manager
    .getRepository(GoodsReceipt)
    .find({ where: { tenantId, purchaseOrderId: order.id } });
  const fallback = await manager
    .getRepository(StockLocation)
    .findOne({ where: { tenantId, isDefault: true, deletedAt: IsNull() } });

  const groups = new Map<
    string,
    { materialId: string; locationId: string; qty: number; share: number }
  >();
  for (const { line, share } of shares) {
    if (!(share > 0)) continue;
    const byLocation = new Map<string, number>();
    for (const receipt of receipts) {
      for (const rl of receipt.lines ?? []) {
        if (rl.purchaseOrderLineId !== line.id || !rl.stockMovementId) continue;
        byLocation.set(
          receipt.locationId,
          (byLocation.get(receipt.locationId) ?? 0) + Number(rl.qtyReceived),
        );
      }
    }
    if (byLocation.size === 0) {
      // Nowhere to put it: it ends up in cost of sales below.
      if (!fallback) continue;
      byLocation.set(fallback.id, Number(line.qtyReceived));
    }
    const totalQty = [...byLocation.values()].reduce((a, b) => a + b, 0);
    const parts = allocateByWeight(
      share,
      [...byLocation].map(([locationId, qty]) => ({ locationId, weight: qty })),
    );
    for (const part of parts) {
      const key = `${line.materialId}|${part.locationId}`;
      const group = groups.get(key) ?? {
        materialId: line.materialId!,
        locationId: part.locationId,
        qty: 0,
        share: 0,
      };
      group.qty += totalQty > 0 ? part.weight : 0;
      group.share = money(group.share + part.share);
      groups.set(key, group);
    }
  }

  let toStock = 0;
  // Same lock order as every other stock movement: by material, then location.
  const ordered = [...groups.values()].sort((a, b) =>
    a.materialId === b.materialId
      ? a.locationId < b.locationId
        ? -1
        : 1
      : a.materialId < b.materialId
        ? -1
        : 1,
  );
  for (const group of ordered) {
    const item = await manager
      .getRepository(StockItem)
      .createQueryBuilder('item')
      .setLock('pessimistic_write')
      .where('item.tenant_id = :tenantId', { tenantId })
      .andWhere('item.material_id = :materialId', {
        materialId: group.materialId,
      })
      .andWhere('item.location_id = :locationId', {
        locationId: group.locationId,
      })
      .getOne();
    if (!item) continue;

    const split = splitLandedCost(
      {
        qtyOnHand: Number(item.qtyOnHand),
        avgUnitCost: Number(item.avgUnitCost),
      },
      group.qty,
      group.share,
    );
    if (!(split.unitIncrease > 0) || split.toStock === 0) continue;

    item.avgUnitCost =
      Math.round((Number(item.avgUnitCost) + split.unitIncrease) * 10_000) /
      10_000;
    await manager.getRepository(StockItem).save(item);
    await manager.getRepository(StockMovement).save(
      manager.getRepository(StockMovement).create({
        tenantId,
        materialId: group.materialId,
        locationId: group.locationId,
        type: 'REVALUATION',
        qtyDelta: 0,
        unitCost: split.unitIncrease,
        avgUnitCostAfter: item.avgUnitCost,
        qtyOnHandAfter: item.qtyOnHand,
        referenceType: 'SUPPLIER_BILL',
        referenceId: params.billId,
        actorId: params.actorId,
        note: `Landed cost from ${params.billNumber} on ${order.poNumber}`,
      }),
    );
    toStock = money(toStock + split.toStock);
  }

  return {
    poNumber: order.poNumber,
    toStock,
    toCostOfSales: money(params.amountBase - toStock),
  };
}
