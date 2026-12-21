import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi, beforeEach } from 'vitest';
import { apiFetch } from '@/lib/api/client';
import { CustomerMemoryPanel } from './customer-memory-panel';

vi.mock('@/lib/api/client', () => ({ apiFetch: vi.fn() }));
const api = vi.mocked(apiFetch);
const props = { customerId: 'one', canEdit: true, total: 110, currency: 'AED' };
const record = {
  companyName: 'Example',
  confirmed: { revision: 3, preferences: 'Gold foil', requirements: '', budget: { amount: 100, currency: 'AED' } },
  history: null, savedAt: null,
};

beforeEach(() => api.mockReset());

it('shows a warning only in the confirmed currency and hides edits without permission', async () => {
  api.mockResolvedValueOnce(record);
  const view = render(<CustomerMemoryPanel {...props} canEdit={false} />);
  expect(await screen.findByText(/Over budget by/)).toBeTruthy();
  expect(screen.queryByText('Edit memory')).toBeNull();
  view.rerender(<CustomerMemoryPanel {...props} canEdit={false} currency="USD" />);
  expect(screen.queryByText(/Over budget by/)).toBeNull();
  expect(screen.getByText(/Different currency/)).toBeTruthy();
});

it('writes only on save and reloads the confirmed version', async () => {
  api.mockResolvedValueOnce(record).mockResolvedValueOnce({ revision: 4 })
    .mockResolvedValueOnce({ ...record, confirmed: { ...record.confirmed, revision: 4, preferences: 'Matte' } });
  render(<CustomerMemoryPanel {...props} />);
  fireEvent.click(await screen.findByText('Edit memory'));
  fireEvent.change(screen.getByLabelText('Preferences'), { target: { value: 'Matte' } });
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Save memory'));
  expect(await screen.findByText(/Matte/)).toBeTruthy();
  expect(api).toHaveBeenNthCalledWith(2, '/customers/one/memory', {
    method: 'PUT', body: { ...record.confirmed, preferences: 'Matte' },
  });
});

it('preserves edits after a stale save', async () => {
  api.mockResolvedValueOnce(record).mockRejectedValueOnce({ status: 409 });
  render(<CustomerMemoryPanel {...props} />);
  fireEvent.click(await screen.findByText('Edit memory'));
  fireEvent.change(screen.getByLabelText('Preferences'), { target: { value: 'Velvet' } });
  fireEvent.click(screen.getByText('Save memory'));
  expect(await screen.findByText(/Copy your changes/)).toBeTruthy();
  expect(screen.getByDisplayValue('Velvet')).toBeTruthy();
});
