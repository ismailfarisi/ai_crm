import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { useQuotes } from './use-quotes';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/endpoints', () => ({
  api: {
    quotes: {
      list: vi.fn(async () => []),
      signal: vi.fn(async (id: string) => ({ id })),
    },
  },
}));

describe('useQuotes sendSignal', () => {
  beforeEach(() => vi.mocked(toast.success).mockClear());

  // The verb was the action plus "d": "rejectd", "overrided".
  it.each([
    ['APPROVE', 'Quote approved successfully'],
    ['REJECT', 'Quote rejected successfully'],
    ['OVERRIDE', 'Quote overridden successfully'],
  ] as const)('says %s in plain English', async (action, message) => {
    const { result } = renderHook(() => useQuotes());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.sendSignal('q1', action));

    expect(toast.success).toHaveBeenCalledWith(message);
  });
});
