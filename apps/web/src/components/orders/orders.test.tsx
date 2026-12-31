import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { PERMISSIONS, type SalesOrderDto } from '@saas/shared';
import { OrderDetail } from './order-detail';
import { OrderStatusPill } from './orders-view';

const setStatus = vi.fn();
const planWork = vi.fn();
let order: SalesOrderDto;
let workOrders: { id: string; woNumber: string; description: string; status: string; operations: never[] }[] = [];
let costs: { actual: { total: number } } | undefined;
/** Permissions this person does not hold. */
let denied: string[] = [];
// An open order with no billing schedule: the next step is to start the job.
const NEXT_TITLE = 'Start the job';
const NEXT_ACTION = 'Start production';

vi.mock('@/hooks/use-sales-orders', () => ({
  useSalesOrder: () => ({ data: order, isPending: false, isError: false, error: null }),
  useSalesOrderCosts: () => ({ data: costs, isPending: false, isError: !costs }),
  useInvoiceStage: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
  useSalesOrderAction: () => ({ mutateAsync: setStatus, mutate: vi.fn(), isPending: false, variables: undefined }),
}));

vi.mock('@/hooks/use-work-orders', () => ({
  usePlanWorkOrders: () => ({ mutateAsync: planWork, isPending: false }),
  useWorkOrders: () => ({ data: workOrders }),
}));

vi.mock('@/hooks/use-credits', () => ({
  useDeliveryNotes: () => ({ data: [] }),
  useDeliveryNoteAction: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/lib/session-context', () => ({
  useCan: ({ permission }: { permission: string }) => !denied.includes(permission),
  useSession: () => ({ check: () => true }),
}));

vi.mock('./job-cost-card', () => ({ JobCostCard: () => null }));
vi.mock('./order-purchasing', () => ({ OrderPurchasing: () => null }));

// Deliveries have their own data and are not what is under test here.
vi.mock('./order-deliveries', () => ({ OrderDeliveries: () => null }));

beforeEach(() => {
  workOrders = [];
  costs = undefined;
  denied = [];
  setStatus.mockReset().mockResolvedValue({});
  planWork.mockReset().mockResolvedValue({ created: [], skipped: [] });
  order = {
    id: 'so-1',
    orderNumber: 'SO-2026-0007',
    quoteId: 'q-1',
    quoteNumber: 'QT-2026-0042',
    customerId: null,
    customerName: 'Al Noor Sweets',
    status: 'OPEN',
    currency: 'AED',
    subtotalAmount: 1000,
    discountAmount: 0,
    taxAmount: 50,
    totalAmount: 1050,
    invoicedAmount: 0,
    paidAmount: 0,
    acceptedAt: null,
    acceptedByName: null,
    lines: [
      { id: 'l-1', description: 'Rigid box', uom: 'pcs', qtyOrdered: 100, qtyFulfilled: 60, unitPrice: 6, lineTotal: 600 },
      { id: 'l-2', description: 'Sleeve', uom: 'pcs', qtyOrdered: 100, qtyFulfilled: 100, unitPrice: 4, lineTotal: 400 },
    ],
    billingSchedule: [],
    createdAt: '2026-10-01T00:00:00Z',
  } as SalesOrderDto;
});

