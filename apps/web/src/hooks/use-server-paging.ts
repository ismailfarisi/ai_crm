'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ServerPagination, ServerSearch } from '@/components/ui/data-table';

/** The API refuses a `limit` above this on every list endpoint. */
export const MAX_PAGE_SIZE = 100;

export const DEFAULT_PAGE_SIZE = 25;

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
export function useServerPaging({
  initialPageSize = DEFAULT_PAGE_SIZE,
  debounceMs = 300,
}: { initialPageSize?: number; debounceMs?: number } = {}) {
  const [page, setPage] = useState(1);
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

  const params = useMemo(
    () => ({ page, limit: pageSize, search: debouncedSearch || undefined }),
    [page, pageSize, debouncedSearch],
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
