import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describeTemplateLine, type QuoteLineItem } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { EditTemplateLine } from './edit-template-line';

vi.mock('@/lib/session-context', () => ({ useCan: () => true }));
vi.mock('@/hooks/use-customers', () => ({ useCustomerTooling: () => ({ data: [], isPending: false }) }));
vi.mock('@/hooks/use-shop-operations', () => ({ useShopOperations: () => ({ list: [], canSave: false, save: {} }) }));
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
const { resolve, priceBreaks } = vi.hoisted(() => ({ resolve: vi.fn(), priceBreaks: vi.fn() }));
vi.mock('@/hooks/use-catalog', () => ({ useLineResolver: () => ({ resolve, isResolving: false }), usePriceBreaks: priceBreaks }));
vi.mock('@/lib/api/endpoints', () => ({
  api: { catalog: { getTemplate: vi.fn() } },
  queryKeys: { catalogTemplate: (id: string) => ['catalog', 'templates', id] },
}));

const template = {
  id: 't1', templateKey: 'rigid-box', version: 1, name: 'Rigid box', blankPreview: null, tooling: [], materials: [], operations: [], derived: [],
  parameters: ['length_mm', 'width_mm', 'height_mm'].map((key) => ({ key, label: key, type: 'NUMBER', unit: 'mm', defaultValue: 100 })),
};
const parameters = { length_mm: 200, width_mm: 150, height_mm: 60 };
const line = {
  id: 'l1', type: 'product', templateId: 't1', dielineId: 'd1', parameters, quantity: 300, unitPrice: 5, discount: 10, taxRate: 5,
  description: describeTemplateLine(template as never, parameters), toolingAlreadyOwned: ['die-1'],
} as QuoteLineItem;
const answer = { quantity: 300, unitPrice: 6.5, subtotal: 1755, description: 'Rigid box, 260', parameters: { ...parameters, length_mm: 260 }, toolingAlreadyOwned: ['die-1'], cost: { unitCost: 4, totalCost: 1200, source: 'COMPUTED' } };

const show = (over: Partial<QuoteLineItem> = {}) => {
  const onSave = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditTemplateLine line={{ ...line, ...over }} currency="AED" baseCurrency="AED" onClose={vi.fn()} onSave={onSave} />
    </QueryClientProvider>,
  );
  return onSave;
};

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  vi.mocked(api.catalog.getTemplate).mockResolvedValue(template as never);
  priceBreaks.mockReturnValue({ data: { breaks: [{ quantity: 300, unitPrice: 6.5, totalPrice: 1950, marginPct: 0.3 }], warnings: [], leadTimeDays: 3 }, isLoading: false, error: null });
  resolve.mockResolvedValue({ lines: [answer], warnings: [] });
});

describe('changing the size of a line on the quote', () => {
  it('opens as the line is, prices it with its die line and keeps the rest of the line', async () => {
    const onSave = show();
    expect(await screen.findByDisplayValue('200')).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('200'), { target: { value: '260' } });
    expect(priceBreaks).toHaveBeenLastCalledWith('t1', expect.objectContaining({ dielineId: 'd1', parameters: { ...parameters, length_mm: 260 } }), true);
    fireEvent.click(screen.getByRole('button', { name: 'Update the line' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(resolve.mock.calls[0][0].lines[0]).toMatchObject({ dielineId: 'd1', quantity: 300, discount: 10, toolingAlreadyOwned: ['die-1'] });
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 'l1', taxRate: 5, dielineId: 'd1', unitPrice: 6.5, description: 'Rigid box, 260', cost: answer.cost });
  });

  it('leaves a description somebody wrote alone', async () => {
    const onSave = show({ description: 'Their gift box' });
    fireEvent.click(await screen.findByRole('button', { name: 'Update the line' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].description).toBe('Their gift box');
  });

  it('opens with the operations on it, and saves them, or none once they are taken off', async () => {
    const operations = { budget: { amount: 8, per: 'piece' as const }, added: [{ name: 'UV printing', amount: 1.5, per: 'piece' as const }] };
    resolve.mockImplementation(async (body) => ({ lines: [{ ...answer, operations: body.lines[0].operations }], warnings: [] }));
    const onSave = show({ operations });
    fireEvent.click(await screen.findByRole('button', { name: 'Update the line' }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(resolve.mock.calls[0][0].lines[0].operations).toEqual(operations);
    expect(onSave.mock.calls[0][0].operations).toEqual(operations);

    fireEvent.click(screen.getByLabelText('Use my own operations budget'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove operation 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update the line' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(resolve.mock.calls[1][0].lines[0]).not.toHaveProperty('operations');
    expect(onSave.mock.calls[1][0].operations).toBeNull();
  });
});
