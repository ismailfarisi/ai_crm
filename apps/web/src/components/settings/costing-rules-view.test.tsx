import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CostingRulesView } from './costing-rules-view';

const mutate = vi.fn();

vi.mock('@/hooks/use-catalog', () => ({
  useCostingPolicy: () => ({
    policy: {
      minMarginPct: 0.2,
      maxDiscountPct: 10,
      requireKnownCost: false,
      enforce: false,
      overBudgetAlertPct: 0.1,
      defaultOverheadPct: 0,
      defaultBillingPreset: 'full',
    },
    isLoading: false,
  }),
  useUpdateCostingPolicy: () => ({ mutate, isPending: false }),
}));

vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

describe('CostingRulesView billing default (F22)', () => {
  it('shows the schedule new quotes start with and saves a new one', () => {
    render(<CostingRulesView />);
    const select = screen.getByLabelText('New quotes are billed') as HTMLSelectElement;
    expect(select.value).toBe('full');

    fireEvent.change(select, { target: { value: 'deposit-50-delivery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ defaultBillingPreset: 'deposit-50-delivery' }));
  });
});

describe('CostingRulesView goods bought and resold', () => {
  it('saves a margin and overhead of their own, only when touched', () => {
    mutate.mockClear();
    render(<CostingRulesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(mutate.mock.calls[0][0]).not.toHaveProperty('tradeMarginPct');

    fireEvent.change(screen.getByLabelText('Margin (%)'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(mutate.mock.calls[1][0]).toMatchObject({ tradeMarginPct: 0.25 });
    expect(mutate.mock.calls[1][0]).not.toHaveProperty('tradeOverheadPct');
  });
});
