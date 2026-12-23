'use client';

import React, { useState, useMemo, useEffect } from 'react';
import {
  ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  SortingState,
  useReactTable,
  VisibilityState,
  RowSelectionState,
} from '@tanstack/react-table';

import { EmptyState, Skeleton } from '@/components/ui/primitives';
import { TableIcon } from 'lucide-react';
import { DataTableToolbar, ViewMode, DensityMode } from './data-table/data-table-toolbar';
import { DataTablePagination } from './data-table/data-table-pagination';
import { DataTableCardGrid } from './data-table/data-table-card-grid';

/**
 * Paging done by the API. `page` counts from 1, as the API's does; the table
 * shows `total` and asks for other pages instead of slicing `data`, which is
 * only ever the current page.
 */
export interface ServerPagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
}

/** Search done by the API: the toolbar's box drives `value` and filters nothing itself. */
export interface ServerSearch {
  value: string;
  onChange: (value: string) => void;
}

/**
 * Sorting done by the API. Only `sortableColumnIds` can be sorted; on a list
 * the API pages, sorting the page in the browser would only reorder the rows
 * on screen, so any other column's header is plain text.
 */
export interface ServerSorting {
  sorting: SortingState;
  onSortingChange: (sorting: SortingState) => void;
  sortableColumnIds: readonly string[];
}

/** Every row matching the list's search and filters, for an export. */
export interface ExportAllResult<TData> {
  rows: TData[];
  /** How many rows matched; more than `rows.length` when `capped`. */
  total: number;
  capped: boolean;
}

/** A column's id as the table resolves it: `id`, else its `accessorKey`. */
function columnIdOf<TData, TValue>(column: ColumnDef<TData, TValue>): string | undefined {
  if (column.id) return column.id;
  const key = (column as { accessorKey?: unknown }).accessorKey;
  return key === undefined ? undefined : String(key).replace(/\./g, '_');
}

export interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  getRowId?: (row: TData) => string;
  isLoading?: boolean;

  // View Mode Settings
  defaultViewMode?: ViewMode;
  renderCard?: (item: TData, isSelected: boolean, onToggleSelect: () => void) => React.ReactNode;
  cardTitleKey?: keyof TData;
  cardSubtitleKey?: keyof TData;

  // Feature Flags
  enableSearch?: boolean;
  searchPlaceholder?: string;
  enableColumnToggles?: boolean;
  enableRowSelection?: boolean;
  enableDensityToggle?: boolean;
  enableExport?: boolean;
  enableViewToggle?: boolean;

  // Handlers & Custom Nodes
  onRowSelect?: (selectedRows: TData[]) => void;
  toolbarActions?: React.ReactNode;
  bulkActions?: (selectedRows: TData[], clearSelection: () => void) => React.ReactNode;

  // Pagination
  pageSizeOptions?: number[];
  initialPageSize?: number;
  /** The rows are one page of a list the API pages; see `useServerPaging`. */
  serverPagination?: ServerPagination;
  serverSearch?: ServerSearch;
  /** With `serverPagination`: the columns the API sorts. Without it, nothing sorts. */
  serverSorting?: ServerSorting;
  /**
   * With `serverPagination`: fetches every matching row for an export, so
   * the file is not just the page on screen. A selection still exports as is.
   */
  serverExport?: () => Promise<ExportAllResult<TData>>;

  // Empty State
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: React.ReactNode;
  emptyAction?: React.ReactNode;

  className?: string;
}

