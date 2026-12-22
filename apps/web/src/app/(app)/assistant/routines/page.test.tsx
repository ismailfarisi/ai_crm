import { act, Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Page from './page';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/client', () => ({ apiFetch: api }));
vi.mock('@/components/auth/can', () => ({ Can: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/session-context', () => ({
  useSession: () => ({ session: { organization: { id: 'org' }, user: { id: 'staff' } } }),
}));

describe('Business routines', () => {
  it('saves only manual plans when the user adds a draft to a daily check', async () => {
    api.mockResolvedValue({
      runs: [],
      routines: [],
      memories: [],
      metrics: { runs: 0, failed: 0, helpful: 0, poor: 0, averageMs: 0 },
    });
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <Suspense fallback={null}>
            <Page searchParams={Promise.resolve({})} />
          </Suspense>
        </QueryClientProvider>,
      );
    });
    const schedule = await screen.findByLabelText('Schedule');
    fireEvent.change(schedule, { target: { value: 'daily' } });
    fireEvent.click(screen.getByLabelText('Draft a reply'));
    expect(schedule).toHaveValue('manual');
    expect(screen.queryByText(/Daily at 8/)).toBeNull();
    fireEvent.click(screen.getByText('Save routine'));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/business-agent', {
        method: 'POST',
        body: expect.objectContaining({ op: 'save', cadence: 'manual' }),
      }),
    );
  });
});
