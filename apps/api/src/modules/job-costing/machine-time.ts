import { In, type EntityManager } from 'typeorm';
import { machineMinutes } from '@saas/shared';
import { TimesheetEntry } from './entities/timesheet-entry.entity';

/**
 * How long the machine ran on each operation, keyed by operation id: its
 * minutes with a crew's shared hours counted once. See `machineMinutes`.
 */
export async function machineMinutesByOperation(
  manager: EntityManager,
  tenantId: string,
  operations: { id: string; actualMinutes: number }[],
): Promise<Map<string, number>> {
  const ids = operations
    .filter((op) => Number(op.actualMinutes) > 0)
    .map((op) => op.id);
  const entries = ids.length
    ? await manager
        .getRepository(TimesheetEntry)
        .find({ where: { tenantId, operationId: In(ids) } })
    : [];
  const byOperation = new Map<string, TimesheetEntry[]>();
  for (const e of entries) {
    const list = byOperation.get(e.operationId!) ?? [];
    list.push(e);
    byOperation.set(e.operationId!, list);
  }
  return new Map(
    operations.map((op) => [
      op.id,
      machineMinutes(Number(op.actualMinutes), byOperation.get(op.id) ?? []),
    ]),
  );
}
