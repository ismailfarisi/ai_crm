'use client';

import React from 'react';
import { Table, flexRender } from '@tanstack/react-table';
import { columnLabel } from './column-label';

interface DataTableCardGridProps<TData> {
  table: Table<TData>;
  renderCard?: (item: TData, isSelected: boolean, onToggleSelect: () => void) => React.ReactNode;
  cardTitleKey?: keyof TData;
  cardSubtitleKey?: keyof TData;
}

export function DataTableCardGrid<TData>({
  table,
  renderCard,
  cardTitleKey,
  cardSubtitleKey,
}: DataTableCardGridProps<TData>) {
  const rows = table.getRowModel().rows;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 p-4">
      {rows.map((row) => {
        const isSelected = row.getIsSelected();
        const item = row.original;

        if (renderCard) {
          return (
            <React.Fragment key={row.id}>
              {renderCard(item, isSelected, () => row.toggleSelected())}
            </React.Fragment>
          );
        }

        const visibleCells = row.getVisibleCells();
        const selectCell = visibleCells.find((c) => c.column.id === 'select');
        // The title field is already the card's heading; don't repeat it below.
        const contentCells = visibleCells.filter(
          (c) => c.column.id !== 'select' && c.column.id !== 'actions' && c.column.id !== cardTitleKey
        );
        const actionsCell = visibleCells.find((c) => c.column.id === 'actions');
        // Keeps the title column's own cell, so a title that links to the record still opens it.
        const titleCell = cardTitleKey
          ? visibleCells.find((c) => c.column.id === cardTitleKey)
          : undefined;

        const titleVal = cardTitleKey ? String(item[cardTitleKey] ?? '') : undefined;
        const subtitleVal = cardSubtitleKey ? String(item[cardSubtitleKey] ?? '') : undefined;

        return (
          <div
            key={row.id}
            className={`flex flex-col justify-between rounded-2xl border p-4 transition ${
              isSelected
                ? 'border-brand bg-brand-soft/40 shadow-xs'
                : 'border-border bg-surface hover:border-brand/40 hover:shadow-xs'
            }`}
          >
            <div>
              {/* Card Top Row: Checkbox, Title & Actions */}
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 mb-3 border-b border-border/30">
                <div className="flex min-w-36 flex-1 items-center gap-3">
                  {selectCell && (
                    <div className="pt-0.5">
                      {flexRender(selectCell.column.columnDef.cell, selectCell.getContext())}
                    </div>
                  )}
                  <div className="min-w-0">
                    {titleCell ? (
                      <h4 className="text-sm font-semibold text-ink line-clamp-2 break-words">
                        {flexRender(titleCell.column.columnDef.cell, titleCell.getContext())}
                      </h4>
                    ) : (
                      titleVal && (
                        <h4 className="text-sm font-semibold text-ink line-clamp-2 break-words">{titleVal}</h4>
                      )
                    )}
                    {subtitleVal && (
                      <p className="text-xs text-ink-muted line-clamp-1">{subtitleVal}</p>
                    )}
                  </div>
                </div>
                {actionsCell && (
                  <div>
                    {flexRender(actionsCell.column.columnDef.cell, actionsCell.getContext())}
                  </div>
                )}
              </div>

              {/* Card Body: Key-Value Field Grid */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                {contentCells.map((cell) => (
                  <div key={cell.id} className="space-y-0.5">
                    <span className="text-xs font-medium text-ink-muted">
                      {columnLabel(cell.column)}
                    </span>
                    <div className="text-ink font-medium">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
