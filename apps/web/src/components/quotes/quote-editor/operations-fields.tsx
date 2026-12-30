'use client';

import { useId } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { OperationsCost, OperationsPer } from '@saas/shared';
import { useShopOperations } from '@/hooks/use-shop-operations';
import { cn, formatMoney } from '@/lib/utils';
import { blankOperation, type AddedRow, type OperationsForm } from './operations-form';

const CONTROL =
  'h-10 rounded-xl border border-border-control bg-surface px-2.5 text-sm text-ink focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden';

interface OperationsFieldsProps {
  value: OperationsForm;
  onChange: (next: OperationsForm) => void;
  /** What the server made of it at this quantity; null when the line has no price yet, undefined while it is working. */
  cost?: OperationsCost | null;
  quantity: number;
  /** Costs are typed and shown in the books' currency. */
  currency: string;
  /** Where the calculated figure comes from: "The template" or "The hours above". */
  source: string;
}

/**
 * What the work on one line costs. A budget stands in for the calculated
 * figure; an added operation always goes on top. Both say so, with the sums,
 * so nothing is counted twice by accident.
 */
export function OperationsFields({ value, onChange, cost, quantity, currency, source }: OperationsFieldsProps) {
  const id = useId();
  const { list, canSave, save } = useShopOperations();
  const money = (n: number) => formatMoney(n, currency);
  const each = (total: number) => `${money(total)} for ${quantity.toLocaleString('en-GB')}, ${money(total / Math.max(1, quantity))} each`;
  const match = (name: string) => list.find((entry) => entry.name.trim().toLowerCase() === name.trim().toLowerCase());

  const setRow = (key: string, patch: Partial<AddedRow>) =>
    onChange({ ...value, added: value.added.map((row) => (row.key === key ? { ...row, ...patch } : row)) });

  const setName = (row: AddedRow, name: string) => {
    const known = match(name);
    setRow(row.key, {
      name,
      workCenterId: known?.id ?? null,
      // The usual cost fills an empty amount; one already typed stays.
      ...(known?.usualCost && !row.amount.trim() ? { amount: String(known.usualCost), per: known.usualCostPer ?? 'piece' } : {}),
    });
  };

  return (
    <fieldset className="space-y-3">
      <legend className="text-xs font-semibold text-ink-muted">Workshop operations</legend>
      <p className={cn('text-xs text-ink-muted tabular-nums', value.useBudget && 'line-through')}>
        {cost ? `${source}: ${each(cost.calculated)}` : cost === null ? 'Shown once the line has a price' : 'Working out the operations…'}
      </p>

      <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={value.useBudget}
          onChange={(e) => onChange({ ...value, useBudget: e.target.checked })}
          className="size-4 rounded border-border-control accent-brand"
        />
        Use my own operations budget
      </label>
      {value.useBudget && (
        <div>
          <div className="flex flex-wrap gap-2">
            <input
              aria-label={`Operations budget in ${currency}`}
              inputMode="decimal"
              placeholder="0.00"
              value={value.budget}
              onChange={(e) => onChange({ ...value, budget: e.target.value })}
              className={cn(CONTROL, 'w-28 text-right tabular-nums')}
            />
            <Per label="Budget for" currency={currency} value={value.budgetPer} onChange={(budgetPer) => onChange({ ...value, budgetPer })} />
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            Replaces the figure above. Material, tooling, overhead and margin stay as they are.
          </p>
        </div>
      )}

      <div className="space-y-2">
        <h4 className="text-xs font-semibold text-ink-muted">Added operations</h4>
        <p className="text-xs text-ink-muted">
          Work that isn&apos;t in the figure above, like UV printing. Added on top of {value.useBudget ? 'your budget' : 'it'}.
        </p>
        <datalist id={id}>
          {list.map((entry) => (
            <option key={entry.id} value={entry.name} />
          ))}
        </datalist>
        {value.added.map((row, index) => {
          const amount = Number(row.amount) > 0 ? Number(row.amount) : 0;
          const canAdd = canSave && row.name.trim() && amount > 0 && !row.workCenterId && !match(row.name);
          return (
            <div key={row.key}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Operation ${index + 1}`}
                  list={id}
                  placeholder="UV printing"
                  value={row.name}
                  onChange={(e) => setName(row, e.target.value)}
                  className={cn(CONTROL, 'min-w-40 flex-1')}
                />
                <input
                  aria-label={`Cost of operation ${index + 1} in ${currency}`}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={row.amount}
                  onChange={(e) => setRow(row.key, { amount: e.target.value })}
                  className={cn(CONTROL, 'w-24 text-right tabular-nums')}
                />
                <Per label={`Operation ${index + 1} is for`} currency={currency} value={row.per} onChange={(per) => setRow(row.key, { per })} />
                <button
                  type="button"
                  aria-label={`Remove operation ${index + 1}`}
                  onClick={() => onChange({ ...value, added: value.added.filter((other) => other.key !== row.key) })}
                  className="inline-flex size-10 items-center justify-center rounded-full text-ink-subtle hover:bg-danger-soft hover:text-danger"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>
              {canAdd && (
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    void save
                      .mutateAsync({ name: row.name.trim(), amount, per: row.per })
                      .then((saved) => setRow(row.key, { workCenterId: saved.id }))
                      .catch(() => undefined)
                  }
                  className="mt-1 min-h-8 text-xs font-medium text-ink underline underline-offset-2 disabled:opacity-60"
                >
                  Save {row.name.trim()} to my shop&apos;s list
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => onChange({ ...value, added: [...value.added, blankOperation()] })}
          className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
        >
          <Plus className="size-3.5" aria-hidden />
          Add operation
        </button>
      </div>

      {cost && (cost.budget !== null || cost.addedTotal > 0) && (
        <p className="border-t border-border/40 pt-2 text-xs font-medium text-ink tabular-nums" aria-live="polite">
          Operations counted: {each(cost.total)}
        </p>
      )}
    </fieldset>
  );
}

function Per({ label, currency, value, onChange }: { label: string; currency: string; value: OperationsPer; onChange: (per: OperationsPer) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as OperationsPer)} className={cn(CONTROL, 'w-40')}>
      <option value="piece">{currency} each piece</option>
      <option value="job">{currency} whole job</option>
    </select>
  );
}
