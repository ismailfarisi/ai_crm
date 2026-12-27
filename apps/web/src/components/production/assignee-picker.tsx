'use client';

import { useQuery } from '@tanstack/react-query';
import { PERMISSIONS, type WorkOrderDto, type WorkOrderOperationDto } from '@saas/shared';
import { useWorkOrderAction } from '@/hooks/use-work-orders';
import { api, queryKeys } from '@/lib/api/endpoints';
import { useCan } from '@/lib/session-context';
import { Select } from '@/components/ui/field';

/** Who the job, or one step of it, is given to. The AI asks them first. */
export function AssigneePicker({ wo, op }: { wo: WorkOrderDto; op?: WorkOrderOperationDto }) {
  const act = useWorkOrderAction(wo.id);
  const canUpdate = useCan({ permission: PERMISSIONS.WORK_ORDER_UPDATE });
  const closed =
    wo.status === 'COMPLETE' || wo.status === 'CANCELLED' || op?.status === 'DONE' || op?.status === 'SKIPPED';
  const editable = canUpdate && !closed;
  const { data: people = [] } = useQuery({
    queryKey: queryKeys.workOrderAssignees,
    queryFn: api.workOrders.assignees,
    enabled: editable,
    staleTime: 60_000,
  });

  const current = (op ?? wo).assignee;
  if (!editable) {
    return current ? <p className="text-sm text-ink-muted">Assigned to {current.name}</p> : null;
  }

  // Someone who has since left still shows as the current choice.
  const options = current && !people.some((p) => p.id === current.id) ? [current, ...people] : people;
  const nobody = !op ? 'Nobody' : wo.assignee ? `Same as the job (${wo.assignee.name})` : 'Same as the job';
  return (
    <Select
      label={op ? undefined : 'Assigned to'}
      aria-label={op ? `${op.label} assigned to` : undefined}
      hint={op ? undefined : 'Asked first when the AI needs an update on this job.'}
      value={current?.id ?? ''}
      disabled={act.isPending}
      onChange={(e) => act.mutate({ kind: 'assign', assigneeId: e.target.value || null, operationId: op?.id })}
      options={[{ value: '', label: nobody }, ...options.map((p) => ({ value: p.id, label: p.name }))]}
    />
  );
}
