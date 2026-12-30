import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { costQuickLine, type QuickCostOptionsDto, type QuoteLineItem } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { TradeDialog } from './trade-dialog';

vi.mock('@/lib/api/endpoints', () => ({
  api: { catalog: { quickCostOptions: vi.fn(), quickCost: vi.fn() }, suppliers: { list: vi.fn() } },
  queryKeys: { quickCostOptions: ['options'], suppliers: () => ['suppliers'] },
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

const SUPPLIER = '55555555-5555-4555-8555-555555555555';
const blank: QuoteLineItem = { id: 'line-9', type: 'product', description: '', quantity: 1, uom: 'Units', unitPrice: 0, discount: 0, taxRate: 5 };
const options: QuickCostOptionsDto = {
  materials: [],
  workCenters: [],
  defaultOverheadPct: 0.12,
  tradeOverheadPct: 0.05,
  tradeMarginPct: 0.25,
  targetMarginPct: 0.2,
  floorEnforced: false,
};

function open(line: QuoteLineItem = blank) {
  const onSave = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TradeDialog line={line} currency="AED" baseCurrency="AED" onClose={() => {}} onSave={onSave} />
    </QueryClientProvider>,
  );
  return onSave;
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('TradeDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    vi.mocked(api.catalog.quickCostOptions).mockResolvedValue(options);
    vi.mocked(api.suppliers.list).mockResolvedValue({
      items: [{ id: SUPPLIER, companyName: 'Sample Glassworks', currency: 'USD', leadTimeDays: 30 }],
    } as never);
    // The real costing, at a fixed rate, as the server does it.
    vi.mocked(api.catalog.quickCost).mockImplementation((payload) =>
      Promise.resolve({
        breakdown: costQuickLine(
          payload.quickCost as Parameters<typeof costQuickLine>[0],
          { materials: {}, workCenters: {} },
          Number(payload.quantity),
          undefined,
          (payload.quickCost as { trade?: { currency?: string } }).trade?.currency === 'USD' ? 3.6725 : 1,
        ),
        currencyFactor: 1,
        subtotal: 0,
        marginAmount: null,
        marginPct: null,
        targetMarginPct: 0.25,
        suggestedUnitPrice: null,
      }),
    );
  });

  it('prices an import under its own name, at the margin and overhead for traded goods', async () => {
    const onSave = open();
    await screen.findByRole('option', { name: 'Sample Glassworks' });
    type(/Product name/, 'Glass jar, 250 ml');
    type('Quantity', '10000');
    type('Supplier', SUPPLIER);
    expect(screen.getByLabelText('Currency')).toHaveValue('USD');
    expect(screen.getByLabelText(/Lead time/)).toHaveValue('30');
    type(/Price for one/, '0.42');
    type(/Freight for the order/, '2387');
    type(/Customs duty/, '5');

    // (15,424.50 + 2,387 + 890.58 duty) + 5% overhead = 19,637.18; ÷ 0.75 ÷ 10,000.
    expect(await screen.findByText(/Your price:/)).toHaveTextContent('2.62');
    const add = screen.getByRole('button', { name: 'Add to quote' });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'line-9',
        description: 'Glass jar, 250 ml',
        quantity: 10000,
        unitPrice: 2.62,
        subtotal: 26200,
        leadTimeDays: 30,
        quickCost: expect.objectContaining({
          overheadPct: 0.05,
          trade: expect.objectContaining({ supplierId: SUPPLIER, supplierName: 'Sample Glassworks', currency: 'USD', dutyPct: 0.05 }),
        }),
        cost: expect.objectContaining({ totalCost: 19637.18, source: 'QUICK' }),
      }),
    );
  });

  it('gives no price until the supplier’s is typed, and none without a name', async () => {
    open();
    type('Quantity', '50');
    expect(screen.getByText(/what the supplier charges for one to see your price/)).toBeInTheDocument();
    type(/Price for one/, '3');
    await screen.findByText(/Your price:/);
    expect(screen.getByRole('button', { name: 'Add to quote' })).toBeDisabled();
  });

  it('sells part of a roll and warns when the supplier’s minimum is not met', async () => {
    open();
    type('Quantity', '2.5');
    type('Sold by', 'Roll');
    type(/Price for one/, '100');
    type('Minimum order', '10');
    expect(await screen.findByText(/minimum is 10 Rolls/)).toHaveTextContent('left with 7.5 Rolls');
  });

  it('keeps the price a line was sold at when only its supplier changes', async () => {
    const sold: QuoteLineItem = {
      ...blank,
      description: 'Ribbon',
      quantity: 10,
      unitPrice: 141,
      subtotal: 1410,
      quickCost: { materials: [], hours: [], boughtIn: [], trade: { unitPrice: 100 }, overheadPct: 0, costedForQuantity: 10 },
      cost: { unitCost: 100, totalCost: 1000, source: 'QUICK' },
    };
    const onSave = open(sold);
    expect(await screen.findByText(/Your price:/)).toHaveTextContent('141.00');
    const save = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ unitPrice: 141 }));
  });

  it('says when nobody has set a margin for traded goods', async () => {
    vi.mocked(api.catalog.quickCostOptions).mockResolvedValue({ ...options, tradeMarginPct: null });
    open();
    expect(await screen.findByText(/No margin is set for traded goods/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Margin/)).toHaveValue('20');
  });
});
