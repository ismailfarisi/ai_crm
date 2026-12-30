'use client';

import { useState } from 'react';
import { BILLING_PRESETS, PERMISSIONS, type BillingPresetKey } from '@saas/shared';
import { useCostingPolicy, useUpdateCostingPolicy } from '@/hooks/use-catalog';
import { useCan } from '@/lib/session-context';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/primitives';

/** Shown as whole percentages; the API stores fractions for margins and the alert. */
const pct = (fraction: number | null | undefined) =>
  fraction == null ? '' : String(Math.round(fraction * 1000) / 10);

interface Draft {
  minMargin?: string;
  maxDiscount?: string;
  overBudget?: string;
  tradeMargin?: string;
  tradeOverhead?: string;
  requireKnownCost?: boolean;
  enforce?: boolean;
  billingPreset?: BillingPresetKey;
}

/**
 * The shop's costing rules in one place: the margin floor and discount cap
 * quotes are checked against, and how far a job may run past its quoted cost
 * before the order warns.
 */
export function CostingRulesView() {
  const { policy, isLoading } = useCostingPolicy();
  const save = useUpdateCostingPolicy();
  const canEdit = useCan({ permission: PERMISSIONS.CATALOG_MANAGE });
  const canSeeCost = useCan({ permission: PERMISSIONS.QUOTE_VIEW_COST });
  // Edits sit on top of the saved policy, so the form shows saved values until touched.
  const [draft, setDraft] = useState<Draft>({});
  const edit =
    <K extends keyof Draft>(key: K) =>
    (value: Required<Draft>[K]) =>
      setDraft((d) => ({ ...d, [key]: value }));
  const minMargin = draft.minMargin ?? pct(policy?.minMarginPct);
  const maxDiscount = draft.maxDiscount ?? (policy ? String(policy.maxDiscountPct) : '');
  const overBudget = draft.overBudget ?? pct(policy?.overBudgetAlertPct);
  const tradeMargin = draft.tradeMargin ?? pct(policy?.tradeMarginPct);
  const tradeOverhead = draft.tradeOverhead ?? pct(policy?.tradeOverheadPct);
  const requireKnownCost = draft.requireKnownCost ?? policy?.requireKnownCost ?? false;
  const enforce = draft.enforce ?? policy?.enforce ?? false;
  const setMinMargin = edit('minMargin');
  const setMaxDiscount = edit('maxDiscount');
  const setOverBudget = edit('overBudget');
  const setRequireKnownCost = edit('requireKnownCost');
  const setEnforce = edit('enforce');
  const billingPreset = draft.billingPreset ?? ((policy?.defaultBillingPreset ?? 'full') as BillingPresetKey);
  const setBillingPreset = edit('billingPreset');

  const overBudgetN = Number(overBudget);
  const overBudgetBad = overBudget === '' || !(overBudgetN >= 0 && overBudgetN <= 500);
  const minMarginN = Number(minMargin);
  const minMarginBad = minMargin === '' || !(minMarginN >= 0 && minMarginN <= 100);
  const maxDiscountN = Number(maxDiscount);
  const maxDiscountBad = maxDiscount === '' || !(maxDiscountN >= 0 && maxDiscountN <= 100);

  // Blank is allowed: traded goods then follow the rules for everything else.
  const tradeMarginBad = tradeMargin !== '' && !(Number(tradeMargin) >= 0 && Number(tradeMargin) < 100);
  const tradeOverheadBad = tradeOverhead !== '' && !(Number(tradeOverhead) >= 0 && Number(tradeOverhead) <= 100);
  const orNone = (value: string) => (value === '' ? null : Number(value) / 100);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Costing rules"
        description="How quotes are checked before they go out, and when a job's real cost should worry you."
      />
      {isLoading || !policy ? (
        <p className="text-ink-muted">Loading…</p>
      ) : (
        <form
          className="max-w-2xl space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (overBudgetBad || minMarginBad || maxDiscountBad || tradeMarginBad || tradeOverheadBad) return;
            save.mutate({
              minMarginPct: minMarginN / 100,
              maxDiscountPct: maxDiscountN,
              requireKnownCost,
              enforce,
              overBudgetAlertPct: overBudgetN / 100,
              defaultBillingPreset: billingPreset,
              // Sent only when touched: they need permission to see costs.
              ...(draft.tradeMargin === undefined ? {} : { tradeMarginPct: orNone(tradeMargin) }),
              ...(draft.tradeOverhead === undefined ? {} : { tradeOverheadPct: orNone(tradeOverhead) }),
            });
          }}
        >
          <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-2xs">
            <h2 className="text-base font-semibold text-ink">Quotes</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Lowest margin (%)"
                type="number"
                min={0}
                max={100}
                step="0.1"
                disabled={!canEdit}
                value={minMargin}
                error={minMarginBad ? 'Between 0 and 100' : undefined}
                hint="A quote earning less than this, after costs, gets flagged."
                onChange={(e) => setMinMargin(e.target.value)}
              />
              <Input
                label="Biggest discount on a line (%)"
                type="number"
                min={0}
                max={100}
                step="0.1"
                disabled={!canEdit}
                value={maxDiscount}
                error={maxDiscountBad ? 'Between 0 and 100' : undefined}
                hint="A line discounted more than this gets flagged."
                onChange={(e) => setMaxDiscount(e.target.value)}
              />
            </div>
            <label className="flex items-start gap-2 text-sm text-ink">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={!canEdit}
                checked={requireKnownCost}
                onChange={(e) => setRequireKnownCost(e.target.checked)}
              />
              <span>
                Flag lines with no cost
                <span className="block text-xs text-ink-muted">
                  A line typed with no cost hides how much the quote really earns.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={!canEdit}
                checked={enforce}
                onChange={(e) => setEnforce(e.target.checked)}
              />
              <span>
                Stop flagged quotes from being approved
                <span className="block text-xs text-ink-muted">
                  Off: flags are a warning only. On: someone has to fix the quote first.
                </span>
              </span>
            </label>
          </section>

          {canSeeCost && (
            <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-2xs">
              <h2 className="text-base font-semibold text-ink">Goods you buy and resell</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label="Margin (%)"
                  type="number"
                  min={0}
                  max={99.9}
                  step="0.1"
                  disabled={!canEdit}
                  value={tradeMargin}
                  placeholder="Not set"
                  error={tradeMarginBad ? 'Between 0 and 99.9' : undefined}
                  hint="What a new traded line, the trading template and the product list aim for. Not set: a new line starts at your lowest margin."
                  onChange={(e) => edit('tradeMargin')(e.target.value)}
                />
                <Input
                  label="Overhead (%)"
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  disabled={!canEdit}
                  value={tradeOverhead}
                  placeholder={pct(policy.defaultOverheadPct)}
                  error={tradeOverheadBad ? 'Between 0 and 100' : undefined}
                  hint="Rent, power and office costs added to what you pay the supplier. Not set: your shop overhead rate."
                  onChange={(e) => edit('tradeOverhead')(e.target.value)}
                />
              </div>
            </section>
          )}

          <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-2xs">
            <h2 className="text-base font-semibold text-ink">Billing</h2>
            <Select
              label="New quotes are billed"
              containerClassName="max-w-sm"
              disabled={!canEdit}
              value={billingPreset}
              options={BILLING_PRESETS.map((preset) => ({ value: preset.key, label: preset.label }))}
              hint="The schedule a new quote starts with. Each quote can still be changed. For made-to-order work, a deposit with the balance on delivery avoids invoicing everything before anything is made."
              onChange={(e) => setBillingPreset(e.target.value as BillingPresetKey)}
            />
          </section>

          <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-2xs">
            <h2 className="text-base font-semibold text-ink">Jobs</h2>
            <Input
              label="Warn when a job costs more than quoted by (%)"
              type="number"
              min={0}
              max={500}
              step="1"
              containerClassName="max-w-xs"
              disabled={!canEdit}
              value={overBudget}
              error={overBudgetBad ? 'Between 0 and 500' : undefined}
              hint={
                overBudgetBad
                  ? undefined
                  : `A job quoted at AED 10,000 of cost warns once it has cost more than AED ${(10000 * (1 + overBudgetN / 100)).toLocaleString('en-AE', { maximumFractionDigits: 0 })}. Shown on the order and sent to people who can see costs.`
              }
              onChange={(e) => setOverBudget(e.target.value)}
            />
          </section>

          {canEdit && (
            <Button type="submit" loading={save.isPending}>
              Save rules
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
