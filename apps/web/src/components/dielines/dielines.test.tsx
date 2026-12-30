import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildDieline, DIELINE_EXAMPLES, PERMISSIONS, type DielineDto, type DielineSpec, type QuoteLineItem } from '@saas/shared';
import { useDieline, useDielineActions, useDownloadDieline, useMakeDielines, useQuoteDielines, useRedrawDieline } from '@/hooks/use-dielines';
import { useCan } from '@/lib/session-context';
import { DielinePage } from './dieline-page';
import { DRAWN_EXAMPLES, NewDieline } from './new-dieline';
import { QuoteDielinesCard } from './quote-dielines-card';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/session-context', () => ({ useCan: vi.fn() }));
vi.mock('@/components/platform/activity-timeline', () => ({ ActivityTimeline: () => null }));
vi.mock('./material-cost-card', () => ({ MaterialCostCard: () => <p>Material cost card</p> }));
vi.mock('@/hooks/use-dielines', () => ({
  useRedrawDieline: vi.fn(),
  useDieline: vi.fn(),
  useDielineActions: vi.fn(),
  useDownloadDieline: vi.fn(),
  useMakeDielines: vi.fn(),
  useQuoteDielines: vi.fn(),
}));

const lidAndBase = DIELINE_EXAMPLES.find((e) => e.key === 'lid-and-base')!.spec;
const dieline = (over: Partial<DielineDto> = {}): DielineDto => {
  const spec = over.spec ?? lidAndBase;
  const drawing = buildDieline(spec);
  return {
    id: 'd1', number: 'DL-2026-0001', title: spec.title, style: spec.style, status: 'DRAFT', source: 'REQUEST',
    sizeLabel: drawing.sizeLabel, ready: drawing.ok, quoteId: null, quoteNumber: null, createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z', revision: 1, spec, drawing, request: 'A box 20 x 15 x 6 cm', notCovered: [],
    unconfirmedSizes: [], approvedBy: null, approvedAt: null, ...over,
  };
};
const actions = {
  save: { mutate: vi.fn(), isPending: false },
  propose: { mutate: vi.fn(), isPending: false },
  approve: { mutateAsync: vi.fn() },
  remove: { mutateAsync: vi.fn() },
};
const make = { mutate: vi.fn(), isPending: false };
const redraw = { mutateAsync: vi.fn(), isPending: false };
const download = { mutate: vi.fn(), isPending: false };
const open = (d: DielineDto) => {
  vi.mocked(useDieline).mockReturnValue({ data: d, isPending: false, isError: false } as never);
  return render(<DielinePage id="d1" />);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useCan).mockReturnValue(true);
  vi.mocked(useDielineActions).mockReturnValue(actions as never);
  vi.mocked(useDownloadDieline).mockReturnValue(download as never);
  vi.mocked(useMakeDielines).mockReturnValue(make as never);
  vi.mocked(useRedrawDieline).mockReturnValue(redraw as never);
});

