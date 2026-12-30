import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QuoteAiDrawer } from './quote-ai-drawer';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe('QuoteAiDrawer', () => {
  it('lists the lines it left out for having no price, and adds only the priced ones', () => {
    const onApply = vi.fn();
    render(<QuoteAiDrawer open onClose={vi.fn()} onApply={onApply} currentCurrency="AED" canReadDocuments={false} />);
    fireEvent.change(screen.getByLabelText('The job'), {
      target: { value: 'Gift boxes for Larkspur\n- Rigid box: 500 boxes @ AED 4.60\n- Foam insert, 2 cavities: 500 pcs\nNote: Artwork first.\nPayment terms: Net 30.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /read|draft/i }));
    const left = screen.getByRole('status');
    expect(within(left).getByText('Foam insert, 2 cavities: 500 pcs')).toBeDefined();
    expect(within(left).queryAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Add 1 line to the quote/ }));
    expect(onApply.mock.calls[0][0].items.filter((i: { type: string }) => i.type === 'product')).toHaveLength(1);
  });
});
