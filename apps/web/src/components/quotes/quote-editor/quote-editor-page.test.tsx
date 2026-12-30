import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QuoteEditorPage } from './quote-editor-page';
import { api } from '@/lib/api/endpoints';
import { useSession } from '@/lib/session-context';
import { useQuoteSalesOrder } from '@/hooks/use-sales-orders';
import { toast } from 'sonner';
import { PERMISSIONS, type QuoteDto, type Permission } from '@saas/shared';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    back: vi.fn(),
  }),
}));

vi.mock('@/lib/api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/endpoints')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      quotes: {
        get: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
        signal: vi.fn(),
        getNextNumber: vi.fn().mockResolvedValue({ nextNumber: 'QT-2026-0001' }),
        downloadPdf: vi.fn(),
        salesTax: vi.fn().mockResolvedValue({ typed: null, items: {} }),
        currencyFactor: vi.fn(),
      },
      quoteAcceptance: {
        createLink: vi.fn(),
        send: vi.fn(),
        revise: vi.fn(),
        markAccepted: vi.fn(),
      },
      documentTemplates: {
        resolve: vi.fn().mockResolvedValue(null),
      },
    },
  };
});

vi.mock('@/hooks/use-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-catalog')>();
  return {
    ...actual,
    useCostingPolicy: () => ({ policy: null, isLoading: false }),
    useLineResolver: () => ({ resolve: vi.fn(), isResolving: false }),
    useCatalogSearch: () => ({ items: [], templates: [], isLoading: false }),
  };
});

vi.mock('@/hooks/use-credits', () => ({
  useTaxCodes: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/hooks/use-organization', () => ({
  useOrganization: () => ({ data: { name: 'Acme Corp' }, isLoading: false }),
}));

vi.mock('@/hooks/use-sales-orders', () => ({
  useQuoteSalesOrder: vi.fn(() => ({ data: null, isLoading: false, refetch: vi.fn() })),
}));

vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  return {
    ...actual,
    toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
  };
});

vi.mock('@/components/platform/attachments-panel', () => ({
  AttachmentsPanel: () => <div data-testid="attachments-panel">Attachments</div>,
}));

vi.mock('@/components/platform/activity-timeline', () => ({
  ActivityTimeline: () => <div data-testid="activity-timeline">Timeline</div>,
}));

vi.mock('@/lib/session-context', () => ({
  useSession: vi.fn(),
  useCan: vi.fn(),
}));

const useSessionMock = vi.mocked(useSession);

function mockSession(permissions: Permission[]) {
  useSessionMock.mockReturnValue({
    check: (rule: {
      permission?: Permission | Permission[];
      anyOf?: Permission[];
      role?: string[];
    }) => {
      const held = (p: Permission) => permissions.includes(p);
      if (rule.permission) {
        const list = Array.isArray(rule.permission) ? rule.permission : [rule.permission];
        return list.every(held);
      }
      if (rule.anyOf) return rule.anyOf.some(held);
      return false;
    },
  } as never);
}

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const sampleQuote: QuoteDto = {
  id: 'quote-123',
  tenantId: 'tenant-1',
  quoteNumber: 'QT-2026-0050',
  title: 'Cloud Migration Project',
  customerId: 'cust-1',
  customerName: 'Acme Corp',
  customerEmail: 'contact@acme.com',
  status: 'AWAITING_APPROVAL',
  createdBy: 'HUMAN',
  validUntil: '2026-11-01',
  paymentTerms: 'net_30',
  currency: 'USD',
  items: [
    {
      id: 'line-1',
      type: 'product',
      description: 'Consulting Hours',
      quantity: 10,
      uom: 'Hours',
      unitPrice: 150,
      discount: 0,
      taxRate: 0,
      subtotal: 1500,
    },
  ],
  subtotalAmount: 1500,
  discountAmount: 0,
  taxAmount: 0,
  totalAmount: 1500,
  termsAndConditions: 'Standard terms',
  notes: 'Client requested fast turnaround',
  billingSchedule: null,
  acceptedAt: null,
  acceptedByName: null,
  supersededAt: null,
  version: 1,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
};

