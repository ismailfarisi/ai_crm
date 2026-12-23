import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QuoteHeaderForm, type QuoteHeaderFormData } from './quote-header-form';

const list = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/endpoints', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api/endpoints')>();
  return {
    ...original,
    api: { ...original.api, customers: { ...original.api.customers, list } },
  };
});

const customer = {
  id: 'c-245',
  companyName: 'Harbour Interiors',
  contactName: 'Sam',
  email: 'buyer@harbour.example',
  currency: 'USD',
  paymentTermsDays: 45,
};

const base: QuoteHeaderFormData = {
  title: 'Boxes',
  customerId: null,
  customerName: '',
  customerEmail: null,
  paymentTerms: 'immediate',
  currency: 'AED',
};

function renderForm(data: Partial<QuoteHeaderFormData> = {}) {
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <QuoteHeaderForm data={{ ...base, ...data }} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe('QuoteHeaderForm customer', () => {
  beforeEach(() => {
    list.mockReset();
    list.mockResolvedValue({ items: [customer], meta: { total: 1 } });
  });

  // It loaded the first hundred customers into a select, once.
  it('finds a customer by searching the API', async () => {
    const onChange = renderForm();

    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'harb' } });

    await waitFor(() => expect(list).toHaveBeenCalledWith(expect.objectContaining({ search: 'harb' })));
    fireEvent.click(await screen.findByRole('option', { name: /Harbour Interiors/ }));

    expect(onChange).toHaveBeenCalledWith({
      customerId: 'c-245',
      customerName: 'Harbour Interiors',
      customerEmail: 'buyer@harbour.example',
      currency: 'USD',
      // Not "immediate": only 15, 30 and 60 days were mapped.
      paymentTerms: 'net_45',
    });
  });

  it('shows the customer a quote is linked to without loading a list', () => {
    renderForm({ customerId: 'c-999', customerName: 'Older Customer LLC' });

    expect(screen.getByText('Older Customer LLC')).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("shows terms that aren't one of the usual four", () => {
    renderForm({ paymentTerms: 'net_45' });
    expect(screen.getByLabelText('Payment terms')).toHaveDisplayValue('Net 45 days');
  });
});
