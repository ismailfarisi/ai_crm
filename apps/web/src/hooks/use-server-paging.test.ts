import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { lastPage, MAX_PAGE_SIZE, useClampPage, useServerPaging } from './use-server-paging';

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
