'use client';

import { CheckCircle2, PackageCheck } from 'lucide-react';
import { materialShortfall, type MaterialShortfall, type WorkOrderDto } from '@saas/shared';
import { Button, type Size } from '@/components/ui/button';
import { Alert } from '@/components/ui/primitives';

/** What completing does about planned material that was never issued. */
export interface CompleteOptions {
  backflush?: boolean;
  acceptShortIssue?: boolean;
}

/** Planned material the job has not drawn for `goodQty` pieces; empty when nothing is short. */
export function shortfallFor(wo: Pick<WorkOrderDto, 'materials' | 'qty'>, goodQty: string): MaterialShortfall[] {
  const qty = goodQty === '' ? wo.qty : Number(goodQty);
  if (!Number.isFinite(qty)) return [];
  return materialShortfall(wo.materials ?? [], wo.qty, qty);
}

/** Lists material still to issue, so nobody completes a job without its board by accident. */
export function MaterialShortfallNotice({ rows }: { rows: MaterialShortfall[] }) {
  if (!rows.length) return null;
  return (
    <div className="mt-3" data-testid="material-shortfall">
      <Alert tone="warning">
        <p>Not all the planned material has been issued to this job:</p>
        <ul className="mt-1 list-disc pl-5 font-normal">
          {rows.map((r) => (
            <li key={r.id}>
              {r.materialName}: {r.issued} of {r.required} {r.uom.toLowerCase()} issued ({r.short} short)
            </li>
          ))}
        </ul>
        <p className="mt-1 font-normal">
          Issue the rest from stock now, or complete anyway and the job is costed without it (recorded on the job).
        </p>
      </Alert>
    </div>
  );
}

/**
 * The confirm button(s) of a completion dialog: one "Complete" when all the
 * material is on the job, otherwise the two ways forward.
 */
export function CompleteButtons({
  rows,
  disabled,
  loading,
  size = 'sm',
  label = 'Complete',
  onComplete,
}: {
  rows: MaterialShortfall[];
  disabled?: boolean;
  loading?: boolean;
  size?: Size;
  label?: string;
  onComplete: (options: CompleteOptions) => void;
}) {
  if (!rows.length) {
    return (
      <Button size={size} loading={loading} disabled={disabled} onClick={() => onComplete({})}>
        <CheckCircle2 className="size-4" />
        {label}
      </Button>
    );
  }
  return (
    <>
      <Button
        size={size}
        variant="outline"
        loading={loading}
        disabled={disabled}
        onClick={() => onComplete({ acceptShortIssue: true })}
      >
        Complete anyway
      </Button>
      <Button size={size} loading={loading} disabled={disabled} onClick={() => onComplete({ backflush: true })}>
        <PackageCheck className="size-4" />
        Issue the rest from stock and complete
      </Button>
    </>
  );
}

/** A line for the toast: what completing skipped and issued, if anything. */
export function describeCompletion(wo: WorkOrderDto): string | null {
  const c = wo.completion;
  if (!c) return null;
  const parts: string[] = [];
  if (c.backflushed.length) {
    parts.push(`Issued from stock: ${c.backflushed.map((r) => `${r.short} ${r.uom.toLowerCase()} ${r.materialName}`).join(', ')}`);
  }
  if (c.shortIssue.length) parts.push(`Completed without: ${c.shortIssue.map((r) => r.materialName).join(', ')}`);
  if (c.skippedOperations.length) parts.push(`Skipped: ${c.skippedOperations.join(', ')}`);
  return parts.length ? parts.join('. ') : null;
}
