'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SortingState } from '@tanstack/react-table';
import type { PaginatedResult } from '@saas/shared';
import type {
  ExportAllResult,
  ServerPagination,
  ServerSearch,
  ServerSorting,
} from '@/components/ui/data-table';

/** The API refuses a `limit` above this on every list endpoint. */
export const MAX_PAGE_SIZE = 100;

export const DEFAULT_PAGE_SIZE = 25;

/** The most rows an export fetches; past this it says it stopped short. */
export const EXPORT_ROW_CAP = 10_000;

export type SortOrder = 'ASC' | 'DESC';

/**
 * Every row a paged list endpoint has for `params` (its search, filters and
 * sort), fetched a page of `MAX_PAGE_SIZE` at a time, up to `cap` rows.
 *
 * An export used to write only the page on screen. `capped` says whether the
 * list held more than `cap`, so the caller can say the file is incomplete.
 * Rows that shift between pages while this runs are kept once, by `getId`.
 */
export async function fetchAllPages<T, P extends object>(
  list: (params: P & { page: number; limit: number }) => Promise<PaginatedResult<T>>,
  params: P,
  { cap = EXPORT_ROW_CAP, getId }: { cap?: number; getId?: (row: T) => string } = {},
): Promise<ExportAllResult<T>> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let total = 0;
  const maxPages = Math.ceil(cap / MAX_PAGE_SIZE) + 1;
  for (let page = 1; page <= maxPages && rows.length < cap; page++) {
    const result = await list({ ...params, page, limit: MAX_PAGE_SIZE });
    total = result.meta.total;
    for (const row of result.items) {
      if (getId) {
        const id = getId(row);
        if (seen.has(id)) continue;
        seen.add(id);
      }
      rows.push(row);
    }
    if (result.items.length < MAX_PAGE_SIZE || page * MAX_PAGE_SIZE >= total) break;
  }
  const kept = rows.slice(0, cap);
  return { rows: kept, total: Math.max(total, kept.length), capped: total > kept.length };
}

/**
 * The last page that still has rows, for when the total shrinks under the page
 * being shown (the last row on the last page deleted, a narrower search).
 */
export function lastPage(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * Page, page size and a debounced search for a list the API pages.
 *
 * These lists used to fetch `{ page: 1, limit: 100 }` once and search and page
 * in the browser, so record 101 onwards could not be seen or found. `params`
 * goes to the list endpoint as is; `table(total)` and `searchProps` go to
 * `DataTable`, which then shows the API's total and pages through it.
 */
export function useServerPaging<SortBy extends string = string>({
  initialPageSize = DEFAULT_PAGE_SIZE,
  debounceMs = 300,
  sortFields,
}: {
  initialPageSize?: number;
  debounceMs?: number;
  /**
   * Table column id to the API's `sortBy` for it. Only these columns can be
   * sorted: sorting the 25 rows on screen would mislead, so a column the API
   * can't sort by isn't sortable at all. Pass a constant, not a new object.
   */
  sortFields?: Readonly<Record<string, SortBy>>;
} = {}) {
  const [page, setPage] = useState(1);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pageSize, setPageSize] = useState(Math.min(initialPageSize, MAX_PAGE_SIZE));
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Debounced so typing doesn't fire a request per keystroke; a new search
  // starts from its first page.
  useEffect(() => {
    const term = search.trim();
    if (term === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(term);
      setPage(1);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch, debounceMs]);

  const resetPage = useCallback(() => setPage(1), []);

  const sort = sorting[0];
  const sortBy = sort ? sortFields?.[sort.id] : undefined;
  const sortDesc = sort?.desc ?? false;

  const params = useMemo(
    (): { page: number; limit: number; search?: string; sortBy?: SortBy; sortOrder?: SortOrder } => ({
      page,
      limit: pageSize,
      search: debouncedSearch || undefined,
      ...(sortBy ? { sortBy, sortOrder: sortDesc ? 'DESC' : 'ASC' } : {}),
    }),
    [page, pageSize, debouncedSearch, sortBy, sortDesc],
  );

  // A new sort starts from the first page, like a new search.
  const sortingProps: ServerSorting | undefined = useMemo(
    () =>
      sortFields
        ? {
            sorting,
            sortableColumnIds: Object.keys(sortFields),
            onSortingChange: (next) => {
              setSorting(next.filter((s) => s.id in sortFields).slice(0, 1));
              setPage(1);
            },
          }
        : undefined,
    [sortFields, sorting],
  );

  const table = useCallback(
    (total: number | undefined): ServerPagination => ({
      page,
      pageSize,
      total: total ?? 0,
      onPageChange: setPage,
      onPageSizeChange: (size) => {
        setPageSize(Math.min(size, MAX_PAGE_SIZE));
        setPage(1);
      },
    }),
    [page, pageSize],
  );

  const searchProps: ServerSearch = useMemo(
    () => ({ value: search, onChange: setSearch }),
    [search],
  );

  return {
    params,
    page,
    pageSize,
    search,
    setSearch,
    debouncedSearch,
    setPage,
    resetPage,
    table,
    searchProps,
    sorting,
    sortingProps,
  };
}

/**
 * Steps back to the last page with rows once the total says the current one
 * is empty. Call with the list's `meta.total` after each load.
 */
export function useClampPage(
  paging: { page: number; pageSize: number; setPage: (page: number) => void },
  total: number | undefined,
) {
  const { page, pageSize, setPage } = paging;
  useEffect(() => {
    if (total === undefined) return;
    const last = lastPage(total, pageSize);
    if (page > last) setPage(last);
  }, [total, page, pageSize, setPage]);
}
