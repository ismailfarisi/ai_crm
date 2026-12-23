import type { EntityManager } from 'typeorm';
import { WorkOrder } from './entities/work-order.entity';

/**
 * Good pieces made per sales order line, from its finished work order. A line
 * with no finished job is absent: how many there are is not known.
 */
export async function goodPiecesByLine(
  manager: EntityManager,
  tenantId: string,
  salesOrderId: string,
): Promise<Map<string, number>> {
  const finished = await manager.getRepository(WorkOrder).find({
    where: { tenantId, salesOrderId, status: 'COMPLETE' },
  });
  const made = new Map<string, number>();
  for (const wo of finished) {
    if (!wo.salesOrderLineId) continue;
    made.set(
      wo.salesOrderLineId,
      (made.get(wo.salesOrderLineId) ?? 0) + Number(wo.qtyCompleted ?? wo.qty),
    );
  }
  return made;
}
