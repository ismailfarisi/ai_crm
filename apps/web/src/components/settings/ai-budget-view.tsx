'use client';

import { useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Gauge, ShieldAlert } from 'lucide-react';
import { PERMISSIONS, type AiBudgetDto } from '@saas/shared';
import { calculateBudgetStatus, formatBudgetCurrency } from '@/components/finance/budgets/budget-meter-card';
import { Can } from '@/components/auth/can';
import { SaveButton } from '@/components/ui/save-button';
import { Input } from '@/components/ui/field';
import { Badge, EmptyState, PageHeader, Skeleton } from '@/components/ui/primitives';
import { cn, formatDateTime } from '@/lib/utils';
import { useAiBudgetStatus, useAiUsage, useUpsertAiBudget } from '@/hooks/use-ai';

export function AiBudgetView() {
  const { data: status, isPending } = useAiBudgetStatus();
  const { data: usage, isPending: isUsagePending } = useAiUsage();
  const upsertBudget = useUpsertAiBudget();

  const [monthlyBudgetUsd, setMonthlyBudgetUsd] = useState('');
  const [alertThresholdPercent, setAlertThresholdPercent] = useState(80);
  const [isEnabled, setIsEnabled] = useState(true);
  const [automationAiEmail, setAutomationAiEmail] = useState(false);

  // Sync the form with server data whenever it changes (e.g. after a save).
  // Adjusted during render (React re-renders before committing) rather than
  // in an effect, so no stale draft is ever painted — mirrors roles-view.tsx.
  const [lastSynced, setLastSynced] = useState<AiBudgetDto | null>(null);
  if (status?.budget && status.budget !== lastSynced) {
    setLastSynced(status.budget);
    setMonthlyBudgetUsd(String(status.budget.monthlyBudgetUsd));
    setAlertThresholdPercent(status.budget.alertThresholdPercent);
    setIsEnabled(status.budget.isEnabled);
    setAutomationAiEmail(status.automationAiEmailToCustomers);
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(monthlyBudgetUsd);
    if (isNaN(amount) || amount <= 0) return;
    await upsertBudget.mutateAsync({
      monthlyBudgetUsd: amount,
      alertThresholdPercent,
      isEnabled,
      automationAiEmailToCustomers: automationAiEmail,
    });
  };

  const savedBudget = status?.budget;
  const dirty = savedBudget
    ? monthlyBudgetUsd !== String(savedBudget.monthlyBudgetUsd) ||
      alertThresholdPercent !== savedBudget.alertThresholdPercent ||
      isEnabled !== savedBudget.isEnabled ||
      automationAiEmail !== status.automationAiEmailToCustomers
    : monthlyBudgetUsd !== '';

  if (isPending) {
    return (
      <div className="space-y-6">
        <PageHeader level={2} title="6. Spending limit" description="See what the AI has cost this month and set a monthly limit." />
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }

  const budgetStatus = status?.budget
    ? calculateBudgetStatus(
        status.currentSpendUsd,
        status.budget.monthlyBudgetUsd,
        status.budget.alertThresholdPercent,
      )
    : null;

  return (
    <div className="space-y-6">
      <PageHeader level={2}
        title="6. Spending limit"
        description="See what the AI has cost this month and set a monthly limit. When the limit is reached the AI stops until next month or until you raise it."
      />

      {status?.budget ? (
        <div
          className={cn(
            'rounded-2xl border bg-surface p-5 shadow-xs',
            budgetStatus?.isOverBudget
              ? 'border-danger/30 bg-danger-soft'
              : budgetStatus?.isNearLimit
              ? 'border-warning/30 bg-warning-soft'
              : 'border-border/40',
          )}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink">
              {formatBudgetCurrency(status.currentSpendUsd, 'USD')}
            </span>
            <span className="text-xs font-semibold text-ink-muted tabular-nums">
              cap: {formatBudgetCurrency(status.budget.monthlyBudgetUsd, 'USD')}
            </span>
          </div>

          <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-surface-muted border border-border/20">
            <div
              className={cn('h-full rounded-full transition duration-500', budgetStatus?.meterColor)}
              style={{ width: `${budgetStatus?.clampedPercentage ?? 0}%` }}
              role="progressbar"
              aria-valuenow={status.currentSpendUsd}
              aria-valuemin={0}
              aria-valuemax={status.budget.monthlyBudgetUsd}
            />
          </div>

          <div className="mt-2 flex items-center justify-between text-xs">
            {budgetStatus?.isOverBudget ? (
              <span className="inline-flex items-center gap-1 font-semibold text-danger">
                <ShieldAlert className="size-3.5" />
                {status.budget.isEnabled ? 'Cap reached · Guard enabled' : 'Cap reached · Guard disabled'} ({budgetStatus.percentage}%)
              </span>
            ) : budgetStatus?.isNearLimit ? (
              <span className="inline-flex items-center gap-1 font-semibold text-warning">
                <AlertTriangle className="size-3.5" />
                Near cap ({budgetStatus.percentage}%)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-ink-muted">
                <CheckCircle2 className="size-3.5 text-success" />
                {budgetStatus?.percentage ?? 0}% spent
              </span>
            )}
            {!status.budget.isEnabled && !budgetStatus?.isOverBudget && <Badge tone="neutral">Guard disabled</Badge>}
          </div>
        </div>
      ) : (
        <EmptyState
          icon={<Gauge className="size-8" />}
          title="No AI budget configured"
          description="Usage is currently unlimited. Set a monthly cap below to guard against runaway AI spend."
        />
      )}

      <Can permission={PERMISSIONS.AI_MANAGE}>
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-2xl border border-border/40 bg-surface/85 p-5 shadow-xs"
        >
          <h2 className="text-sm font-semibold text-ink">Configure cap</h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="monthly-budget" className="block text-xs font-semibold text-ink">
                Monthly budget ($)
              </label>
              <Input
                id="monthly-budget"
                type="number"
                step="0.01"
                min="1"
                placeholder="e.g. 100.00"
                value={monthlyBudgetUsd}
                onChange={(e) => setMonthlyBudgetUsd(e.target.value)}
                required
              />
            </div>

            <div>
              <label htmlFor="alert-threshold" className="block text-xs font-semibold text-ink">
                Alert threshold: {alertThresholdPercent}%
              </label>
              <input
                id="alert-threshold"
                type="range"
                min="50"
                max="100"
                step="5"
                value={alertThresholdPercent}
                onChange={(e) => setAlertThresholdPercent(parseInt(e.target.value, 10))}
                className="mt-2.5 h-2 w-full cursor-pointer appearance-none rounded-lg bg-surface-muted accent-[var(--color-brand)]"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="guard-enabled"
              type="checkbox"
              className="size-4 rounded border-border accent-brand"
              checked={isEnabled}
              onChange={(e) => setIsEnabled(e.target.checked)}
            />
            <label htmlFor="guard-enabled" className="text-sm font-medium text-ink cursor-pointer">
              Enforce the cap (block AI calls once the budget is exceeded)
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="automation-ai-email"
              type="checkbox"
              className="size-4 rounded border-border accent-brand"
              checked={automationAiEmail}
              onChange={(e) => setAutomationAiEmail(e.target.checked)}
            />
            <label htmlFor="automation-ai-email" className="text-sm font-medium text-ink cursor-pointer">
              Allow automations to email AI-written text to customers
            </label>
          </div>

          {!isEnabled && (
            <div className="flex items-center gap-2 rounded-xl border border-warning/20 bg-warning-soft px-3.5 py-2.5 text-xs font-semibold text-warning">
              <AlertCircle className="size-4 shrink-0" />
              <span>Disabled — AI calls will not be blocked even over this cap.</span>
            </div>
          )}

          <div className="flex justify-end border-t border-border/25 pt-3">
            <SaveButton dirty={dirty} loading={upsertBudget.isPending}>
              Save budget
            </SaveButton>
          </div>
        </form>
      </Can>

      <div className="rounded-2xl border border-border/40 bg-surface/85 p-5 shadow-xs">
        <h2 className="mb-3 text-sm font-semibold text-ink">Recent usage</h2>
        {isUsagePending ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : !usage?.length ? (
          <p className="text-xs text-ink-muted">No AI calls recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-ink-subtle">
                  <th className="pb-2 font-semibold">Feature</th>
                  <th className="pb-2 font-semibold">Model</th>
                  <th className="pb-2 font-semibold">Cost</th>
                  <th className="pb-2 font-semibold">Status</th>
                  <th className="pb-2 font-semibold">When</th>
                </tr>
              </thead>
              <tbody>
                {usage.map((row) => (
                  <tr key={row.id} className="border-t border-border/20">
                    <td className="py-2 font-medium text-ink">{row.feature}</td>
                    <td className="py-2 text-ink-muted">{row.model}</td>
                    <td className="py-2 tabular-nums text-ink-muted">
                      {formatBudgetCurrency(row.estimatedCostUsd, 'USD')}
                    </td>
                    <td className="py-2">
                      <Badge tone={row.success ? 'success' : 'danger'}>
                        {row.success ? 'ok' : row.errorMessage ?? 'failed'}
                      </Badge>
                    </td>
                    <td className="py-2 text-ink-subtle">
                      {formatDateTime(row.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