describe('QuoteEditorPage - Awaiting Approval & Edit Save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE]);
  });

  it('renders "Save Draft" and "Submit for Approval" when status is DRAFT', () => {
    const draftQuote: QuoteDto = {
      ...sampleQuote,
      status: 'DRAFT',
    };

    renderWithClient(<QuoteEditorPage initialQuote={draftQuote} />);

    expect(screen.getByRole('button', { name: /save draft/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /submit for approval/i })).toBeDefined();
  });

  it('renders "Save Changes" button when status is AWAITING_APPROVAL and allows saving edits', async () => {
    const mockUpdate = vi.mocked(api.quotes.update);
    mockUpdate.mockResolvedValueOnce({
      ...sampleQuote,
      title: 'Cloud Migration Project - Updated',
    });

    renderWithClient(<QuoteEditorPage initialQuote={sampleQuote} />);

    // Save button must exist!
    const saveBtn = screen.getByRole('button', { name: /save changes/i });
    expect(saveBtn).toBeDefined();

    // Click Save Changes
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockUpdate).toHaveBeenCalledWith(
        'quote-123',
        expect.objectContaining({
          title: 'Cloud Migration Project',
          subtotalAmount: 1500,
          totalAmount: 1500,
        }),
      );
    });
  });

  it('offers "Revert to Draft" under More actions when status is AWAITING_APPROVAL', async () => {
    const mockUpdate = vi.mocked(api.quotes.update);
    mockUpdate.mockResolvedValueOnce({
      ...sampleQuote,
      status: 'DRAFT',
    });

    renderWithClient(<QuoteEditorPage initialQuote={sampleQuote} />);

    fireEvent.click(screen.getByRole('button', { name: /more actions/i }));
    const revertBtn = screen.getByRole('menuitem', { name: /revert to draft/i });
    expect(revertBtn).toBeDefined();

    fireEvent.click(revertBtn);

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith(
        'quote-123',
        expect.objectContaining({
          status: 'DRAFT',
        }),
      );
    });
  });

  it('only shows Approve and Reject buttons to users with QUOTE_APPROVE permission', () => {
    // Non-approver: only has QUOTE_READ and QUOTE_UPDATE
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE]);

    const { rerender } = renderWithClient(<QuoteEditorPage initialQuote={sampleQuote} />);

    expect(screen.queryByRole('button', { name: /approve quote/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /reject/i })).toBeNull();

    // Approver: has QUOTE_APPROVE
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_APPROVE]);

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <QuoteEditorPage initialQuote={sampleQuote} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole('button', { name: /approve quote/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /reject/i })).toBeDefined();
  });
});

describe('QuoteEditorPage - approve, then send', () => {
  const draft: QuoteDto = { ...sampleQuote, status: 'DRAFT' };
  const approved: QuoteDto = { ...sampleQuote, status: 'APPROVED' };

  beforeEach(() => {
    vi.clearAllMocks();
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE]);
  });

  /** Every quote is signed off before a customer sees it. */
  it('offers no way to send a quote that is not approved', () => {
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    expect(screen.queryByRole('button', { name: /send to customer/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /copy link/i })).toBeNull();
    expect(screen.getByRole('button', { name: /submit for approval/i })).toBeDefined();
  });

  it('asks before sending an approved quote, showing who gets it and for how much', async () => {
    vi.mocked(api.quoteAcceptance.send).mockResolvedValueOnce({
      sentTo: 'contact@acme.com',
      url: 'https://app.example.test/q/token',
      expiresAt: '2026-11-01T00:00:00Z',
    });
    renderWithClient(<QuoteEditorPage initialQuote={approved} />);
    expect(screen.getByText(/their acceptance raises the sales order/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /send to customer/i }));
    expect(api.quoteAcceptance.send).not.toHaveBeenCalled();
    expect(screen.getByText('Send QT-2026-0050 to Acme Corp?')).toBeDefined();
    expect(screen.getAllByText('contact@acme.com').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /^send quote$/i }));
    await waitFor(() => expect(api.quoteAcceptance.send).toHaveBeenCalledWith('quote-123'));
  });

  it('records an acceptance given another way', async () => {
    vi.mocked(api.quoteAcceptance.markAccepted).mockResolvedValueOnce({
      ...approved,
      acceptedAt: '2026-10-30T09:00:00Z',
      acceptedByName: 'Fatima, PO 4471',
      orderRetryAt: '2026-10-30T09:01:00Z',
    });
    renderWithClient(<QuoteEditorPage initialQuote={approved} />);

    fireEvent.click(screen.getByRole('button', { name: /mark as accepted/i }));
    fireEvent.change(screen.getByLabelText(/who accepted it/i), { target: { value: 'Fatima, PO 4471' } });
    fireEvent.click(screen.getByRole('button', { name: /record acceptance/i }));

    await waitFor(() =>
      expect(api.quoteAcceptance.markAccepted).toHaveBeenCalledWith('quote-123', { name: 'Fatima, PO 4471' }),
    );
    await waitFor(() => expect(screen.getByText(/Accepted by/)).toBeDefined());
    expect(screen.getByText(/retry automatically/)).toBeDefined();
  });
});

