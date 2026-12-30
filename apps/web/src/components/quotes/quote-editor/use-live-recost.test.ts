import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { QuoteLineItem } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { useLiveRecost } from './use-live-recost';

vi.mock('@/lib/api/endpoints', () => ({
  api: { catalog: { resolveLines: vi.fn(), quickCost: vi.fn() } },
}));

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));

const catalogLine: QuoteLineItem = {
  id: 'line-1',
  type: 'product',
  description: 'Rigid box',
  catalogItemId: '11111111-1111-4111-8111-111111111111',
  quantity: 1,
  unitPrice: 4.6,
  subtotal: 4.6,
  cost: { unitCost: 3.18, totalCost: 3.18, source: 'STANDARD' },
};

const templateLine: QuoteLineItem = {
  ...catalogLine,
  id: 'line-2',
  catalogItemId: null,
  templateId: '22222222-2222-4222-8222-222222222222',
  parameters: { length_mm: 200 },
  cost: { unitCost: 2, totalCost: 200, source: 'COMPUTED' },
  quantity: 100,
};

describe('useLiveRecost', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(api.catalog.resolveLines).mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('scales a catalog line cost with its quantity, as the server does', () => {
    const setItems = vi.fn();
    const { result } = renderHook(() => useLiveRecost(setItems, 'AED'));

    const [next] = result.current.apply([catalogLine], [{ ...catalogLine, quantity: 500 }]);
    expect(next.cost?.totalCost).toBe(1590);
    expect(result.current.recosting.size).toBe(0);
  });

  it('leaves the cost alone when the quantity did not change', () => {
    const { result } = renderHook(() => useLiveRecost(vi.fn(), 'AED'));
    const edited = { ...catalogLine, unitPrice: 5 };
    expect(result.current.apply([catalogLine], [edited])[0]).toBe(edited);
  });

  it('re-costs a line with the operations typed on it', async () => {
    vi.mocked(api.catalog.resolveLines).mockResolvedValue({ lines: [templateLine] } as never);
    const { result } = renderHook(() => useLiveRecost(vi.fn(), 'AED'));
    const line = { ...templateLine, operations: { added: [{ name: 'UV printing', amount: 1.5, per: 'piece' as const }] } };
    act(() => void result.current.apply([line], [{ ...line, quantity: 500 }]));
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(vi.mocked(api.catalog.resolveLines).mock.calls[0][0].lines[0]).toMatchObject({ quantity: 500, operations: line.operations });
  });

  /** A template has steps in its cost, so the costing engine answers, once the typing stops. */
  it('sends a template line back to the costing engine and waits for it', async () => {
    let items = [templateLine];
    const setItems = vi.fn((update: QuoteLineItem[] | ((prev: QuoteLineItem[]) => QuoteLineItem[])) => {
      items = typeof update === 'function' ? update(items) : update;
    });
    vi.mocked(api.catalog.resolveLines).mockResolvedValue({
      lines: [{ ...templateLine, quantity: 500, cost: { unitCost: 1.5, totalCost: 750, source: 'COMPUTED' } }],
    } as never);
    const { result } = renderHook(() => useLiveRecost(setItems, 'USD'));

    act(() => {
      items = result.current.apply(items, [{ ...templateLine, quantity: 500 }]);
    });
    expect(result.current.recosting.has('line-2')).toBe(true);
    expect(api.catalog.resolveLines).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(api.catalog.resolveLines).toHaveBeenCalledWith({
      currency: 'USD',
      lines: [
        expect.objectContaining({
          kind: 'TEMPLATE',
          templateId: templateLine.templateId,
          quantity: 500,
          parameters: { length_mm: 200 },
        }),
      ],
    });
    expect(items[0].cost?.totalCost).toBe(750);
    expect(result.current.recosting.size).toBe(0);
  });

  it('asks the server to re-cost a quick-costed line at its new quantity', async () => {
    const quickCost = {
      materials: [{ materialId: '33333333-3333-4333-8333-333333333333', quantity: 2 }],
      hours: [],
      boughtIn: [],
      overheadPct: 0,
      costedForQuantity: 1,
    };
    const typed: QuoteLineItem = {
      ...catalogLine,
      id: 'line-3',
      catalogItemId: null,
      quickCost,
      cost: { unitCost: 50, totalCost: 50, source: 'QUICK' },
    };
    let items = [typed];
    const setItems = vi.fn((update: QuoteLineItem[] | ((prev: QuoteLineItem[]) => QuoteLineItem[])) => {
      items = typeof update === 'function' ? update(items) : update;
    });
    vi.mocked(api.catalog.quickCost).mockResolvedValue({
      currencyFactor: 0.5,
      breakdown: { unitCost: 48, totalCost: 144, materialCost: 144, machineCost: 0, laborCost: 0, boughtInCost: 0, overheadCost: 0 },
    } as never);
    const { result } = renderHook(() => useLiveRecost(setItems, 'USD'));

    act(() => {
      items = result.current.apply(items, [{ ...typed, quantity: 3 }]);
    });
    expect(result.current.recosting.has('line-3')).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(api.catalog.quickCost).toHaveBeenCalledWith(expect.objectContaining({ quickCost, quantity: 3, currency: 'USD' }));
    // The breakdown is in base currency; the line is in the quote's.
    expect(items[0].cost).toMatchObject({ totalCost: 72, source: 'QUICK' });
  });

  // 10,000 jars cut to 2,000 kept the price freight had been spread over 10,000 for.
  describe('the price for a new quantity', () => {
    const harness = (line: QuoteLineItem) => {
      const state = { items: [line] };
      const setItems = vi.fn((update: QuoteLineItem[] | ((prev: QuoteLineItem[]) => QuoteLineItem[])) => {
        state.items = typeof update === 'function' ? update(state.items) : update;
      });
      const { result } = renderHook(() => useLiveRecost(setItems, 'AED'));
      const edit = async (patch: Partial<QuoteLineItem>, wait = 400) => {
        act(() => {
          state.items = result.current.apply(state.items, [{ ...state.items[0], ...patch }]);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(wait);
        });
      };
      return { state, result, edit };
    };
    const jars: QuoteLineItem = {
      ...catalogLine,
      catalogItemId: null,
      quantity: 10_000,
      unitPrice: 4,
      quickCost: { materials: [], hours: [], boughtIn: [], overheadPct: 0, costedForQuantity: 10_000 },
      cost: { unitCost: 3, totalCost: 30_000, source: 'QUICK' },
    };
    const quickAnswer = (unitCost: number, quantity: number) =>
      vi.mocked(api.catalog.quickCost).mockResolvedValue({
        currencyFactor: 1,
        breakdown: { unitCost, totalCost: unitCost * quantity },
      } as never);

    it('keeps the margin of a quick-costed line, and leaves the price alone', async () => {
      const { state, result, edit } = harness(jars);
      quickAnswer(4.5, 2000);
      // Typed a digit at a time: the offer still compares with 10,000.
      await edit({ quantity: 2 }, 100);
      await edit({ quantity: 2000 });
      expect(result.current.priceOffers['line-1']).toMatchObject({ quantity: 10_000, unitPrice: 4, offer: 6 });
      expect(state.items[0].unitPrice).toBe(4);
    });

    it('is dropped once a price is typed', async () => {
      const { result, edit } = harness(jars);
      quickAnswer(4.5, 2000);
      await edit({ quantity: 2000 });
      await edit({ unitPrice: 5 });
      expect(result.current.priceOffers).toEqual({});
    });

    it('is the price the template gives, unless the line was sold at another margin', async () => {
      const answer = { lines: [{ unitPrice: 5.2, cost: { unitCost: 2.6, totalCost: 260, source: 'COMPUTED' } }] };
      vi.mocked(api.catalog.resolveLines).mockResolvedValue(answer as never);
      const atTemplate = harness({ ...templateLine, unitPrice: 4 });
      await atTemplate.edit({ quantity: 50 });
      expect(atTemplate.result.current.priceOffers['line-2'].offer).toBe(5.2);

      const agreed = harness({ ...templateLine, unitPrice: 2.5 });
      await agreed.edit({ quantity: 50 });
      expect(agreed.result.current.priceOffers['line-2'].offer).toBe(3.25);
    });
  });

  it('costs a line again when its die line changes, and ignores the answer for the one before', async () => {
    const [first, second] = ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777'];
    let items: QuoteLineItem[] = [{ ...templateLine, dielineId: first }];
    const setItems = vi.fn((update: QuoteLineItem[] | ((prev: QuoteLineItem[]) => QuoteLineItem[])) => {
      items = typeof update === 'function' ? update(items) : update;
    });
    const answers: ((value: unknown) => void)[] = [];
    vi.mocked(api.catalog.resolveLines).mockImplementation(() => new Promise((resolve) => answers.push(resolve as never)));
    const answer = (totalCost: number, unitPrice: number) => ({ lines: [{ unitPrice, cost: { unitCost: 1, totalCost, source: 'COMPUTED' } }] });
    const { result } = renderHook(() => useLiveRecost(setItems, 'AED'));

    act(() => result.current.recost(items[0]));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    items = [{ ...items[0], dielineId: second }];
    act(() => result.current.recost(items[0]));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => { answers[1](answer(90, 1.4)); });
    await act(async () => { answers[0](answer(70, 1.1)); });

    expect(vi.mocked(api.catalog.resolveLines).mock.calls.map(([p]) => (p.lines[0] as { dielineId?: string }).dielineId)).toEqual([first, second]);
    expect(items[0].cost?.totalCost).toBe(90);
    expect(result.current.templatePrices).toEqual({ 'line-2': 1.4 });
    // The price on the line is a person's to change.
    expect(items[0].unitPrice).toBe(templateLine.unitPrice);
  });
});