describe('a die line', () => {
  it('shows the drawing, its pieces and what a person still has to check', () => {
    open(dieline({ notCovered: ['A brass clasp.'] }));
    expect(screen.getByRole('img', { name: /Die line for/ })).toBeInTheDocument();
    expect(screen.getByText('328 x 278')).toBeInTheDocument();
    expect(screen.getByText('A brass clasp.')).toBeInTheDocument();
    expect(screen.getByText(/white sample with the product/)).toBeInTheDocument();
  });

  it('redraws as a size is typed, and gives no file until it is saved', () => {
    open(dieline());
    expect(button('DXF')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Length (mm)'), { target: { value: '220' } });
    expect(screen.getByText('348 x 278')).toBeInTheDocument();
    expect(button('DXF')).toBeDisabled();
    expect(button('Approve for cutting')).toBeDisabled();
    fireEvent.click(button('Save as revision 2'));
    expect(actions.save.mutate).toHaveBeenCalledWith(expect.objectContaining({ length_mm: 220 }));
    fireEvent.change(screen.getByLabelText('Length (mm)'), { target: { value: '200' } });
    expect(button('DXF')).toBeEnabled();
  });

  it('keeps a half-typed decimal in its box', () => {
    open(dieline());
    const field = screen.getByLabelText('Height (mm)');
    fireEvent.change(field, { target: { value: '60.' } });
    expect(field).toHaveValue('60.');
    fireEvent.change(field, { target: { value: '60.5' } });
    expect(field).toHaveValue('60.5');
    fireEvent.change(field, { target: { value: '' } });
    expect(screen.getAllByText(/What is the height of/).length).toBeGreaterThan(0);
  });

  it('says why a box cannot be approved', () => {
    const spec: DielineSpec = { ...lidAndBase, cutouts: [{ on: 'lid', shape: 'round', width_mm: 149, height_mm: 149, from_centre_x_mm: 40 }] };
    open(dieline({ spec }));
    expect(screen.getByText('Needs a fix')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Has to be fixed').length).toBeGreaterThan(0);
    expect(button('Approve for cutting')).toBeDisabled();
  });

  it('has the unwritten sizes ticked before approving, and approves the revision on screen', async () => {
    open(dieline({ unconfirmedSizes: ['height 60 mm'], revision: 3 }));
    expect(screen.getByRole('alert')).toHaveTextContent('Check with the customer: height 60 mm.');
    fireEvent.click(button('Approve for cutting'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve for cutting' }));
    await waitFor(() => expect(actions.approve.mutateAsync).toHaveBeenCalledWith({ revision: 3, sizesConfirmed: true }));
  });

  it('puts an asked-for change on screen without saving it', () => {
    open(dieline());
    fireEvent.change(screen.getByLabelText('The change to make'), { target: { value: 'Make it 24 cm long, with gold foil' } });
    fireEvent.click(button('Show me the change'));
    const [words, { onSuccess }] = actions.propose.mutate.mock.calls[0];
    expect(words).toBe('Make it 24 cm long, with gold foil');
    fireEvent.change(screen.getByLabelText('The change to make'), { target: { value: '' } });
    // What the hook does when the answer comes back.
    waitFor(() => onSuccess({ spec: { ...lidAndBase, length_mm: 240 }, notCovered: ['Gold foil.'] }));
    return waitFor(() => {
      expect(screen.getByLabelText('Length (mm)')).toHaveValue('240');
      expect(screen.getByText('Gold foil.')).toBeInTheDocument();
      expect(actions.save.mutate).not.toHaveBeenCalled();
    });
  });

  it('shows the lines and pieces asked for', () => {
    open(dieline());
    const drawing = () => screen.getByTestId('dieline-drawing').innerHTML;
    expect(drawing()).toContain('dl-v_groove');
    fireEvent.click(screen.getByRole('checkbox', { name: 'V-groove' }));
    expect(drawing()).not.toContain('dl-v_groove');
    fireEvent.click(button('Lid board'));
    expect(drawing()).toContain('data-part="lid-board"');
    expect(drawing()).not.toContain('data-part="base-board"');
  });

  it('shows the material cost only to somebody who may see cost', () => {
    open(dieline());
    expect(screen.getByText('Material cost card')).toBeInTheDocument();
    vi.mocked(useCan).mockImplementation((rule) => (rule as { permission?: string }).permission !== PERMISSIONS.QUOTE_VIEW_COST);
    const { container } = open(dieline());
    expect(container.textContent).not.toContain('Material cost card');
  });

  it('changes the lining and closure of a hinged box', () => {
    const hinged = DIELINE_EXAMPLES.find((e) => e.key === 'hinged')!.spec;
    open(dieline({ spec: hinged }));
    expect(screen.getByLabelText('Lining covers')).toHaveValue('all');
    fireEvent.change(screen.getByLabelText('Held shut by'), { target: { value: 'none' } });
    fireEvent.click(screen.getByLabelText('An inner collar that the lid closes over'));
    fireEvent.click(button('Save as revision 2'));
    expect(actions.save.mutate).toHaveBeenCalledWith(expect.objectContaining({ closure: 'none', collar: true, lining: 'fabric' }));
  });

  it('is only to look at without the right to change it', () => {
    vi.mocked(useCan).mockReturnValue(false);
    open(dieline());
    expect(screen.queryByLabelText('Length (mm)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve for cutting' })).toBeNull();
    expect(button('PDF')).toBeEnabled();
  });
});

describe('a new die line', () => {
  it('sends the request and opens the one box found', () => {
    render(<NewDieline quoteId="q1" />);
    expect(button('Read and draw')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What the customer asked for'), { target: { value: ' Oval box 24 x 15 x 6 cm ' } });
    fireEvent.click(button('Read and draw'));
    const [input, { onSuccess }] = make.mutate.mock.calls[0];
    expect(input).toEqual({ kind: 'request', request: 'Oval box 24 x 15 x 6 cm', file: null, quoteId: 'q1' });
    onSuccess([dieline()]);
    expect(push).toHaveBeenCalledWith('/dielines/d1');
  });

  it('starts from a box when there is no request', () => {
    render(<NewDieline />);
    fireEvent.click(button('Heart box'));
    expect(make.mutate.mock.calls[0][0]).toMatchObject({ kind: 'spec', spec: { footprint: 'heart' } });
  });

  it('shows the finished box for every kind, or its die line where there is no picture', () => {
    render(<NewDieline />);
    for (const { key, label } of DIELINE_EXAMPLES) {
      if (DRAWN_EXAMPLES.has(key)) {
        expect(button(label).querySelector('svg'), `${key} shows nothing`).not.toBeNull();
        continue;
      }
      const src = button(label).querySelector('img')?.getAttribute('src');
      expect(src).toBe(`/dielines/${key}.webp`);
      expect(existsSync(join(process.cwd(), 'public', src!)), `${key} has no picture in public/dielines`).toBe(true);
    }
  });

  it('will not send a file it cannot read', () => {
    render(<NewDieline />);
    fireEvent.change(screen.getByLabelText(/Drawing or photo/), { target: { files: [new File(['x'], 'box.dwg', { type: 'image/vnd.dwg' })] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a PDF, PNG, JPEG or WebP');
    expect(button('Read and draw')).toBeDisabled();
  });
});

describe('die lines on a quote', () => {
  const line = { id: 'l1', type: 'product', description: 'Rigid gift box', templateId: 't1', parameters: { length_mm: 200 } } as QuoteLineItem;
  it('draws a costed line, but only a saved one', () => {
    vi.mocked(useQuoteDielines).mockReturnValue({ data: [] } as never);
    const { rerender } = render(<QuoteDielinesCard quoteId="q1" lines={[line]} />);
    fireEvent.click(button('Rigid gift box'));
    expect(make.mutate.mock.calls[0][0]).toEqual({ kind: 'line', quoteId: 'q1', lineId: 'l1' });
    rerender(<QuoteDielinesCard quoteId="q1" lines={[line]} unsaved />);
    expect(button('Rigid gift box')).toBeDisabled();
  });
  it('stays away when there is nothing to draw', () => {
    vi.mocked(useQuoteDielines).mockReturnValue({ data: [] } as never);
    expect(render(<QuoteDielinesCard quoteId="q1" lines={[{ ...line, templateId: null }]} />).container).toBeEmptyDOMElement();
  });

  describe('taking the material from one', () => {
    const cost = (note: object) => ({ unitCost: 2, totalCost: 200, source: 'COMPUTED' as const, materialCost: 80, dieline: { dielineId: 'd1', number: 'DL-1', used: true, problem: null, redrawnAt: null, estimates: [], ...note } });
    const costing = (over: object = {}) => ({ link: vi.fn(), usePrice: vi.fn(), recosting: new Set<string>(), templatePrices: {}, ...over });
    const show = (over: Partial<QuoteLineItem>, how = costing(), status: DielineDto['status'] = 'DRAFT') => {
      vi.mocked(useQuoteDielines).mockReturnValue({ data: [dieline({ number: 'DL-1', title: 'Gift box', status })] } as never);
      render(<QuoteDielinesCard quoteId="q1" lines={[{ ...line, quantity: 100, unitPrice: 5, ...over }]} currency="AED" costing={how} />);
      return how;
    };
    const choice = () => screen.getByLabelText('Material cost of Rigid gift box');

    it('is a choice on each costed line, and can be undone', () => {
      const how = show({});
      expect(choice()).toHaveValue('');
      fireEvent.change(choice(), { target: { value: 'd1' } });
      expect(how.link).toHaveBeenLastCalledWith('l1', 'd1');
      fireEvent.change(choice(), { target: { value: '' } });
      expect(how.link).toHaveBeenLastCalledWith('l1', null);
    });

    it('is not offered to somebody who may not see cost', () => {
      vi.mocked(useQuoteDielines).mockReturnValue({ data: [dieline()] } as never);
      render(<QuoteDielinesCard quoteId="q1" lines={[line]} />);
      expect(screen.queryByLabelText('Material cost of Rigid gift box')).toBeNull();
    });

    it('says what was measured and which prices are a guess', () => {
      show({ dielineId: 'd1', cost: cost({ estimates: ['Test board'] }) });
      expect(screen.getByText(/Material AED\s80\.00 for 100, measured from DL-1/)).toBeInTheDocument();
      expect(screen.getByText('Estimate')).toBeInTheDocument();
      expect(screen.getByText('Prices no supplier has confirmed: Test board.')).toBeInTheDocument();
    });

    it('says why it still uses the estimate, with a way to put it right', () => {
      show({ dielineId: 'd1', cost: cost({ used: false, problem: 'Greyboard 2 mm: Choose what it is cut from.' }) });
      expect(screen.getByText(/Still the template’s estimate|Still the template's estimate/)).toHaveTextContent('Choose what it is cut from');
      expect(screen.getByRole('link', { name: 'Open DL-1' })).toHaveAttribute('href', '/dielines/d1');
    });

    it('redraws the die line at the line’s size, then costs it again', async () => {
      const how = show({ dielineId: 'd1', cost: cost({ redrawnAt: '260 x 160 x 84 mm outside' }) });
      expect(screen.getByText(/Costed as this line is now, 260 x 160/)).toBeInTheDocument();
      fireEvent.click(button('Redraw it to match'));
      expect(redraw.mutateAsync).toHaveBeenCalledWith({ id: 'd1', quoteId: 'q1', lineId: 'l1' });
      await waitFor(() => expect(how.link).toHaveBeenCalledWith('l1', 'd1'));
    });

    it('asks first when the die line is approved for cutting', () => {
      show({ dielineId: 'd1', cost: cost({ redrawnAt: '260 mm' }) }, costing(), 'APPROVED');
      fireEvent.click(button('Redraw it to match'));
      expect(redraw.mutateAsync).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toHaveTextContent('makes it a draft again');
    });

    it('offers the template’s price at the new cost and leaves the line’s own alone', () => {
      const how = show({ dielineId: 'd1', cost: cost({}) }, costing({ templatePrices: { l1: 3.2 } }));
      expect(how.usePrice).not.toHaveBeenCalled();
      fireEvent.click(button(/Use AED/));
      expect(how.usePrice).toHaveBeenCalledWith('l1', 3.2);
    });
  });
});
