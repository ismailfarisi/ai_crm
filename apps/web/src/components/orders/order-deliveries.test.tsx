import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { DeliveryNoteDto, SalesOrderDto } from '@saas/shared';
import { OrderDeliveries } from './order-deliveries';

const mutate = vi.fn();
let notes: DeliveryNoteDto[] = [];
vi.mock('@/hooks/use-credits', () => ({
  useDeliveryNotes: () => ({ data: notes }),
  useDeliveryNoteAction: () => ({ mutate, isPending: false }),
  downloadPackingSlip: vi.fn(),
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

const order = (qtyMade: number | null) =>
  ({
    id: 'so-1',
    orderNumber: 'SO-1',
    status: 'IN_PRODUCTION',
    billingSchedule: [],
    lines: [{ id: 'l1', description: 'Rigid box', uom: 'pcs', qtyOrdered: 500, qtyFulfilled: 0, unitPrice: 1, lineTotal: 500, qtyMade }],
  }) as unknown as SalesOrderDto;

const draft = (qty: number) =>
  ({
    id: 'dn1',
    deliveryNoteNumber: 'DN-1',
    status: 'DRAFT',
    invoiceId: null,
    lines: [{ id: 'x', salesOrderLineId: 'l1', description: 'Rigid box', qty, stockMaterialId: null }],
  }) as unknown as DeliveryNoteDto;

beforeEach(() => {
  mutate.mockReset();
  notes = [];
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

const openForm = () => fireEvent.click(screen.getByRole('button', { name: /prepare delivery/i }));
const quantity = () => screen.getByLabelText('Quantity of Rigid box') as HTMLInputElement;

describe('OrderDeliveries: a job that came up short', () => {
  it('offers what was made, not what was ordered', () => {
    render(<OrderDeliveries order={order(490)} />);
    openForm();
    expect(quantity().value).toBe('490');
    expect(screen.getByText('490 made')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Save delivery' }));
    expect(mutate.mock.calls[0][0]).toMatchObject({
      kind: 'create',
      lines: [{ salesOrderLineId: 'l1', qty: 490 }],
      allowMoreThanMade: false,
    });
  });

  it('asks where the rest came from before shipping more', () => {
    render(<OrderDeliveries order={order(490)} />);
    openForm();
    fireEvent.change(quantity(), { target: { value: '500' } });
    const save = screen.getByRole('button', { name: 'Save delivery' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/more than was made/i));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(mutate.mock.calls[0][0]).toMatchObject({ allowMoreThanMade: true });
  });

  it('offers what is left on the order when the job has not finished', () => {
    render(<OrderDeliveries order={order(null)} />);
    openForm();
    expect(quantity().value).toBe('500');
    expect(screen.queryByText(/ made$/)).toBeNull();
  });
});

describe('OrderDeliveries: dispatch', () => {
  it('says what is leaving and waits for a yes', () => {
    notes = [draft(490)];
    render(<OrderDeliveries order={order(490)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByText('490 of 500 Rigid box')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch DN-1' }));
    expect(mutate.mock.calls[0][0]).toEqual({ kind: 'dispatch', id: 'dn1' });
  });

  it('warns when a draft carries more than was made', () => {
    notes = [draft(500)];
    render(<OrderDeliveries order={order(490)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch' }));
    expect(screen.getByText(/only 490 were made/i)).toBeDefined();
  });
});
