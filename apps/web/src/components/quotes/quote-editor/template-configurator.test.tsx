import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ProductTemplateDto } from '@saas/shared';
import { TemplateConfigurator } from './template-configurator';

vi.mock('@/lib/session-context', () => ({ useCan: () => true }));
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
