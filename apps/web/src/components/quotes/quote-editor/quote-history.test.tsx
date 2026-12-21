import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api/client';
import { QuoteHistory } from './quote-history';

vi.mock('@/lib/api/client', () => ({ apiFetch: vi.fn() }));

it('searches locally by default, links the source and clears stale matches', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce({ expansion: 'off', matches: [{
    quoteId: 'source', quoteNumber: 'Q-7', version: 2, acceptedAt: '2026-01-01',
    description: 'Rigid box', unitPrice: 100, currency: 'AED', quantity: 2, discount: 5, reason: 'related',
  }] });
  render(<QuoteHistory excludeQuoteId="current" canUseAi={false} />);
  fireEvent.click(screen.getByText('Find similar accepted quotes'));
  expect(screen.queryByRole('checkbox')).toBeNull();
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: 'carton' } });
  expect(apiFetch).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('/quotes/source');
  expect(apiFetch).toHaveBeenCalledWith('/quotes/history-search', {
    method: 'POST', body: { query: 'carton', excludeQuoteId: 'current', expand: false },
  });
  expect(screen.getByText(/before 5% discount/)).toBeTruthy();
  fireEvent.change(field, { target: { value: 'bag' } });
  expect(screen.queryByRole('link')).toBeNull();
});
