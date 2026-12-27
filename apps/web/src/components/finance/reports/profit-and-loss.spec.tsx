import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ProfitAndLossDto } from '@saas/shared';

const report = vi.hoisted(() => ({ data: undefined as unknown, asked: undefined as unknown }));
vi.mock('@/hooks/use-platform', () => ({
  useFinancialReport: (name: string, params: unknown) => {
    report.asked = params;
    return report;
  },
  downloadReportCsv: vi.fn(),
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));
vi.mock('../finance-nav', () => ({ FinanceNav: () => null }));

import { ReportsView } from './reports-view';

const pl = (over: Partial<ProfitAndLossDto>): ProfitAndLossDto => ({
  from: '2026-01-01T00:00:00Z', to: '2026-12-24T23:59:59Z', baseCurrency: 'AED',
  income: [], expenses: [], totalIncome: 1000, totalExpenses: 0, netProfit: 1000,
  pendingPayroll: [], netProfitAfterPending: 1000, ...over,
});

describe('Profit and loss', () => {
  it('leads with the profit after payroll that is not in the books yet', () => {
    report.data = pl({
      pendingPayroll: [{ month: '2026-12', amount: 1700, basis: 'ESTIMATE' }],
      netProfitAfterPending: -700,
    });
    render(<ReportsView />);
    expect(screen.getByTestId('net-profit')).toHaveTextContent('Net loss after payroll: 700.00 AED');
    expect(screen.getByTestId('pending-payroll')).toHaveTextContent(/December 2026.*1,700\.00/);
    expect(screen.getByTestId('pending-payroll')).toHaveTextContent(/estimate/i);
  });

  it('opens on the year up to the end of this month, so month-end postings are in', () => {
    vi.useFakeTimers({ now: new Date('2026-02-10T08:00:00Z') });
    try {
      report.data = pl({});
      render(<ReportsView />);
      expect(report.asked).toEqual({ from: '2026-01-01', to: '2026-02-28' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows one figure when payroll is all in', () => {
    report.data = pl({});
    render(<ReportsView />);
    expect(screen.getByTestId('net-profit')).toHaveTextContent('Net profit: 1,000.00 AED');
    expect(screen.queryByTestId('pending-payroll')).not.toBeInTheDocument();
  });
});
