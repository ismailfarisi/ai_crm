import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { QuoteLineItem } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { QuickCostDialog } from './quick-cost-dialog';

vi.mock('@/lib/api/endpoints', () => ({
  api: { catalog: { quickCostOptions: vi.fn(), quickCost: vi.fn() }, dielines: { list: vi.fn() } },
  queryKeys: { quickCostOptions: ['catalog', 'quick-cost', 'options'], dielines: ['dielines'] },
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

const ACRYLIC = '33333333-3333-4333-8333-333333333333';
const ROUTER = '44444444-4444-4444-8444-444444444444';

const line: QuoteLineItem = {
  id: 'line-1',
  type: 'product',
  description: 'Shop sign, 2m',
  quantity: 1,
  unitPrice: 1000,
  discount: 0,
  subtotal: 1000,
};

const breakdown = {
  materials: [{ materialId: ACRYLIC, name: 'Acrylic', uom: 'SHEET', quantity: 2, wastePct: 0.1, purchaseUnits: 3, unitCost: 180, cost: 540 }],
  hours: [],
  boughtIn: [],
  materialCost: 540,
  machineCost: 0,
  laborCost: 0,
  boughtInCost: 0,
  directCost: 540,
  overheadPct: 0,
  overheadCost: 0,
  totalCost: 540,
  unitCost: 540,
  quantity: 1,
  scale: 1,
};

function renderDialog(onApply = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <QuickCostDialog line={line} currency="AED" baseCurrency="AED" onClose={() => {}} onApply={onApply} />
    </QueryClientProvider>,
  );
  return onApply;
}

describe('QuickCostDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    vi.mocked(api.catalog.quickCostOptions).mockResolvedValue({
      materials: [{ id: ACRYLIC, sku: 'ACR-5', name: 'Acrylic 5mm', uom: 'SHEET', costPerUom: 180, wastePct: 0.1 }],
      workCenters: [{ id: ROUTER, name: 'CNC router', ratePerHour: 100, minChargeMinutes: 0, usualCost: null, usualCostPer: null }],
      defaultOverheadPct: 0,
      tradeOverheadPct: 0,
      tradeMarginPct: null,
      targetMarginPct: 0.25,
      floorEnforced: true,
    });
    vi.mocked(api.dielines.list).mockResolvedValue([]);
    vi.mocked(api.catalog.quickCost).mockResolvedValue({
      breakdown,
      currencyFactor: 1,
      subtotal: 1000,
      marginAmount: 460,
      marginPct: 0.46,
      targetMarginPct: 0.25,
      suggestedUnitPrice: 720,
    } as never);
  });

  it('takes the box from a die line, and shows what it measured', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    vi.mocked(api.dielines.list).mockResolvedValue([{ id, number: 'DL-1', title: 'Gift box', sizeLabel: '200 x 150 x 60 mm' }] as never);
    vi.mocked(api.catalog.quickCost).mockResolvedValue({
      breakdown: {
        ...breakdown,
        materials: [],
        dieline: {
          lines: [{ materialId: ACRYLIC, name: 'Test board', uom: 'SHEET', quantity: 9, wastePct: 0, purchaseUnits: 9, unitCost: 10, cost: 90 }],
          note: { dielineId: id, number: 'DL-1', used: true, problem: null, redrawnAt: null, estimates: ['Test board'] },
        },
      },
      currencyFactor: 1, subtotal: 1000, marginAmount: 460, marginPct: 0.46, targetMarginPct: 0.25, suggestedUnitPrice: 720,
    } as never);
    renderDialog();
    fireEvent.change(await screen.findByLabelText('Die line'), { target: { value: id } });
    expect(await screen.findByText(/Test board: 9 sheets/)).toBeTruthy();
    expect(screen.getByText(/not confirmed with a supplier: Test board/)).toBeTruthy();
    expect(vi.mocked(api.catalog.quickCost).mock.calls[0][0].quickCost).toMatchObject({ dielineId: id, materials: [] });
  });

  it('costs the chosen material on the server and applies the suggested price', async () => {
    const onApply = renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: /add material/i }));
    fireEvent.change(screen.getByLabelText('Material'), { target: { value: ACRYLIC } });
    fireEvent.change(screen.getByLabelText('Quantity used'), { target: { value: '2' } });

    await waitFor(() =>
      expect(api.catalog.quickCost).toHaveBeenCalledWith({
        quickCost: {
          materials: [{ materialId: ACRYLIC, quantity: 2 }],
          hours: [],
          boughtIn: [],
          overheadPct: 0,
          costedForQuantity: 1,
        },
        quantity: 1,
        unitPrice: 1000,
        discount: 0,
        currency: 'AED',
      }),
    );
    expect(await screen.findByText(/3 sheets with 10% waste/)).toBeTruthy();
    expect(screen.getByText(/46% \(/)).toBeTruthy();
    expect(screen.getByText(/keeps your 25% margin floor/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Use AED/ }));
    expect(onApply).toHaveBeenCalledWith(
      'line-1',
      expect.objectContaining({
        unitPrice: 720,
        cost: expect.objectContaining({ totalCost: 540, source: 'QUICK' }),
      }),
    );
  });

  it('costs in the books currency and prices in the quote currency', async () => {
    vi.mocked(api.catalog.quickCost).mockResolvedValue({
      breakdown,
      currencyFactor: 0.25,
      subtotal: 1000,
      marginAmount: 865,
      marginPct: 0.865,
      targetMarginPct: 0.25,
      suggestedUnitPrice: 180,
    } as never);
    const onApply = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <QuickCostDialog line={line} currency="USD" baseCurrency="AED" onClose={() => {}} onApply={onApply} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /add material/i }));
    fireEvent.change(screen.getByLabelText('Material'), { target: { value: ACRYLIC } });
    fireEvent.change(screen.getByLabelText('Quantity used'), { target: { value: '2' } });
    expect((await screen.findByText(/3 sheets with 10% waste/)).textContent).toMatch(/AED\s540\.00/);
    const use = screen.getByRole('button', { name: /^Use \$180/ });
    await waitFor(() => expect((use as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(use);
    expect(onApply).toHaveBeenCalledWith(
      'line-1',
      expect.objectContaining({ unitPrice: 180, cost: expect.objectContaining({ totalCost: 135 }) }),
    );
  });

  it('starts hours at each piece, asks whether bought-in is each or whole job, and sends the choice', async () => {
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: /add hours/i }));
    fireEvent.click(screen.getByRole('button', { name: /add bought-in/i }));
    expect((screen.getByLabelText('Hours for') as HTMLSelectElement).value).toBe('piece');
    expect((screen.getByLabelText('Cost for') as HTMLSelectElement).value).toBe('');

    fireEvent.change(screen.getByLabelText('Machine or work centre'), { target: { value: ROUTER } });
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '1.5' } });
    fireEvent.change(screen.getByLabelText('Hours for'), { target: { value: 'job' } });
    fireEvent.change(screen.getByLabelText('What is bought in'), { target: { value: 'Installer day' } });
    fireEvent.change(screen.getByLabelText('What it costs you'), { target: { value: '400' } });
    // $2 a pouch on 300 pouches used to be costed as $2 for all of them.
    expect(screen.getByText(/for each piece, or for the whole job\?/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use this costing' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Cost for'), { target: { value: 'job' } });

    await waitFor(() =>
      expect(api.catalog.quickCost).toHaveBeenLastCalledWith(
        expect.objectContaining({
          quickCost: expect.objectContaining({
            hours: [{ workCenterId: ROUTER, hours: 1.5, per: 'job' }],
            boughtIn: [{ description: 'Installer day', amount: 400, per: 'job' }],
          }),
        }),
      ),
    );
  });

  it('reopens at a new quantity without changing whole-job or per-piece entries', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <QuickCostDialog
          line={{
            ...line,
            quantity: 4,
            quickCost: {
              materials: [{ materialId: ACRYLIC, quantity: 2 }],
              hours: [{ workCenterId: ROUTER, hours: 1 }],
              boughtIn: [{ description: 'Delivery', amount: 150 }],
              overheadPct: 0,
              costedForQuantity: 2,
            },
          }}
          currency="AED"
          baseCurrency="AED"
          onClose={() => {}}
          onApply={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(api.catalog.quickCost).toHaveBeenCalledWith(
        expect.objectContaining({
          quantity: 4,
          quickCost: {
            materials: [{ materialId: ACRYLIC, quantity: 4 }],
            hours: [{ workCenterId: ROUTER, hours: 1, per: 'piece' }],
            boughtIn: [{ description: 'Delivery', amount: 150, per: 'job' }],
            overheadPct: 0,
            costedForQuantity: 4,
          },
        }),
      ),
    );
    expect(screen.queryByText(/scaled to match/)).toBeNull();
  });

  it('asks for an input before it shows a cost', async () => {
    renderDialog();
    expect(await screen.findByText(/Add a material, some hours, an operation or a bought-in item/)).toBeTruthy();
    expect(api.catalog.quickCost).not.toHaveBeenCalled();
  });

  it('costs a box on an added operation alone', async () => {
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Add operation' }));
    fireEvent.change(screen.getByLabelText('Operation 1'), { target: { value: 'UV printing' } });
    fireEvent.change(screen.getByLabelText('Cost of operation 1 in AED'), { target: { value: '1.5' } });
    const added = [{ name: 'UV printing', amount: 1.5, per: 'piece' }];
    await waitFor(() => expect(api.catalog.quickCost).toHaveBeenLastCalledWith(expect.objectContaining({ quickCost: expect.objectContaining({ operations: { added } }) })));
  });
});
