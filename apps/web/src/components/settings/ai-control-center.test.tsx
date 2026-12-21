import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AiControlReport } from '@saas/shared';
import { AiControlCenter, AiReport } from './ai-control-center';
import { apiFetch } from '@/lib/api/client';

vi.mock('@/lib/api/client', () => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/session-context', () => ({ useSession: () => ({
  session: { organization: { id: 'org' }, user: { id: 'user' } }, can: () => true,
}) }));
vi.mock('@/hooks/use-ai', () => ({ useAiBudgetStatus: () => ({ data: {
  currentSpendUsd: 25, budget: { isEnabled: false, monthlyBudgetUsd: 20 },
  isOverBudget: true, percentage: 125, automationAiEmailToCustomers: false,
} }) }));

const now = '2026-12-21T01:00:00Z';
const report: AiControlReport = {
  start: now, end: now, quotes: null, breakdown: [],
  totals: { calls: 0, failed: 0, estimatedUsd: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, p95Ms: null },
};

it('does not show false success or quote data for an empty restricted report', () => {
  render(<AiReport report={report} />);
  expect(screen.getByText(/No AI calls logged/)).toBeTruthy();
  expect(screen.queryByText(/Saved corrections/)).toBeNull();
  expect(screen.queryByText(/100.0%/)).toBeNull();
});

it('distinguishes live approvals and saved corrections and links both to source quotes', () => {
  render(<AiReport report={{ ...report, totals: { ...report.totals, calls: 4, failed: 1, p95Ms: 840, estimatedUsd: 0.004 },
    quotes: {
      drafts: 2, pending: 1, queue: [{ id: 'a', reference: 'Q1', updatedAt: now }],
      corrections: { discount: 0, unitPrice: 1, quantity: 0 },
      recent: [{ id: 'b', reference: 'Q2', field: 'unitPrice', recordedAt: now }],
    },
  }} />);
  expect(screen.getByText('75.0%')).toBeTruthy();
  expect(screen.getByText('840 ms')).toBeTruthy();
  expect(screen.getByText('$0.004')).toBeTruthy();
  expect(screen.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['/quotes/a', '/quotes/b']);
});

it('requests the selected reporting period without presenting a disabled cap as enforced', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(report).mockRejectedValueOnce(new Error('offline'));
  render(<QueryClientProvider client={new QueryClient()}><AiControlCenter /></QueryClientProvider>);
  expect(await screen.findByText(/No AI calls logged/)).toBeTruthy();
  expect(screen.getByText('Guard disabled')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Reporting period'), { target: { value: '7d' } });
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(apiFetch).toHaveBeenLastCalledWith('/ai/control', expect.objectContaining({ query: { period: '7d' } }));
});