describe('QuoteEditorPage - orders, costs and undo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useQuoteSalesOrder).mockReturnValue({ data: null, isLoading: false, refetch: vi.fn() } as never);
  });

  /** Approved before orders waited for acceptance: the order is there, so nothing is left to send. */
  it('shows the order, not Send, on an approved quote that already has one', () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_CREATE]);
    vi.mocked(useQuoteSalesOrder).mockReturnValue({
      data: { order: { id: 'so-1', orderNumber: 'SO-2026-0001' } },
      isLoading: false,
      refetch: vi.fn(),
    } as never);
    renderWithClient(<QuoteEditorPage initialQuote={{ ...sampleQuote, status: 'APPROVED' }} />);

    expect(screen.getAllByText('Order raised').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /SO-2026-0001/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: 'Carry on in the sales order' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /send to customer/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /mark as accepted/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /revise/i })).toBeNull();
  });

  /** 500 boxes used to carry the cost of one. */
  it('re-costs a catalog line when its quantity changes, and says when it loses money', () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_VIEW_COST]);
    const draft: QuoteDto = {
      ...sampleQuote,
      status: 'DRAFT',
      items: [
        {
          id: 'line-1',
          type: 'product',
          description: 'Rigid box',
          catalogItemId: '11111111-1111-4111-8111-111111111111',
          quantity: 1,
          uom: 'boxes',
          unitPrice: 4.6,
          discount: 0,
          taxRate: 0,
          subtotal: 4.6,
          cost: { unitCost: 3.18, totalCost: 3.18, source: 'STANDARD' },
        },
      ],
    };
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);

    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '500' } });
    expect(screen.getByText('Cost $1,590.00')).toBeDefined();
    expect(screen.getByText('30.9% margin')).toBeDefined();

    fireEvent.change(screen.getByLabelText('Discount percent, line 1'), { target: { value: '35' } });
    expect(screen.getByText('−6.4% loss')).toBeDefined();
    expect(screen.getAllByText('· Loss').length).toBeGreaterThan(0);
  });

  it('names a line that loses money inside a healthy quote', () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_VIEW_COST]);
    const item = { type: 'product' as const, uom: 'pcs', discount: 0, taxRate: 0 };
    const draft: QuoteDto = {
      ...sampleQuote,
      status: 'DRAFT',
      items: [
        { ...item, id: 'box', description: 'Gift box', quantity: 300, unitPrice: 185, subtotal: 55500, cost: { unitCost: 99.3, totalCost: 29790, source: 'QUICK' } },
        { ...item, id: 'jars', description: 'Glass jars', quantity: 3000, unitPrice: 3, subtotal: 9000, cost: { unitCost: 5.04, totalCost: 15120, source: 'QUICK' } },
      ],
    };
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    expect(screen.getByRole('alert').textContent).toContain('"Glass jars" is priced below what it costs');
  });

  it('takes a removed line back on Undo', () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE]);
    renderWithClient(<QuoteEditorPage initialQuote={{ ...sampleQuote, status: 'DRAFT' }} />);

    fireEvent.click(screen.getByRole('button', { name: /remove line 1/i }));
    expect(screen.queryByDisplayValue('Consulting Hours')).toBeNull();

    const [message, options] = vi.mocked(toast).mock.calls.at(-1)!;
    expect(message).toBe('Removed "Consulting Hours"');
    act(() => (options as unknown as { action: { onClick: () => void } }).action.onClick());
    expect(screen.getByDisplayValue('Consulting Hours')).toBeDefined();
  });

  const draft = (over: Partial<QuoteDto> = {}): QuoteDto => ({ ...sampleQuote, status: 'DRAFT', ...over });
  const vat = { taxCodeId: 'sr', taxCode: 'SR', taxRate: 5, taxReverseCharge: false };

  it('shows the VAT a save will add before it is saved, and who decides it', async () => {
    vi.mocked(api.quotes.salesTax).mockResolvedValue({ typed: vat, items: {} });
    renderWithClient(<QuoteEditorPage initialQuote={draft()} />);
    expect((await screen.findAllByText('$1,575.00')).length).toBeGreaterThan(0);
    expect(screen.getByText('Set by your tax rules')).toBeDefined();
    expect(screen.queryByLabelText(/Tax rate, line 1/)).toBeNull();
    // Working it out is not an edit.
    expect(screen.queryByText(/unsaved changes/i)).toBeNull();
  });

  it('converts the prices when the currency changes, instead of relabelling them', async () => {
    vi.mocked(api.quotes.currencyFactor).mockResolvedValue({ factor: 4 });
    renderWithClient(<QuoteEditorPage initialQuote={draft()} />);
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'AED' } });
    await waitFor(() =>
      expect((screen.getByLabelText('Unit price, line 1') as HTMLInputElement).value).toBe('600'),
    );
    expect(api.quotes.currencyFactor).toHaveBeenCalledWith('USD', 'AED');
    expect((screen.getByLabelText('Currency') as HTMLSelectElement).value).toBe('AED');
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Prices converted from USD to AED/));
  });

  it('keeps the prices and says so when there is no rate', async () => {
    vi.mocked(api.quotes.currencyFactor).mockRejectedValue(new Error('There is no USD → AED exchange rate'));
    renderWithClient(<QuoteEditorPage initialQuote={draft()} />);
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'AED' } });
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/not converted/)));
    expect((screen.getByLabelText('Unit price, line 1') as HTMLInputElement).value).toBe('150');
    expect((screen.getByLabelText('Currency') as HTMLSelectElement).value).toBe('AED');
  });

  it('moves a new quote to its own address once it is saved', async () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_CREATE]);
    window.history.replaceState(null, '', '/quotes/new');
    vi.mocked(api.quotes.create).mockResolvedValue(draft({ id: 'quote-new' }));
    renderWithClient(<QuoteEditorPage />);
    fireEvent.change(screen.getByLabelText('Quote title'), { target: { value: 'Gift boxes' } });
    fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
    await waitFor(() => expect(window.location.pathname).toBe('/quotes/quote-new'));
  });

  it('really submits a new quote: creating alone leaves a draft', async () => {
    mockSession([PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_CREATE]);
    vi.mocked(api.quotes.create).mockResolvedValue(draft({ id: 'quote-new' }));
    renderWithClient(<QuoteEditorPage />);
    fireEvent.change(screen.getByLabelText('Quote title'), { target: { value: 'Gift boxes' } });
    fireEvent.change(screen.getByLabelText('Unit price, line 1'), { target: { value: '150' } });
    // With nobody to send it to, it used to be approved and then get stuck.
    vi.mocked(api.quotes.create).mockClear();
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }));
    expect(toast.error).toHaveBeenCalledWith('Choose a customer, or type a name, before submitting the quote.');
    expect(api.quotes.create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Customer name, if not in the list'), { target: { value: 'Al Noor' } });
    fireEvent.click(screen.getByRole('button', { name: /submit for approval/i }));
    await waitFor(() =>
      expect(api.quotes.update).toHaveBeenCalledWith('quote-new', { status: 'AWAITING_APPROVAL' }),
    );
  });
});

