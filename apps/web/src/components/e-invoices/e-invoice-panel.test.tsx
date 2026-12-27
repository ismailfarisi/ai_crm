import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { EInvoiceDto, EInvoiceStateDto } from '@saas/shared';
import { useEInvoiceAction, useEInvoiceState } from '@/hooks/use-e-invoices';
import { useCan } from '@/lib/session-context';
import { EInvoicePanel } from './e-invoice-panel';

vi.mock('@/hooks/use-e-invoices', () => ({ useEInvoiceAction: vi.fn(), useEInvoiceState: vi.fn() }));
vi.mock('@/lib/session-context', () => ({ useCan: vi.fn() }));

const mutate = vi.fn();
const eInvoice = (over: Partial<EInvoiceDto>): EInvoiceDto => ({
  id: 'e1', documentType: 'INVOICE', documentId: 'i1', documentNumber: 'INV-1', status: 'READY',
  creditReason: null, reference: null, message: null, sentAt: null, updatedAt: '2027-07-01T00:00:00Z', ...over,
});
const show = (state: Partial<EInvoiceStateDto>, documentType: 'INVOICE' | 'CREDIT_NOTE' = 'INVOICE') => {
  vi.mocked(useEInvoiceState).mockReturnValue({
    data: { applies: true, eInvoice: null, problems: [], warnings: [], ...state },
  } as never);
  return render(<EInvoicePanel documentType={documentType} documentId="i1" customerId="c1" />);
};
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

describe('EInvoicePanel', () => {
  beforeEach(() => {
    mutate.mockReset();
    vi.mocked(useEInvoiceAction).mockReturnValue({ mutate, isPending: false } as never);
    vi.mocked(useCan).mockReturnValue(true);
  });

  it('shows nothing outside the UAE', () => {
    expect(show({ applies: false }).container).toBeEmptyDOMElement();
  });

  it('lists what is missing with where to fix it, and offers no file', () => {
    show({ problems: [{ where: 'CUSTOMER', message: "Set the customer's emirate" }] });
    expect(screen.getByText("Set the customer's emirate")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the customer' })).toHaveAttribute('href', '/customers/c1');
    expect(button('Make e-invoice')).toBeNull();
  });

  it('asks for a reason before making a credit note', () => {
    show({}, 'CREDIT_NOTE');
    expect(button('Make e-invoice')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason for the credit note'), { target: { value: 'DL8.61.1.D' } });
    fireEvent.click(button('Make e-invoice')!);
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'prepare', creditReason: 'DL8.61.1.D' }));
  });

  it('will not save a rejection without why', () => {
    show({ eInvoice: eInvoice({ status: 'SENT' }) });
    fireEvent.click(button('Rejected')!);
    expect(button('Save rejection')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Why was it rejected/), { target: { value: 'Bad licence' } });
    fireEvent.click(button('Save rejection')!);
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'REJECTED', message: 'Bad licence' }),
      expect.anything(),
    );
  });

  it('only downloads for someone who cannot manage invoices, or once accepted', () => {
    vi.mocked(useCan).mockReturnValue(false);
    show({ eInvoice: eInvoice({}) });
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Download XML']);
  });
});