export function DataTable<TData, TValue>({
  columns: userColumns,
  data,
  getRowId,
  isLoading = false,
  defaultViewMode = 'auto',
  renderCard,
  cardTitleKey,
  cardSubtitleKey,
  enableSearch = true,
  searchPlaceholder = 'Search records...',
  enableColumnToggles = true,
  enableRowSelection = false,
  enableDensityToggle = true,
  enableExport = true,
  enableViewToggle = true,
  onRowSelect,
  toolbarActions,
  bulkActions,
  pageSizeOptions = [10, 25, 50, 100],
  initialPageSize = 10,
  serverPagination,
  serverSearch,
  serverSorting,
  serverExport,
  emptyTitle = 'No data found',
  emptyDescription = 'There are no records matching your criteria.',
  emptyIcon = <TableIcon className="size-8 text-ink-muted" />,
  emptyAction,
  className = '',
}: DataTableProps<TData, TValue>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [viewMode, setViewMode] = useState<ViewMode>(defaultViewMode);
  const [density, setDensity] = useState<DensityMode>('comfortable');
  const [isMobile, setIsMobile] = useState(false);

  // Detect Mobile Breakpoint for 'auto' view mode
  useEffect(() => {
    const checkMobile = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // On a list the API pages, a column sorts only if the API can sort by it.
  const serverPaged = serverPagination !== undefined;
  const sortableIds = serverSorting?.sortableColumnIds;
  const sortedColumns = useMemo(() => {
    if (!serverPaged) return userColumns;
    return userColumns.map((column) => {
      const id = columnIdOf(column);
      const sortable =
        column.enableSorting !== false && id !== undefined && (sortableIds ?? []).includes(id);
      return { ...column, enableSorting: sortable };
    });
  }, [userColumns, serverPaged, sortableIds]);

  // Prepend Row Selection Checkbox column if enabled
  const columns = useMemo(() => {
    if (!enableRowSelection) return sortedColumns;

    const selectColumn: ColumnDef<TData, any> = {
      id: 'select',
      header: ({ table }) => (
        <input
          type="checkbox"
          checked={table.getIsAllPageRowsSelected()}
          onChange={table.getToggleAllPageRowsSelectedHandler()}
          aria-label="Select all"
          className="rounded border-border text-brand focus:ring-brand cursor-pointer"
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          checked={row.getIsSelected()}
          onChange={row.getToggleSelectedHandler()}
          aria-label="Select row"
          className="rounded border-border text-brand focus:ring-brand cursor-pointer"
        />
      ),
      enableSorting: false,
      enableHiding: false,
    };

    return [selectColumn, ...sortedColumns];
  }, [sortedColumns, enableRowSelection]);

  const searchValue = serverSearch ? serverSearch.value : globalFilter;
  const setSearchValue = serverSearch ? serverSearch.onChange : setGlobalFilter;

  const table = useReactTable({
    data,
    columns,
    getRowId,
    state: {
      sorting: serverSorting ? serverSorting.sorting : sorting,
      globalFilter: searchValue,
      columnVisibility,
      rowSelection,
      ...(serverPagination
        ? {
            pagination: {
              pageIndex: serverPagination.page - 1,
              pageSize: serverPagination.pageSize,
            },
          }
        : {}),
    },
    initialState: {
      pagination: {
        pageSize: initialPageSize,
      },
    },
    ...(serverPagination
      ? {
          manualPagination: true,
          rowCount: serverPagination.total,
          onPaginationChange: (updater) => {
            const current = {
              pageIndex: serverPagination.page - 1,
              pageSize: serverPagination.pageSize,
            };
            const next = typeof updater === 'function' ? updater(current) : updater;
            if (next.pageSize !== current.pageSize) {
              serverPagination.onPageSizeChange?.(next.pageSize);
            } else if (next.pageIndex !== current.pageIndex) {
              serverPagination.onPageChange(next.pageIndex + 1);
            }
          },
        }
      : {}),
    manualFiltering: serverSearch !== undefined,
    // The API sorted the page already; re-sorting it here would only shuffle
    // the rows on screen.
    manualSorting: serverPaged,
    onSortingChange: serverSorting
      ? (updater) =>
          serverSorting.onSortingChange(
            typeof updater === 'function' ? updater(serverSorting.sorting) : updater,
          )
      : setSorting,
    onGlobalFilterChange: (updater) =>
      setSearchValue(typeof updater === 'function' ? updater(searchValue) : updater),
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  // Notify parent on row selection change
  useEffect(() => {
    if (onRowSelect) {
      const selected = table.getSelectedRowModel().rows.map((r) => r.original);
      onRowSelect(selected);
    }
  }, [rowSelection, table, onRowSelect]);

  const activeView = viewMode === 'auto' ? (isMobile ? 'card' : 'table') : viewMode;

  if (isLoading) {
    return (
      <div className="space-y-3 p-4 border border-border/60 rounded-2xl bg-surface shadow-[0_2px_10px_rgba(0,0,0,0.015)]">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  return (
    <div className={`bg-surface rounded-2xl border border-border/60 shadow-[0_2px_10px_rgba(0,0,0,0.015)] overflow-hidden ${className}`}>
      {/* Header Toolbar */}
      <DataTableToolbar
        table={table}
        globalFilter={searchValue}
        setGlobalFilter={setSearchValue}
        activeView={activeView}
        setViewMode={setViewMode}
        density={density}
        setDensity={setDensity}
        enableSearch={enableSearch}
        searchPlaceholder={searchPlaceholder}
        enableColumnToggles={enableColumnToggles}
        enableDensityToggle={enableDensityToggle}
        enableExport={enableExport}
        enableViewToggle={enableViewToggle}
        toolbarActions={toolbarActions}
        bulkActions={bulkActions}
        serverExport={serverPaged ? serverExport : undefined}
      />

      {/* Main Content Area: Table vs Cards vs Empty */}
      {table.getRowModel().rows.length === 0 ? (
        <div className="p-8">
          <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} />
        </div>
      ) : activeView === 'card' ? (
        <DataTableCardGrid
          table={table}
          renderCard={renderCard}
          cardTitleKey={cardTitleKey}
          cardSubtitleKey={cardSubtitleKey}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border/30 bg-surface-muted/30">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      className={`px-4 ${
                        density === 'compact' ? 'py-2' : 'py-3'
                      } text-xs font-semibold text-ink-muted uppercase tracking-wider select-none`}
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-border/20 bg-transparent">
              {table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className={`border-b border-border/20 transition-colors ${
                    row.getIsSelected() ? 'bg-brand-soft/40' : 'hover:bg-surface-muted/20'
                  }`}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td
                      key={cell.id}
                      className={`px-4 ${
                        density === 'compact' ? 'py-2.5' : 'py-3.5'
                      } text-ink`}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer Pagination */}
      <DataTablePagination table={table} pageSizeOptions={pageSizeOptions} />
    </div>
  );
}
