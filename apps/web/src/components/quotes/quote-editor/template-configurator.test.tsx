import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ProductTemplateDto } from '@saas/shared';
import { TemplateConfigurator } from './template-configurator';

vi.mock('@/lib/session-context', () => ({ useCan: () => true }));
const saveOperation = vi.fn();
vi.mock('@/hooks/use-shop-operations', () => ({
  useShopOperations: () => ({
    list: [{ id: 'wc-emboss', name: 'Embossing', ratePerHour: 0, minChargeMinutes: 0, usualCost: 0.8, usualCostPer: 'piece' }],
    canSave: true,
    save: { mutateAsync: saveOperation, isPending: false },
  }),
}));
const priceBreaks = vi.fn((..._args: unknown[]) => ({
  data: { breaks: [{ quantity: 500, unitPrice: 4, totalPrice: 2000, marginPct: 0.3 }], warnings: [], leadTimeDays: 5 },
  isLoading: false,
  error: null,
}));
vi.mock('@/hooks/use-catalog', () => ({
  usePriceBreaks: (...args: unknown[]) => priceBreaks(...args),
}));

function template(blankPreview: ProductTemplateDto['blankPreview']): ProductTemplateDto {
  return {
    id: 'tpl-1',
    templateKey: 'thing',
    version: 1,
    isCurrent: true,
    name: 'Thing',
    description: null,
    currency: 'AED',
    blankPreview,
    parameters: ['length_mm', 'width_mm', 'height_mm'].map((key) => ({
      key,
      label: key,
      type: 'NUMBER' as const,
      unit: 'mm',
      defaultValue: 200,
    })),
    derived: [],
    materials: [],
    operations: [],
    tooling: [],
    pricing: { method: 'MARGIN', targetPct: 0.3 },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as unknown as ProductTemplateDto;
}

describe('TemplateConfigurator with no supplier price', () => {
  it('asks for the price instead of showing one, and adds nothing', () => {
    priceBreaks.mockReturnValueOnce({
      data: { breaks: [], warnings: [], leadTimeDays: 0, missingPrices: ['Supplier unit price'] },
      isLoading: false,
      error: null,
    } as never);
    render(<TemplateConfigurator template={template(null)} onBack={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain('Enter the supplier unit price first');
    expect((screen.getByRole('button', { name: /add to quote/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('TemplateConfigurator with no size typed yet', () => {
  const unsized = () => {
    const base = template('RIGID_BOX');
    return {
      ...base,
      parameters: [
        ...['Length', 'Width', 'Height'].map((label) => ({
          key: `${label.toLowerCase()}_mm`, label, type: 'NUMBER' as const, unit: 'mm', min: 40, max: 600,
        })),
        { key: 'handles', label: 'Handles', type: 'NUMBER' as const, min: 0, max: 4 },
      ],
    } as unknown as ProductTemplateDto;
  };
  const box = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

  it('leaves the size empty and prices nothing until all of it is typed', () => {
    priceBreaks.mockClear();
    const onAdd = vi.fn();
    render(<TemplateConfigurator template={unsized()} onBack={vi.fn()} onAdd={onAdd} />);
    // It used to start at the smallest box the template allows, with a price.
    expect(box(/^Length/).value).toBe('');
    expect(box(/^Handles/).value).toBe('0');
    expect(screen.getByRole('status').textContent).toContain('Fill in Length, Width and Height to see the price.');
    expect(priceBreaks.mock.calls.every((call) => call[2] === false)).toBe(true);
    const add = screen.getByRole('button', { name: /add to quote/i }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    fireEvent.change(box(/^Length/), { target: { value: '200' } });
    fireEvent.change(box(/^Width/), { target: { value: '150' } });
    expect(screen.getByRole('status').textContent).toContain('Fill in Height to see the price.');
    fireEvent.change(box(/^Height/), { target: { value: '60' } });
    expect(priceBreaks.mock.calls.at(-1)?.[2]).toBe(true);
    fireEvent.click(add);
    expect(onAdd.mock.calls[0][0].parameters).toEqual({ length_mm: 200, width_mm: 150, height_mm: 60, handles: 0 });

    // Clearing a box asks for it again instead of pricing a size of 0.
    fireEvent.change(box(/^Height/), { target: { value: '' } });
    expect(add.disabled).toBe(true);
  });
});

describe('TemplateConfigurator blank preview', () => {
  it('draws the box net for a template that opts in', () => {
    render(<TemplateConfigurator template={template('RIGID_BOX')} onBack={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getByRole('img', { name: /Flat blank/ })).toBeDefined();
  });

  it('draws nothing for a sign or cabinet with the same dimensions', () => {
    render(<TemplateConfigurator template={template(null)} onBack={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.queryByRole('img', { name: /Flat blank/ })).toBeNull();
  });
});

// Repeat orders charged the same die again: the configurator sent no tooling (F28).
describe('TemplateConfigurator tooling the customer owns', () => {
  const owned = [
    { toolingId: 'die-1', name: 'Cutting die', quoteId: 'q1', quoteNumber: 'QT-2026-0001', createdAt: '2026-11-01T00:00:00Z' },
    { toolingId: 'block-9', name: 'Foil block', quoteId: 'q1', quoteNumber: 'QT-2026-0001', createdAt: '2026-11-01T00:00:00Z' },
  ];
  const withTooling = () =>
    ({ ...template(null), tooling: [{ key: 'die', label: 'Die', toolingId: 'die-1' }] }) as ProductTemplateDto;

  it('ticks the tooling this template uses and sends it as owned', () => {
    const onAdd = vi.fn();
    render(<TemplateConfigurator template={withTooling()} ownedTooling={owned} onBack={vi.fn()} onAdd={onAdd} />);

    const die = screen.getByRole('checkbox', { name: /Cutting die/ }) as HTMLInputElement;
    expect(die.checked).toBe(true);
    // The foil block is not on this template.
    expect(screen.queryByRole('checkbox', { name: /Foil block/ })).toBeNull();
    expect(priceBreaks).toHaveBeenLastCalledWith(
      'tpl-1',
      expect.objectContaining({ toolingAlreadyOwned: ['die-1'] }),
      true,
    );

    fireEvent.click(screen.getByRole('button', { name: /add to quote/i }));
    expect(onAdd).toHaveBeenLastCalledWith(expect.objectContaining({ toolingAlreadyOwned: ['die-1'] }));
  });

  it('charges a die again once it is unticked', () => {
    const onAdd = vi.fn();
    render(<TemplateConfigurator template={withTooling()} ownedTooling={owned} onBack={vi.fn()} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Cutting die/ }));
    fireEvent.click(screen.getByRole('button', { name: /add to quote/i }));
    expect(onAdd).toHaveBeenLastCalledWith(expect.objectContaining({ toolingAlreadyOwned: [] }));
  });

  it('shows nothing about tooling for a customer who owns none', () => {
    render(<TemplateConfigurator template={withTooling()} onBack={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.queryByText(/already owns/)).toBeNull();
  });
});

describe('TemplateConfigurator operations', () => {
  const lastSent = () => priceBreaks.mock.lastCall![1] as { operations?: unknown };
  const open = (onAdd = vi.fn(), editing?: Parameters<typeof TemplateConfigurator>[0]['editing']) => {
    render(<TemplateConfigurator template={template(null)} onBack={vi.fn()} onAdd={onAdd} editing={editing} />);
    return onAdd;
  };
  const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('sends nothing about operations until something is typed', () => {
    const onAdd = open();
    expect(lastSent()).not.toHaveProperty('operations');
    fireEvent.click(screen.getByRole('button', { name: /add to quote/i }));
    expect(onAdd.mock.calls[0][0]).not.toHaveProperty('operations');
  });

  it('prices with a budget and an operation that is not on the list, and saves it there', async () => {
    saveOperation.mockResolvedValue({ id: 'wc-uv' });
    const onAdd = open();
    fireEvent.click(screen.getByLabelText('Use my own operations budget'));
    const add = screen.getByRole('button', { name: /add to quote/i }) as HTMLButtonElement;
    // Ticked and still empty: the price on screen would leave the budget out.
    expect(add.disabled).toBe(true);
    type(/Operations budget in/, '8');
    fireEvent.click(screen.getByRole('button', { name: 'Add operation' }));
    type('Operation 1', 'UV printing');
    type(/Cost of operation 1/, '1.5');
    expect(lastSent().operations).toEqual({ budget: { amount: 8, per: 'piece' }, added: [{ name: 'UV printing', amount: 1.5, per: 'piece' }] });

    fireEvent.click(screen.getByRole('button', { name: /Save UV printing to my shop/ }));
    expect(saveOperation).toHaveBeenCalledWith({ name: 'UV printing', amount: 1.5, per: 'piece' });
    await screen.findByDisplayValue('UV printing');
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /Save UV printing/ })).toBeNull());
    fireEvent.click(add);
    expect(onAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({ operations: { budget: { amount: 8, per: 'piece' }, added: [{ name: 'UV printing', amount: 1.5, per: 'piece', workCenterId: 'wc-uv' }] } }),
    );
  });

  it('fills in the usual cost of one picked from the list', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add operation' }));
    type('Operation 1', 'embossing');
    expect(lastSent().operations).toEqual({ added: [{ name: 'embossing', amount: 0.8, per: 'piece', workCenterId: 'wc-emboss' }] });
    expect(screen.queryByRole('button', { name: /Save embossing/ })).toBeNull();
  });

  it('opens a line on the quote with what was typed on it', () => {
    const operations = { budget: { amount: 900, per: 'job' as const }, added: [{ name: 'UV printing', amount: 1.5, per: 'piece' as const }] };
    open(vi.fn(), { quantity: 500, parameters: {}, toolingAlreadyOwned: [], operations });
    expect(lastSent().operations).toEqual(operations);
  });
});
