'use client';

import React, { useState } from 'react';
import { Table } from '@tanstack/react-table';
import {
  Search,
  X,
  Columns,
  Download,
  LayoutGrid,
  Table as TableIcon,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportToCSV, exportToJSON } from './data-table-export';
import { columnLabel } from './column-label';
import type { ExportAllResult } from '../data-table';

export type ViewMode = 'table' | 'card' | 'auto';
export type DensityMode = 'comfortable' | 'compact';

interface DataTableToolbarProps<TData> {
  table: Table<TData>;
  globalFilter: string;
  setGlobalFilter: (val: string) => void;
  /** The view on screen: 'auto' already settled by the screen's width. */
  activeView: 'table' | 'card';
  setViewMode: (mode: ViewMode) => void;
  density: DensityMode;
  setDensity: (density: DensityMode) => void;
  enableSearch?: boolean;
  searchPlaceholder?: string;
  enableColumnToggles?: boolean;
  enableDensityToggle?: boolean;
  enableExport?: boolean;
  enableViewToggle?: boolean;
  toolbarActions?: React.ReactNode;
  bulkActions?: (selectedRows: TData[], clearSelection: () => void) => React.ReactNode;
  /** Every matching row, for a list the API pages; see `DataTable`. */
  serverExport?: () => Promise<ExportAllResult<TData>>;
}

