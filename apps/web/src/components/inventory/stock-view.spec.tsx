import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StockView } from './stock-view';

const item = {
  id: 'i1',
  materialId: 'm1',
  materialName: '350gsm folding boxboard',
  materialSku: 'FBB-350',
  uom: 'SHEET',
  locationId: 'loc1',
  locationName: 'Main',
  qtyOnHand: 12000,
  qtyReserved: 0,
  qtyOnOrder: 0,
  avgUnitCost: 0.42,
  reorderPoint: null,
  reorderQty: null,
};

vi.mock('@/lib/session-context', () => ({
  useSession: () => ({ check: () => true }),
  useCan: () => true,
}));
const suggestions = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('@/hooks/use-inventory', () => ({
  useStock: () => ({ data: [item], isPending: false, isError: false }),
  useReorderSuggestions: () => suggestions,
}));
vi.mock('@/hooks/use-organization', () => ({
  useOrganization: () => ({ data: { baseCurrency: 'AED' } }),
}));
vi.mock('./stock-actions-dialog', () => ({ StockActionsDialog: () => null }));
vi.mock('./opening-stock-dialog', () => ({ OpeningStockDialog: () => null }));

describe('StockView', () => {
  it('values stock in the base currency, with thousands separators', () => {
    render(<StockView />);

    expect(screen.getByText(/valued at AED 5,040\.00 at moving-average cost/)).toBeInTheDocument();
    expect(screen.getAllByText('AED 5,040.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('5040.00')).not.toBeInTheDocument();
  });

  /** The material column used to be keyed on its id, so a search by name found nothing. */
  it('finds a material by its name', () => {
    render(<StockView />);
    fireEvent.change(screen.getByPlaceholderText('Search material…'), { target: { value: 'folding' } });
    expect(screen.getByText('350gsm folding boxboard')).toBeInTheDocument();
  });

  it('says when a reorder suggestion was raised to the supplier minimum', () => {
    suggestions.data = [
      {
        item: { ...item, id: 'i2', materialName: 'Gold foil', uom: 'M' },
        shortfall: 22,
        suggestedQty: 1000,
        qtyNeeded: 22,
        roundedUpToMoq: true,
        surplusQty: 978,
        note: "Needed 22 m; raised to Foil Works's minimum order of 1,000 m (978 m more than needed)",
      },
    ];
    render(<StockView />);
    expect(screen.getByTestId('reorder-moq-note')).toHaveTextContent(
      /Needed 22 m; raised to .* minimum order of 1,000 m \(978 m more than needed\)/,
    );
    suggestions.data = [];
  });
});
