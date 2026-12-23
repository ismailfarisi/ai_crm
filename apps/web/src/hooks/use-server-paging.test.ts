import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  EXPORT_ROW_CAP,
  fetchAllPages,
  lastPage,
  MAX_PAGE_SIZE,
  useClampPage,
  useServerPaging,
} from './use-server-paging';

describe('lastPage', () => {
  it('is the page holding the last row', () => {
    expect(lastPage(240, 25)).toBe(10);
    expect(lastPage(250, 25)).toBe(10);
    expect(lastPage(251, 25)).toBe(11);
  });

  it('is never below 1, even for an empty list', () => {
    expect(lastPage(0, 25)).toBe(1);
  });
});

describe('useServerPaging', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks for one page at a time instead of the first hundred', () => {
    const { result } = renderHook(() => useServerPaging());
    expect(result.current.params).toEqual({ page: 1, limit: 25, search: undefined });
  });

  it('moves to the page the table asks for', () => {
    const { result } = renderHook(() => useServerPaging());
    act(() => result.current.table(240).onPageChange(5));
    expect(result.current.params.page).toBe(5);
    expect(result.current.table(240)).toMatchObject({ page: 5, pageSize: 25, total: 240 });
  });

  it('sends the search to the API once typing stops, from the first page', () => {
    const { result } = renderHook(() => useServerPaging());
    act(() => result.current.table(240).onPageChange(4));
    act(() => result.current.setSearch('  acme '));
    expect(result.current.params.search).toBeUndefined();

    act(() => vi.advanceTimersByTime(300));

    expect(result.current.params).toEqual({ page: 1, limit: 25, search: 'acme' });
    expect(result.current.debouncedSearch).toBe('acme');
  });

  it('starts from the first page with a new page size, never above what the API allows', () => {
    const { result } = renderHook(() => useServerPaging());
    act(() => result.current.table(240).onPageChange(3));
    act(() => result.current.table(240).onPageSizeChange?.(500));
    expect(result.current.params).toMatchObject({ page: 1, limit: MAX_PAGE_SIZE });
  });
});

describe('useClampPage', () => {
  it('steps back when the total no longer reaches the current page', () => {
    const setPage = vi.fn();
    renderHook(() => useClampPage({ page: 4, pageSize: 25, setPage }, 60));
    expect(setPage).toHaveBeenCalledWith(3);
  });

  it('leaves a page that still has rows alone, and waits for a total', () => {
    const setPage = vi.fn();
    renderHook(() => useClampPage({ page: 2, pageSize: 25, setPage }, 60));
    renderHook(() => useClampPage({ page: 9, pageSize: 25, setPage }, undefined));
    expect(setPage).not.toHaveBeenCalled();
  });
});

/*
 * Sorting a list the API pages used to reorder only the 25 rows on screen.
 * The sort now goes to the API, and only for columns it can sort by.
 */
describe('useServerPaging sorting', () => {
  const sortFields = { companyName: 'companyName', createdAt: 'createdAt' } as const;

  it('sends no sort until a column is sorted, so the API default applies', () => {
    const { result } = renderHook(() => useServerPaging({ sortFields }));
    expect(result.current.params).not.toHaveProperty('sortBy');
    expect(result.current.sortingProps?.sortableColumnIds).toEqual(['companyName', 'createdAt']);
  });

  it("sends the column's sort to the API and starts from the first page", () => {
    const { result } = renderHook(() => useServerPaging({ sortFields }));
    act(() => result.current.table(240).onPageChange(4));

    act(() => result.current.sortingProps!.onSortingChange([{ id: 'companyName', desc: false }]));
    expect(result.current.params).toMatchObject({ page: 1, sortBy: 'companyName', sortOrder: 'ASC' });

    act(() => result.current.table(240).onPageChange(2));
    act(() => result.current.sortingProps!.onSortingChange([{ id: 'companyName', desc: true }]));
    expect(result.current.params).toMatchObject({ page: 1, sortBy: 'companyName', sortOrder: 'DESC' });
  });

  it('ignores a column the API cannot sort by', () => {
    const { result } = renderHook(() => useServerPaging({ sortFields }));
    act(() => result.current.sortingProps!.onSortingChange([{ id: 'notes', desc: false }]));
    expect(result.current.params).not.toHaveProperty('sortBy');
    expect(result.current.sorting).toEqual([]);
  });

  it('offers no sorting without sort fields', () => {
    const { result } = renderHook(() => useServerPaging());
    expect(result.current.sortingProps).toBeUndefined();
  });
});

/*
 * Exporting a list the API pages used to write only the page on screen.
 */
describe('fetchAllPages', () => {
  function fakeList(total: number) {
    const rows = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
    return vi.fn(async (params: { page: number; limit: number }) => {
      const start = (params.page - 1) * params.limit;
      return {
        items: rows.slice(start, start + params.limit),
        meta: {
          total,
          page: params.page,
          limit: params.limit,
          totalPages: Math.max(1, Math.ceil(total / params.limit)),
          hasNextPage: start + params.limit < total,
          hasPreviousPage: params.page > 1,
        },
      };
    });
  }

  it('fetches every page, a hundred at a time, with the same search, filters and sort', async () => {
    const list = fakeList(250);
    const params = { page: 3, limit: 25, search: 'acme', status: 'PAID', sortBy: 'dueDate', sortOrder: 'ASC' as const };

    const result = await fetchAllPages(list, params);

    expect(result).toMatchObject({ total: 250, capped: false });
    expect(result.rows).toHaveLength(250);
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls.map(([p]) => p)).toEqual([1, 2, 3].map((page) => ({
      ...params,
      page,
      limit: MAX_PAGE_SIZE,
    })));
  });

  it('stops at the cap and says the file is short', async () => {
    const list = fakeList(1050);
    const result = await fetchAllPages(list, {}, { cap: 500 });
    expect(result.rows).toHaveLength(500);
    expect(result).toMatchObject({ total: 1050, capped: true });
    expect(list).toHaveBeenCalledTimes(5);
  });

  it('caps at ten thousand rows by default', () => {
    expect(EXPORT_ROW_CAP).toBe(10_000);
  });

  it('handles an empty list in one request', async () => {
    const list = fakeList(0);
    expect(await fetchAllPages(list, {})).toEqual({ rows: [], total: 0, capped: false });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('keeps a row once if it shifts onto the next page mid-export', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        items: Array.from({ length: 100 }, (_, i) => ({ id: `r${i}` })),
        meta: { total: 150 },
      })
      .mockResolvedValueOnce({
        items: [{ id: 'r99' }, ...Array.from({ length: 50 }, (_, i) => ({ id: `r${100 + i}` }))],
        meta: { total: 150 },
      });
    const result = await fetchAllPages(list, {}, { getId: (r: { id: string }) => r.id });
    expect(result.rows).toHaveLength(150);
    expect(new Set(result.rows.map((r) => r.id)).size).toBe(150);
  });
});