export function DataTableToolbar<TData>({
  table,
  globalFilter,
  setGlobalFilter,
  activeView,
  setViewMode,
  density,
  setDensity,
  enableSearch = true,
  searchPlaceholder = 'Search all columns...',
  enableColumnToggles = true,
  enableDensityToggle = true,
  enableExport = true,
  enableViewToggle = true,
  toolbarActions,
  bulkActions,
  serverExport,
}: DataTableToolbarProps<TData>) {
  const [showColumnDropdown, setShowColumnDropdown] = useState(false);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);

  const selectedRows = table.getSelectedRowModel().rows.map((r) => r.original);
  const hasSelection = selectedRows.length > 0;

  // A selection exports as selected. Otherwise a list the API pages fetches
  // every matching row, not just the page on screen.
  const rowsForExport = async (): Promise<TData[]> => {
    if (hasSelection) return selectedRows;
    if (!serverExport) return table.getFilteredRowModel().rows.map((r) => r.original);
    const result = await serverExport();
    if (result.capped) {
      setExportNote(
        `Exported the first ${result.rows.length.toLocaleString()} of ${result.total.toLocaleString()} rows. Narrow the search or filters to export the rest.`,
      );
    }
    return result.rows;
  };

  const runExport = async (write: (rows: TData[]) => void) => {
    setShowExportDropdown(false);
    setExportNote(null);
    setExporting(true);
    try {
      const rows = await rowsForExport();
      if (rows.length === 0) setExportNote('Nothing to export.');
      else write(rows);
    } catch (err) {
      setExportNote(
        `Export failed: ${err instanceof Error ? err.message : 'please try again.'}`,
      );
    } finally {
      setExporting(false);
    }
  };

  const handleExportCSV = () => runExport((rows) => exportToCSV(rows as any));

  const handleExportJSON = () => runExport((rows) => exportToJSON(rows as any));

  return (
    <div className="flex flex-col gap-3 p-4 border-b border-border/30 bg-transparent">
      {/* Bulk Action Banner if rows selected */}
      {hasSelection && (
        <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-brand/30 bg-brand-soft/50 text-xs text-ink">
          <div className="flex items-center gap-2 font-medium">
            <span className="size-2 rounded-full bg-brand" />
            <span>{selectedRows.length} item(s) selected</span>
          </div>
          <div className="flex items-center gap-2">
            {bulkActions && bulkActions(selectedRows, () => table.resetRowSelection())}
            <Button
              variant="outline"
              size="sm"
              onClick={() => table.resetRowSelection()}
              className="text-xs"
            >
              Clear Selection
            </Button>
          </div>
        </div>
      )}

      {/* Main Toolbar Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left Side: Search Bar */}
        {enableSearch && (
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-ink-muted pointer-events-none" />
            <input
              type="text"
              aria-label={searchPlaceholder}
              value={globalFilter ?? ''}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full h-10 pl-10 pr-10 rounded-full border border-border-strong bg-surface-muted/50 text-sm text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:ring-1 focus:ring-brand focus:border-brand transition-colors"
            />
            {globalFilter && (
              <button
                type="button"
                onClick={() => setGlobalFilter('')}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer p-2 rounded-full hover:bg-surface-muted transition-colors"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Right Side: Toggles & Actions */}
        <div className="flex flex-wrap items-center gap-2 ml-auto">
          {toolbarActions}

          {/* Column Toggle Dropdown */}
          {enableColumnToggles && (
            <div className="relative">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowColumnDropdown(!showColumnDropdown)}
                aria-expanded={showColumnDropdown}
                className="gap-1.5 text-xs"
              >
                <Columns className="size-3.5" />
                <span>Columns</span>
              </Button>
              {showColumnDropdown && (
                <div className="absolute right-0 mt-1 z-20 w-48 rounded-xl border border-border bg-surface p-2 shadow-lg max-h-60 overflow-y-auto">
                  <div className="text-xs font-semibold text-ink-muted px-2 py-1">
                    Toggle Columns
                  </div>
                  {table
                    .getAllColumns()
                    .filter((col) => col.getCanHide())
                    .map((col) => (
                      <label
                        key={col.id}
                        className="flex items-center gap-2 px-2 py-1.5 text-xs text-ink hover:bg-surface-muted rounded-lg cursor-pointer select-none transition-colors"
                      >
                        <input
                          type="checkbox"
                          checked={col.getIsVisible()}
                          onChange={col.getToggleVisibilityHandler()}
                          className="rounded border-border text-brand focus:ring-brand"
                        />
                        <span>{columnLabel(col)}</span>
                      </label>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* Density Toggle */}
          {enableDensityToggle && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDensity(density === 'comfortable' ? 'compact' : 'comfortable')}
              aria-label={`Switch to ${density === 'comfortable' ? 'compact' : 'comfortable'} rows`}
              title={`Switch to ${density === 'comfortable' ? 'compact' : 'comfortable'} mode`}
              className="gap-1.5 text-xs"
            >
              {density === 'comfortable' ? (
                <Minimize2 className="size-3.5" />
              ) : (
                <Maximize2 className="size-3.5" />
              )}
              <span className="hidden sm:inline capitalize">{density}</span>
            </Button>
          )}

          {/* Export Dropdown */}
          {enableExport && (
            <div className="relative">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowExportDropdown(!showExportDropdown)}
                aria-label="Export"
                aria-expanded={showExportDropdown}
                disabled={exporting}
                className="gap-1.5 text-xs"
              >
                <Download className="size-3.5" />
                <span className="hidden sm:inline">{exporting ? 'Exporting…' : 'Export'}</span>
              </Button>
              {showExportDropdown && (
                <div className="absolute right-0 mt-1 z-20 w-36 rounded-xl border border-border bg-surface p-1.5 shadow-lg">
                  <button
                    type="button"
                    onClick={handleExportCSV}
                    className="w-full text-left px-3 py-2.5 sm:py-1.5 text-xs text-ink hover:bg-surface-muted rounded-lg cursor-pointer transition-colors"
                  >
                    Export as CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJSON}
                    className="w-full text-left px-3 py-2.5 sm:py-1.5 text-xs text-ink hover:bg-surface-muted rounded-lg cursor-pointer transition-colors"
                  >
                    Export as JSON
                  </button>
                </div>
              )}
            </div>
          )}

          {/* View Switcher Button Group */}
          {enableViewToggle && (
            <div className="flex items-center rounded-full border border-border-strong p-0.5 bg-surface-muted/40">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                title="Table view"
                aria-label="Table view"
                aria-pressed={activeView === 'table'}
                className={`grid size-9 place-items-center sm:size-7 rounded-full text-xs transition-colors cursor-pointer ${
                  activeView === 'table' ? 'bg-surface shadow-xs text-ink font-medium' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <TableIcon className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('card')}
                title="Card view"
                aria-label="Card view"
                aria-pressed={activeView === 'card'}
                className={`grid size-9 place-items-center sm:size-7 rounded-full text-xs transition-colors cursor-pointer ${
                  activeView === 'card' ? 'bg-surface shadow-xs text-ink font-medium' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <LayoutGrid className="size-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {exportNote && (
        <p role="status" className="flex items-center justify-between gap-2 text-xs text-ink-muted">
          <span>{exportNote}</span>
          <button
            type="button"
            onClick={() => setExportNote(null)}
            aria-label="Dismiss"
            className="text-ink-muted hover:text-ink cursor-pointer p-0.5 rounded-full hover:bg-surface-muted transition-colors"
          >
            <X className="size-3.5" />
          </button>
        </p>
      )}
    </div>
  );
}
