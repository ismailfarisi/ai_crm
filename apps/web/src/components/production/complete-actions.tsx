'use client';

import { CheckCircle2, PackageCheck } from 'lucide-react';
import { materialShortfall, untimedOperations, type MaterialShortfall, type WorkOrderDto } from '@saas/shared';
import { Button, type Size } from '@/components/ui/button';
import { Alert } from '@/components/ui/primitives';

/** What completing does about planned material that was never issued. */
export interface CompleteOptions {
  backflush?: boolean;
  acceptShortIssue?: boolean;
  /** Pieces made and thrown away; their material is issued to the job too. */
  qtyScrapped?: number;
}

/**
 * How many of the ordered pieces were made and scrapped: the ones missing
 * from the good count, unless the user says they were never made.
 */
export function scrappedPieces(wo: Pick<WorkOrderDto, 'qty'>, goodQty: string, scrapped: boolean): number {
  if (!scrapped || goodQty === '' || !Number.isFinite(Number(goodQty))) return 0;
  return Math.max(0, wo.qty - Number(goodQty));
}

/** Planned material the job has not drawn for the pieces it made; empty when nothing is short. */
export function shortfallFor(
  wo: Pick<WorkOrderDto, 'materials' | 'qty'>,
  goodQty: string,
  scrapped = false,
): MaterialShortfall[] {
  const qty = goodQty === '' ? wo.qty : Number(goodQty);
  if (!Number.isFinite(qty)) return [];
  return materialShortfall(wo.materials ?? [], wo.qty, qty, scrappedPieces(wo, goodQty, scrapped));
}

/**
 * What to look at before a job is completed: whether missing pieces used
 * material, operations with no time on them, and material not issued.
 */
export function CompletionChecks({
  wo,
  goodQty,
  scrapped,
  onScrappedChange,
}: {
  wo: Pick<WorkOrderDto, 'materials' | 'qty' | 'operations'>;
  goodQty: string;
  scrapped: boolean;
  onScrappedChange: (scrapped: boolean) => void;
}) {
  const missing = scrappedPieces(wo, goodQty, true);
  const untimed = untimedOperations(wo.operations ?? []);
  return (
    <>
      {missing > 0 && (
        <label className="mt-3 flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-0.5 size-4"
            checked={scrapped}
            onChange={(e) => onScrappedChange(e.target.checked)}
          />
          <span>
            The other {missing.toLocaleString('en-US')} were made and scrapped, so their material is used up. Untick if
            they were never made.
          </span>
        </label>
      )}
      {untimed.length > 0 && (
        <div className="mt-3">
          <Alert tone="warning">
            <p data-testid="untimed-operations">
              {untimed.join(', ')} {untimed.length === 1 ? 'has' : 'have'} no time recorded, so the job is costed without
              that labour. Log the time first if it was worked.
            </p>
          </Alert>
        </div>
      )}
      <MaterialShortfallNotice rows={shortfallFor(wo, goodQty, scrapped)} />
    </>
  );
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
  if (c.untimedOperations?.length) parts.push(`No time recorded: ${c.untimedOperations.join(', ')}`);
  return parts.length ? parts.join('. ') : null;
}
