import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api/client';
import { QuoteCorrections, correctionKey } from './quote-corrections';

vi.mock('@/lib/api/client', () => ({ apiFetch: vi.fn() }));

const line = { id: '1', description: 'Carton', type: 'product' as const, unitPrice: 10, quantity: 5 };
const edit = { lineId: '1', field: 'quantity' as const, from: 5, to: 8 };
const props = { id: 'target', currency: 'AED', items: [line], original: [line], edits: [], selected: [], select: vi.fn(), onChange: vi.fn() };
const suggestion = { ...edit, quoteId: 'source', quoteNumber: 'Q-7', support: 2 };

it('links the source and only applies a suggestion on explicit click', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce([suggestion]);
  const change = vi.fn();
  render(<QuoteCorrections {...props} onChange={change} />);
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('/quotes/source');
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Apply to draft'));
  expect(change).toHaveBeenCalledWith([{ ...line, quantity: 8, subtotal: 80 }]);
});

it('leaves corrections unchecked and hides a suggestion after the value changes', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce([suggestion]);
  const select = vi.fn();
  render(<QuoteCorrections {...props} items={[{ ...line, quantity: 8 }]} edits={[edit]} select={select} />);
  const checkbox = await screen.findByRole('checkbox');
  expect((checkbox as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByText('Apply to draft')).toBeNull();
  fireEvent.click(checkbox);
  expect(select).toHaveBeenCalledWith([correctionKey(edit)]);
});
