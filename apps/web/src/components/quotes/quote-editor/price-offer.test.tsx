import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { QuoteLineItem } from '@saas/shared';
import { priceAtSameMargin, pricedAtOf, worthOffering } from './price-offer';
import { QuoteLinesTable } from './quote-lines-table';

const line: QuoteLineItem = {
  id: 'jars',
  type: 'product',
  description: 'Glass jars',
  quantity: 2000,
  unitPrice: 4,
  subtotal: 8000,
  cost: { unitCost: 4.5, totalCost: 9000, source: 'QUICK' },
};
const offer = { quantity: 10_000, unitPrice: 4, marginPct: 0.25, offer: 6 };

describe('the price for a new quantity', () => {
  it('offers it beside the line, and only changes the price when asked', () => {
    const onChange = vi.fn();
    const onKeepPrice = vi.fn();
    render(
      <QuoteLinesTable items={[line]} onChange={onChange} currency="AED" canSeeCost priceOffers={{ jars: offer }} onKeepPrice={onKeepPrice} />,
    );
    expect(screen.getByText(/This price was for 10,000. For 2,000 it would be AED.6.00 each/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Line 1: use/ }));
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ unitPrice: 6, subtotal: 12000 })]);
    fireEvent.click(screen.getByRole('button', { name: /Line 1: keep/ }));
    expect(onKeepPrice).toHaveBeenCalledWith('jars');
  });

  it('says nothing at the old quantity, for a price since changed, or for next to nothing', () => {
    expect(worthOffering(line, offer)).toBe(true);
    expect(worthOffering({ ...line, quantity: 10_000 }, offer)).toBe(false);
    expect(worthOffering({ ...line, unitPrice: 5 }, offer)).toBe(false);
    expect(worthOffering(line, { ...offer, offer: 4.01 })).toBe(false);
    expect(worthOffering(line, undefined)).toBe(false);
  });

  it('keeps the margin after the discount, and has none to keep on a loss', () => {
    const was = pricedAtOf({ ...line, quantity: 100, unitPrice: 10, discount: 20, cost: { unitCost: 6, totalCost: 600, source: 'QUICK' } });
    expect(was.marginPct).toBeCloseTo(0.25);
    expect(priceAtSameMargin(was, 9, 20)).toBe(15);
    expect(pricedAtOf(line).marginPct).toBeNull();
    expect(priceAtSameMargin(pricedAtOf(line), 9, 0)).toBeNull();
    // A tag that costs a few cents keeps its own cents.
    expect(priceAtSameMargin({ ...was, marginPct: 0.2 }, 0.0347, 0)).toBe(0.0434);
  });
});