describe('QuoteEditorPage - an approver writing their own quote', () => {
  const draft: QuoteDto = { ...sampleQuote, status: 'DRAFT' };
  const all = [PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_CREATE, PERMISSIONS.QUOTE_UPDATE, PERMISSIONS.QUOTE_APPROVE];
  const update = vi.mocked(api.quotes.update);
  const signal = vi.mocked(api.quotes.signal);
  const send = vi.mocked(api.quoteAcceptance.send);
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Approve quote' }));

  beforeEach(() => {
    vi.clearAllMocks();
    mockSession(all);
    update.mockResolvedValue({ ...draft, status: 'AWAITING_APPROVAL' });
    signal.mockResolvedValue({ ...draft, status: 'APPROVED' });
    send.mockResolvedValue({ url: 'https://x.test/a', expiresAt: '2027-01-30T00:00:00Z', sentTo: 'contact@acme.com' } as never);
  });

  it('approves and sends in one step, submitting on the way', async () => {
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    open();
    // Nothing happens before the dialog says who gets the email.
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText(/emails the quote to contact@acme.com/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('quote-123'));
    expect(update).toHaveBeenCalledWith('quote-123', expect.objectContaining({ status: 'AWAITING_APPROVAL' }));
    expect(signal).toHaveBeenCalledWith('quote-123', { action: 'APPROVE' });
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(signal.mock.invocationCallOrder[0]);
    // Sent, not still "Approved", with no big button asking for the first send.
    expect(await screen.findByRole('button', { name: 'Send again' })).toBeDefined();
    expect(screen.getAllByText('Sent').some((el) => el.closest('[aria-current="step"]'))).toBe(true);
  });

  it('approves without emailing anyone when asked to', async () => {
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Approve only' }));
    await waitFor(() => expect(signal).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Send to customer' })).toBeDefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('stops when saving changes the figures, so nobody approves a price they did not see', async () => {
    update.mockResolvedValue({
      ...draft,
      status: 'AWAITING_APPROVAL',
      items: [{ ...draft.items![0], unitPrice: 160, subtotal: 1600 }],
    });
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
    expect(await screen.findByText(/figures changed when the quote was saved/)).toBeDefined();
    expect(signal).not.toHaveBeenCalled();
    // Read again, then approved as stored.
    fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
    await waitFor(() => expect(signal).toHaveBeenCalled());
  });

  it('leaves a refused approval waiting, with the reason in the dialog, and sends nothing', async () => {
    signal.mockRejectedValueOnce(new Error('Margin 4.0% is below the 20.0% floor'));
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
    expect(await screen.findByText('Margin 4.0% is below the 20.0% floor')).toBeDefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('says so when it is approved but the email failed, and leaves Send ready', async () => {
    send.mockRejectedValueOnce(new Error('Mail is not set up.'));
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Approve and send' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/approved but was not sent. Mail is not set up/)));
    expect(await screen.findByRole('button', { name: 'Send to customer' })).toBeDefined();
  });

  it('says when the link that went out has expired', () => {
    renderWithClient(
      <QuoteEditorPage initialQuote={{ ...draft, status: 'APPROVED', acceptanceExpiresAt: '2026-01-05T00:00:00Z' }} />,
    );
    expect(screen.getByText('Sent, but the link has expired')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeDefined();
  });

  it('can still be submitted to somebody else, from the menu', async () => {
    renderWithClient(<QuoteEditorPage initialQuote={draft} />);
    fireEvent.click(screen.getByRole('button', { name: /more actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Submit for approval' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('quote-123', expect.objectContaining({ status: 'AWAITING_APPROVAL' })));
    expect(signal).not.toHaveBeenCalled();
  });

  it('offers no short cut on a quote that loses money to someone who may not sign that off', () => {
    const losing: QuoteDto = {
      ...draft,
      items: [{ ...draft.items![0], cost: { unitCost: 200, totalCost: 2000 } } as never],
    };
    mockSession([...all, PERMISSIONS.QUOTE_VIEW_COST]);
    renderWithClient(<QuoteEditorPage initialQuote={losing} />);
    expect(screen.queryByRole('button', { name: 'Approve quote' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit for approval' })).toBeDefined();
  });
});
