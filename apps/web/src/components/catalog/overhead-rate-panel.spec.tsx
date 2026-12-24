import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  policy: {} as Record<string, unknown>,
  suggestion: {} as Record<string, unknown>,
  accept: vi.fn(),
}));
vi.mock('@/hooks/use-catalog', () => ({
  useCostingPolicy: () => ({ policy: mocks.policy, isLoading: false }),
}));
vi.mock('@/hooks/use-catalog-admin', () => ({
  useAcceptOverheadSuggestion: () => ({ mutate: mocks.accept, isPending: false }),
  useOverheadSuggestion: () => ({ data: mocks.suggestion, isLoading: false }),
  useUpdateOverheadPolicy: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

import { OverheadRatePanel } from './overhead-rate-panel';

beforeEach(() => {
  mocks.accept.mockReset();
  mocks.policy = {
    defaultOverheadPct: 0.1,
    defaultOverhead: { source: 'STARTER', setAt: '2026-12-01T00:00:00Z', basis: null, suggestionHidden: false },
  };
  mocks.suggestion = {
    status: 'EARLY_ESTIMATE', suggestedPct: 0.54, currentPct: 0.1, currency: 'AED',
    overheadTotal: 54000, directTotal: 100000, monthsCounted: ['2026-12'], windowMonths: 3,
    from: '2026-12-01', to: '2026-12-24', availableFrom: '2027-04-01',
    byMonth: [], overheadAccounts: [], directAccounts: [], notes: [],
    templates: { usingShopRate: [], ownRate: [] },
  };
});

describe('OverheadRatePanel', () => {
  it('offers an early estimate, marked as one, before three full months', () => {
    render(<OverheadRatePanel currency="AED" />);
    expect(screen.getByTestId('suggested-rate')).toHaveTextContent('54% Early estimate');
    fireEvent.click(screen.getByRole('button', { name: /54%/ }));
    expect(mocks.accept).toHaveBeenCalledTimes(1);
  });

  it('says a starter template’s rate is a placeholder', () => {
    render(<OverheadRatePanel currency="AED" />);
    expect(screen.getByText(/placeholder from the first starter template/i)).toBeInTheDocument();
  });
});
