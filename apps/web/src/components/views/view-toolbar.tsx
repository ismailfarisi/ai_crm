'use client';

import React from 'react';
import { Table, Kanban, Search, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ViewLayoutType } from '@saas/shared';

interface ViewToolbarProps {
  viewType: ViewLayoutType;
  onViewTypeChange: (type: ViewLayoutType) => void;
  search: string;
  onSearchChange: (search: string) => void;
  onOpenFilter?: () => void;
  filterCount?: number;
  actionSlot?: React.ReactNode;
}

export function ViewToolbar({
  viewType,
  onViewTypeChange,
  search,
  onSearchChange,
  onOpenFilter,
  filterCount = 0,
  actionSlot,
}: ViewToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2 px-1 mb-3">
      {/* Left: View Switcher & Search */}
      <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:flex-1">
        <div className="flex items-center shrink-0 rounded-full border border-border-strong bg-surface-muted/40 p-0.5">
          <button
            type="button"
            onClick={() => onViewTypeChange('table')}
            aria-label="Table"
            aria-pressed={viewType === 'table'}
            className={`flex items-center gap-1.5 h-9 px-3 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              viewType === 'table' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Table className="size-3.5" />
            <span className="hidden sm:inline">Table</span>
          </button>
          <button
            type="button"
            onClick={() => onViewTypeChange('kanban')}
            aria-label="Pipeline"
            aria-pressed={viewType === 'kanban'}
            className={`flex items-center gap-1.5 h-9 px-3 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              viewType === 'kanban' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Kanban className="size-3.5" />
            <span className="hidden sm:inline">Pipeline</span>
          </button>
        </div>

        <div className="relative min-w-0 flex-1 sm:flex-none">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-ink-subtle" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Search"
            placeholder="Search..."
            className="h-10 w-full rounded-full border border-border-control bg-surface pl-9 pr-3 text-sm text-ink placeholder:text-ink-subtle focus:border-brand-ring focus:outline-hidden focus:ring-1 focus:ring-brand-ring sm:w-64"
          />
        </div>
      </div>

      {/* Right: Filters & Actions */}
      <div className="flex items-center gap-2">
        {onOpenFilter && (
          <Button variant="outline" size="sm" onClick={onOpenFilter} className="gap-1.5 text-xs">
            <SlidersHorizontal className="size-3.5" />
            <span>Filter</span>
            {filterCount > 0 && (
              <span className="bg-brand text-on-brand text-[11px] px-1.5 rounded-full font-semibold">
                {filterCount}
              </span>
            )}
          </Button>
        )}
        {actionSlot}
      </div>
    </div>
  );
}