describe('OrderDetail', () => {
  it('shows subtotal, VAT and total under the lines', () => {
    render(<OrderDetail id="so-1" />);
    const foot = screen.getByRole('rowheader', { name: 'VAT' }).closest('tfoot')!;
    expect(within(foot).getByText('AED 1,000.00')).toBeDefined();
    expect(within(foot).getByText('AED 50.00')).toBeDefined();
    expect(within(foot).getByText('AED 1,050.00')).toBeDefined();
  });

  it('has one amber button, in the next-step card, and the header actions stay quieter', () => {
    render(<OrderDetail id="so-1" />);
    const amber = screen.getAllByRole('button').filter((b) => b.className.includes('bg-brand'));
    expect(amber.map((b) => b.textContent)).toEqual([NEXT_ACTION]);
    const card = screen.getByRole('region', { name: NEXT_TITLE });
    expect(within(card).getByRole('button', { name: NEXT_ACTION })).toBeDefined();
  });

  it('asks before marking fulfilled, and says what has not shipped', async () => {
    render(<OrderDetail id="so-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark fulfilled' }));
    expect(setStatus).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/1 of 2 lines have not shipped in full/)).toBeDefined();
    expect(within(dialog).getByText('60 of 100 pcs')).toBeDefined();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark fulfilled' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith({ id: 'so-1', status: 'FULFILLED' }));
  });

  it('shows what is still to invoice, not only what is owed now (F7)', () => {
    order = { ...order, invoicedAmount: 525, paidAmount: 525, outstandingAmount: 0, unbilledAmount: 525 };
    render(<OrderDetail id="so-1" />);
    const tile = screen.getByText('Not invoiced yet').closest('div')!;
    expect(within(tile).getByText('AED 525.00')).toBeDefined();
  });

  it('offers closing a short-shipped order the server says can close, saying it accepts the short delivery (F15)', async () => {
    order = { ...order, status: 'IN_PRODUCTION', canClose: true, invoicedAmount: 900, paidAmount: 900 };
    render(<OrderDetail id="so-1" />);
    const card = screen.getByRole('region', { name: 'Close the order' });
    fireEvent.click(within(card).getByRole('button', { name: 'Close order' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Closing the order accepts the short delivery/)).toBeDefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close order' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith({ id: 'so-1', status: 'CLOSED' }));
  });

  it('shows one Start production button, and says it makes the work orders', async () => {
    render(<OrderDetail id="so-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start production' }));
    expect(screen.queryByRole('button', { name: 'Plan production' })).toBeNull();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/creates a work order for each line/)).toBeDefined();
  });

  it('still lets someone who may plan but not start plan an open order', () => {
    denied = [PERMISSIONS.SALES_ORDER_UPDATE];
    render(<OrderDetail id="so-1" />);
    expect(screen.getByRole('button', { name: 'Plan production' })).toBeDefined();
  });

  it('warns before closing an order whose work is still open and has no cost', async () => {
    order = { ...order, status: 'IN_PRODUCTION', canClose: true, invoicedAmount: 900, paidAmount: 900 };
    workOrders = [
      { id: 'w1', woNumber: 'WO-2026-0001', description: 'Rigid box', status: 'RELEASED', operations: [] },
      { id: 'w2', woNumber: 'WO-2026-0002', description: 'Sleeve', status: 'COMPLETE', operations: [] },
    ];
    costs = { actual: { total: 0 } };
    render(<OrderDetail id="so-1" />);
    const card = screen.getByRole('region', { name: 'Close the order' });
    expect(within(card).getByText(/WO-2026-0001 is not finished in Production/)).toBeDefined();
    fireEvent.click(within(card).getByRole('button', { name: 'Close order' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/WO-2026-0001 is not finished in Production/)).toBeDefined();
    expect(within(dialog).queryByText(/WO-2026-0002/)).toBeNull();
    expect(within(dialog).getByText(/No cost is recorded on this order/)).toBeDefined();
  });

  it('asks before planning work orders on an order in production', async () => {
    order = { ...order, status: 'IN_PRODUCTION' };
    render(<OrderDetail id="so-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan production' }));
    expect(planWork).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Plan production' }));
    await waitFor(() => expect(planWork).toHaveBeenCalledWith({ salesOrderId: 'so-1' }));
  });
});

describe('OrderDetail: cancelling', () => {
  // The API refuses to cancel a fulfilled or closed order; the button
  // used to show for a fulfilled one anyway.
  it.each(['OPEN', 'IN_PRODUCTION'] as const)('offers Cancel order on an %s order', (status) => {
    order = { ...order, status };
    render(<OrderDetail id="so-1" />);
    expect(screen.queryByRole('button', { name: 'Cancel order' })).not.toBeNull();
  });

  it.each(['FULFILLED', 'CLOSED', 'CANCELLED'] as const)('offers no Cancel order on a %s order', (status) => {
    order = { ...order, status };
    render(<OrderDetail id="so-1" />);
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  });
});

describe('OrderStatusPill', () => {
  it('uses the shared badge with a real token', () => {
    render(<OrderStatusPill status="OPEN" />);
    const pill = screen.getByText('Open');
    expect(pill.className).toContain('text-info');
    expect(pill.className).not.toContain('accent');
  });
});
