'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  BarChart3,
  Calendar,
  CalendarClock,
  Kanban,
  MessageCircleQuestion,
  Search,
} from 'lucide-react';
import {
  PERMISSIONS,
  type WorkOrderStatus,
} from '@saas/shared';
import { useWorkOrders } from '@/hooks/use-work-orders';
import { useBoardColumns } from '@/hooks/use-board-columns';
import { useCan } from '@/lib/session-context';
import { EmptyState, PageHeader } from '@/components/ui/primitives';
import { ProductionKanban } from './production-kanban';
import { ProductionGantt } from './production-gantt';
import { WorkOrderDrawer } from './work-order-drawer';

export const WO_STATUS_LABELS: Record<WorkOrderStatus, string> = {
  PLANNED: 'Planned',
  RELEASED: 'Released',
  IN_PROGRESS: 'In progress',
  COMPLETE: 'Complete',
  CANCELLED: 'Cancelled',
};

/**
 * Modern Jira-like Production Board.
 * Features live KPI summary strip, multi-attribute text search,
 * work centre and due date filters, Board / Gantt view switcher,
 * HTML5 drag-and-drop Kanban, and slide-over floor drawer.
 */
export function ProductionBoard() {
  const [workCenterId, setWorkCenterId] = useState('');
  const [dueBefore, setDueBefore] = useState('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'board' | 'gantt'>('board');
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | null>(null);

  const canSeeVariance = useCan({ permission: [PERMISSIONS.QUOTE_VIEW_COST] });
  const { columns: boardColumns } = useBoardColumns();

  const { data = [], isPending, isError, error } = useWorkOrders(
    {
      ...(workCenterId ? { workCenterId } : {}),
      ...(dueBefore ? { dueBefore } : {}),
    },
    { refetchInterval: 30_000 },
  );

  // Work centres learned from the unfiltered jobs
  const { data: unfiltered = [] } = useWorkOrders({});
  const centres = useMemo(() => {
    const map = new Map<string, string>();
    for (const wo of unfiltered) {
      for (const op of wo.operations) {
        if (op.workCenterId) map.set(op.workCenterId, op.workCenterName);
      }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [unfiltered]);

  const today = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  // Live KPI Summary calculations
  const kpis = useMemo(() => {
    let activeJobs = 0;
    let runningClocks = 0;
    let overdueJobs = 0;
    let totalActualMinutes = 0;
    let totalQuotedMinutes = 0;

    for (const wo of data) {
      if (wo.status === 'RELEASED' || wo.status === 'IN_PROGRESS') {
        activeJobs++;
      }
      runningClocks += wo.operations.filter((op) => op.status === 'RUNNING').length;
      if (wo.dueDate && wo.status !== 'COMPLETE' && wo.status !== 'CANCELLED') {
        const due = new Date(wo.dueDate);
        const dueMidnight = new Date(due.getFullYear(), due.getMonth(), due.getDate());
        if (dueMidnight.getTime() < today.getTime()) {
          overdueJobs++;
        }
      }
      for (const op of wo.operations) {
        if (op.status !== 'SKIPPED') {
          totalActualMinutes += op.actualMinutes;
          totalQuotedMinutes +=
            op.estimatedChargedMinutes || op.estimatedSetupMinutes + op.estimatedRunMinutes;
        }
      }
    }

    const actualHours = (totalActualMinutes / 60).toFixed(1);
    const quotedHours = (totalQuotedMinutes / 60).toFixed(1);

    return {
      activeJobs,
      runningClocks,
      overdueJobs,
      totalActualHours: actualHours,
      totalQuotedHours: quotedHours,
    };
  }, [data, today]);

  // Filtered by text search: woNumber, description, or customerName
  const filteredWorkOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data;
    return data.filter(
      (wo) =>
        wo.woNumber.toLowerCase().includes(q) ||
        wo.description.toLowerCase().includes(q) ||
        (wo.customerName && wo.customerName.toLowerCase().includes(q)),
    );
  }, [data, search]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Production"
        description="Jobs on the floor, the clocks running now, and estimated against actual time."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* View Switcher: Board vs Gantt */}
            <div className="flex items-center rounded-full border border-border-strong bg-surface-sunk p-0.5">
              <button
                type="button"
                onClick={() => setView('board')}
                aria-label="Board view"
                className={`flex items-center h-9 gap-1.5 rounded-full px-3 text-xs font-semibold transition cursor-pointer ${
                  view === 'board'
                    ? 'bg-surface text-ink shadow-2xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <Kanban className="size-3.5" />
                Board
              </button>
              <button
                type="button"
                onClick={() => setView('gantt')}
                aria-label="Gantt view"
                className={`flex items-center h-9 gap-1.5 rounded-full px-3 text-xs font-semibold transition cursor-pointer ${
                  view === 'gantt'
                    ? 'bg-surface text-ink shadow-2xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <Calendar className="size-3.5" />
                Gantt
              </button>
            </div>

            {/* Work Centre Filter */}
            <select
              aria-label="Filter by work centre"
              value={workCenterId}
              onChange={(e) => setWorkCenterId(e.target.value)}
              className="rounded-xl border border-border-control bg-surface px-3 h-10 text-sm text-ink"
            >
              <option value="">All work centres</option>
              {centres.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>

            {/* Due Date Filter */}
            <label className="flex items-center gap-1.5 text-xs text-ink-muted">
              Due by
              <input
                type="date"
                value={dueBefore}
                onChange={(e) => setDueBefore(e.target.value)}
                className="rounded-xl border border-border-control bg-surface px-2 h-10 text-sm text-ink"
              />
            </label>

            <Link
              href="/production/follow-ups"
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-sunk transition-colors"
            >
              <MessageCircleQuestion className="size-3.5" />
              Follow-ups
            </Link>

            {/* Variance link */}
            {canSeeVariance && (
              <Link
                href="/production/variance"
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-sunk transition-colors"
              >
                <BarChart3 className="size-3.5" />
                Estimate vs actual
              </Link>
            )}
          </div>
        }
      />

      {/* The floor in four numbers */}
      <section aria-label="Production figures" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {/* Active Jobs */}
        <div data-testid="kpi-active-jobs" className="rounded-xl border border-line bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Active jobs</span>
          </div>
          <p className="mt-2 text-2xl font-semibold tracking-tight text-ink">{kpis.activeJobs}</p>
          <p className="mt-0.5 text-xs text-ink-subtle">Released or in progress</p>
        </div>

        {/* Running Clocks */}
        <div data-testid="kpi-running-clocks" className="rounded-xl border border-line bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Running clocks</span>
            <div className="flex items-center gap-1">
              {kpis.runningClocks > 0 && (
                <span className="relative flex size-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-75" />
                  <span className="relative inline-flex rounded-full size-2 bg-success" />
                </span>
              )}
            </div>
          </div>
          <p className={`mt-2 text-2xl font-semibold tracking-tight ${kpis.runningClocks > 0 ? 'text-success' : 'text-ink'}`}>
            {kpis.runningClocks}
          </p>
          <p className="mt-0.5 text-xs text-ink-subtle">Clocks running on the floor</p>
        </div>

        {/* Overdue Jobs */}
        <div data-testid="kpi-overdue-jobs" className="rounded-xl border border-line bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Overdue jobs</span>
          </div>
          <p className={`mt-2 text-2xl font-semibold tracking-tight ${kpis.overdueJobs > 0 ? 'text-danger' : 'text-ink'}`}>
            {kpis.overdueJobs}
          </p>
          <p className="mt-0.5 text-xs text-ink-subtle">Past their target date</p>
        </div>

        {/* Total Actual vs Quoted Hours */}
        <div data-testid="kpi-variance" className="rounded-xl border border-line bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Actual against quoted</span>
          </div>
          <p className="mt-2 text-xl font-semibold tracking-tight text-ink font-mono">
            {kpis.totalActualHours}h <span className="text-xs font-normal text-ink-subtle">/ {kpis.totalQuotedHours}h</span>
          </p>
          <p className="mt-0.5 text-xs text-ink-subtle">Hours worked against hours quoted</p>
        </div>
      </section>

      {/* Search Input Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-ink-subtle pointer-events-none" />
          <input
            type="text"
            placeholder="Search WO #, description, customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-10 rounded-xl border border-border-control bg-surface pl-9 pr-3 text-sm text-ink placeholder:text-ink-subtle focus:outline-hidden focus:border-brand-ring focus:ring-1 focus:ring-brand-ring transition-colors"
            aria-label="Search work orders"
          />
        </div>

        <div className="text-xs text-ink-muted">
          Showing <span className="font-semibold text-ink">{filteredWorkOrders.length}</span> of {data.length} work orders
        </div>
      </div>

      {/* Main Board Area */}
      {isError ? (
        <EmptyState
          title="Couldn't load work orders"
          description={error instanceof Error ? error.message : 'Please try again.'}
        />
      ) : !isPending && data.length === 0 ? (
        <EmptyState
          title="No work orders"
          description="Plan production from a sales order whose lines were priced from a product template."
        />
      ) : !isPending && filteredWorkOrders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line p-12 text-center">
          <p className="text-sm font-semibold text-ink">No matching work orders</p>
          <p className="mt-1 text-xs text-ink-muted">
            No work orders match the query &ldquo;{search}&rdquo;. Try another search or clear the filter.
          </p>
          <button
            type="button"
            onClick={() => setSearch('')}
            className="mt-3 inline-flex items-center h-10 rounded-full border border-border-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-sunk cursor-pointer"
          >
            Clear search
          </button>
        </div>
      ) : view === 'board' ? (
        <ProductionKanban
          columns={boardColumns}
          workOrders={filteredWorkOrders}
          onSelectWorkOrder={(id) => setSelectedWorkOrderId(id)}
        />
      ) : (
        <ProductionGantt
          workOrders={filteredWorkOrders}
          onSelectWorkOrder={(id) => setSelectedWorkOrderId(id)}
        />
      )}

      {/* Slide-Over Work Order Floor Drawer */}
      <WorkOrderDrawer
        workOrderId={selectedWorkOrderId}
        onClose={() => setSelectedWorkOrderId(null)}
      />
    </div>
  );
}
