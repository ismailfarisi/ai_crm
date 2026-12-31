import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SalesOrderDto } from '@saas/shared';
import { OrderPurchasing } from './order-purchasing';

const suggest = vi.fn();
const create = vi.fn();
let allowed = true;
vi.mock('@/hooks/use-purchase-orders', () => ({
  useSuggestPurchaseOrders: () => ({ mutateAsync: suggest, isPending: false }),
  useCreatePurchaseOrder: () => ({ mutateAsync: create, isPending: false }),
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => allowed }));

const order = { id: 'so-1', quoteId: 'q-1', status: 'OPEN' } as SalesOrderDto;
const jars = {
  supplierId: 's-1',
  supplierName: 'Sample Glass',
  currency: 'USD',
  leadTimeDays: 30,
  totalAmount: 4200,
  lines: [{ materialId: 'm-1', description: 'Glass jar', qtyOrdered: 10000, uom: 'EACH', unitCost: 0.42, lineTotal: 4200 }],
};

describe('OrderPurchasing', () => {
  beforeEach(() => {
    allowed = true;
    vi.clearAllMocks();
    suggest
      .mockResolvedValueOnce({
        orders: [jars],
        ordered: [],
        unsourced: [{ materialId: null, materialName: 'Ribbon', uom: 'EACH', purchaseUnits: 4, reason: 'This product is not kept in stock.' }],
      })
      .mockResolvedValue({ orders: [], ordered: [{ materialName: 'Glass jar', uom: 'EACH', qtyOrdered: 10000 }], unsourced: [] });
    create.mockResolvedValue({ id: 'po-1' });
  });

  it('lists goods by supplier, raises a draft for this job, and then says it is ordered', async () => {
    render(<OrderPurchasing order={order} />);
    fireEvent.click(screen.getByRole('button', { name: 'Work out what to buy' }));
    expect(await screen.findByText('Glass jar')).toBeInTheDocument();
    expect(screen.getByText(/10,000 pieces at \$0\.42/)).toBeInTheDocument();
    expect(screen.getByText('This product is not kept in stock.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create draft order' }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          supplierId: 's-1',
          salesOrderId: 'so-1',
          lines: [expect.objectContaining({ materialId: 'm-1', qtyOrdered: 10000, unitCost: 0.42 })],
        }),
      ),
    );
    expect(await screen.findByText('Everything this order needs is on a purchase order.')).toBeInTheDocument();
    expect(suggest).toHaveBeenLastCalledWith({ quoteId: 'q-1', salesOrderId: 'so-1' });
  });

  it('is not shown to someone who cannot raise a purchase order, or on a closed order', () => {
    allowed = false;
    const { container, rerender } = render(<OrderPurchasing order={order} />);
    expect(container).toBeEmptyDOMElement();
    allowed = true;
    rerender(<OrderPurchasing order={{ ...order, status: 'CLOSED' }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
