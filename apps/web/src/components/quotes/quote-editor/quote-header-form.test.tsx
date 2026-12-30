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

function renderForm(data: Partial<QuoteHeaderFormData> = {}, canCreateCustomer = false) {
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <QuoteHeaderForm data={{ ...base, ...data }} onChange={onChange} canCreateCustomer={canCreateCustomer} />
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

  it('picks a customer with the arrow keys and Enter', async () => {
    const onChange = renderForm();
    const box = screen.getByLabelText('Customer');
    fireEvent.change(box, { target: { value: 'harb' } });
    await screen.findByRole('option', { name: /Harbour Interiors/ });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /Harbour Interiors/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c-245' }));
  });

  it('adds a customer who is not in the list without leaving the quote', async () => {
    list.mockResolvedValue({ items: [], meta: { total: 0 } });
    renderForm({}, true);
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'Al Noor' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add "Al Noor" as a new customer' }));
    expect(await screen.findByLabelText(/Company name/)).toHaveValue('Al Noor');
  });

  it('names a linked customer once', () => {
    renderForm({ customerId: 'c-999', customerName: 'Older Customer LLC' });
    expect(screen.queryByLabelText('Customer name, if not in the list')).toBeNull();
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
