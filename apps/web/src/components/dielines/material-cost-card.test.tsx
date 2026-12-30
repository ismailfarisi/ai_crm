import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { buildDieline, costSetupFor, stockNeeds, type DielineMaterialCostDto, type DielineSpec, type PricedMaterial } from '@saas/shared';
import { useDielineMaterialCost, useSaveDielineMaterialCost } from '@/hooks/use-dielines';
import { MaterialCostCard } from './material-cost-card';

vi.mock('@/hooks/use-dielines', () => ({ useDielineMaterialCost: vi.fn(), useSaveDielineMaterialCost: vi.fn() }));
vi.mock('@/hooks/use-organization', () => ({ useOrganization: () => ({ data: { baseCurrency: 'AED' } }) }));

// Invented prices.
const board: PricedMaterial = { id: 'board', name: 'Test board', uom: 'SHEET', costPerUom: 10, sheetWidthMm: 700, sheetHeightMm: 1000, costConfirmedAt: '2026-01-01T00:00:00Z' };
const guess: PricedMaterial = { ...board, id: 'guess', name: 'Guessed board', costConfirmedAt: null };
const magnet: PricedMaterial = { id: 'magnet', name: 'Test magnet', uom: 'EACH', costPerUom: 1 };

// 200 x 200 mm with bleed, so 12 on a sheet.
const card: DielineSpec = { title: 'Card', style: 'folded_card', width_mm: 97, height_mm: 194, fold: 'side' };
const layer = stockNeeds(buildDieline(card))[0].key;
const save = { mutate: vi.fn(), isPending: false };

const show = (over: Partial<DielineMaterialCostDto> = {}, props: Partial<Parameters<typeof MaterialCostCard>[0]> = {}) => {
  const spec = props.spec ?? card;
  const drawing = buildDieline(spec);
  vi.mocked(useDielineMaterialCost).mockReturnValue({
    data: { setup: { ...costSetupFor(card, buildDieline(card)), quantity: 100 }, saved: false, suggested: [], materials: [board, guess, magnet], ...over },
    isPending: false,
    isError: false,
  } as never);
  return render(<MaterialCostCard dielineId="d1" revision={1} spec={spec} drawing={drawing} canManage unsavedBox={false} {...props} />);
};
const pick = () => screen.getByLabelText(`${layer} is cut from`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useSaveDielineMaterialCost).mockReturnValue(save as never);
});

describe('the material cost of a die line', () => {
  it('gives no total until every layer has a price', () => {
    show();
    expect(screen.getByText('Not known yet')).toBeInTheDocument();
    expect(screen.getByText('Choose what it is cut from.')).toBeInTheDocument();
    fireEvent.change(pick(), { target: { value: 'board' } });
    // 105 pieces at 12 a sheet are 9 sheets.
    expect(screen.getByText(/AED\s90\.00 for 100/)).toBeInTheDocument();
    expect(screen.getByText('9 sheets at', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Estimate')).toBeNull();
  });

  it('only offers sheets and rolls to cut from', () => {
    show();
    expect(within(pick()).queryByText(/Test magnet/)).toBeNull();
    expect(within(pick()).getByText('Test board, 700 x 1000 mm')).toBeInTheDocument();
  });

  it('marks a price nobody confirmed, on the layer and the total', () => {
    show();
    fireEvent.change(pick(), { target: { value: 'guess' } });
    expect(screen.getAllByText('Estimate')).toHaveLength(2);
    expect(screen.getByText('Not confirmed with a supplier: Guessed board.')).toBeInTheDocument();
  });

  it('works it out again as the quantity and spoilage are typed', () => {
    show({ setup: { ...costSetupFor(card, buildDieline(card)), quantity: 100, stock: { [layer]: { materialId: 'board' } } } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '1000' } });
    expect(screen.getByText('Cuts enough for 1,050')).toBeInTheDocument();
    expect(screen.getByText(/AED\s880\.00 for 1,000/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Spoilage (%)'), { target: { value: '0' } });
    expect(screen.getByText(/AED\s840\.00 for 1,000/)).toBeInTheDocument();
  });

  it('costs a printed sheet glued on to corrugated board, and only there', () => {
    const mailer: DielineSpec = { title: 'Mailer', style: 'mailer', length_mm: 200, width_mm: 150, height_mm: 60, board: 'e_flute' };
    const flute = stockNeeds(buildDieline(mailer))[0].key;
    const setup = { ...costSetupFor(mailer, buildDieline(mailer)), quantity: 100, stock: { [flute]: { materialId: 'board' } } };
    const { unmount } = show({ setup }, { spec: mailer });
    expect(screen.queryByText('Not known yet')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'A printed sheet is glued on to the board' }));
    // It has no sheet yet, so there is no total that leaves it out.
    expect(screen.getByText('Not known yet')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Printed sheet is cut from'), { target: { value: 'guess' } });
    expect(screen.queryByText('Not known yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save material cost' }));
    expect(save.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ laminated: [{ key: 'liner', label: 'Printed sheet' }], stock: { [flute]: { materialId: 'board' }, 'laminated:liner': { materialId: 'guess' } } }),
    );
    unmount();
    show();
    expect(screen.queryByRole('checkbox', { name: /printed sheet/ })).toBeNull();
  });

  it('adds a part that is not on the drawing and saves the lot', () => {
    show({ setup: { ...costSetupFor(card, buildDieline(card)), quantity: 100, stock: { [layer]: { materialId: 'board' } } } });
    fireEvent.click(screen.getByRole('button', { name: 'Add another part' }));
    expect(screen.getByRole('button', { name: 'Save material cost' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What it is'), { target: { value: 'Tag' } });
    fireEvent.change(screen.getByLabelText('Tag is taken from'), { target: { value: 'magnet' } });
    expect(screen.getByText(/AED\s195\.00 for 100/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save material cost' }));
    expect(save.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 100, stock: { [layer]: { materialId: 'board' } }, parts: [expect.objectContaining({ key: 'extra-1', label: 'Tag', materialId: 'magnet' })] }),
    );
  });

  it('says when materials were carried over, and cannot be saved over an unsaved box', () => {
    show({ suggested: [layer] }, { unsavedBox: true });
    expect(screen.getByRole('alert')).toHaveTextContent('filled in from your other die lines');
    expect(screen.getByRole('button', { name: 'Save material cost' })).toBeDisabled();
  });

  it('is only to look at without the right to change it', () => {
    show({}, { canManage: false });
    expect(pick()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save material cost' })).toBeNull();
  });
});
