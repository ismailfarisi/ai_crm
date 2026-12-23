import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CreateQuoteModal } from './create-quote-modal';

vi.mock('@/hooks/use-organization', () => ({
  useOrganization: () => ({ data: { name: 'Test Org', baseCurrency: 'AED' }, isLoading: false }),
}));

describe('CreateQuoteModal', () => {
  // It sent no currency, and the API filled in USD.
  it("creates the quote in the organisation's base currency", async () => {
    const onSubmit = vi.fn(async () => undefined);
    render(<CreateQuoteModal open onClose={() => undefined} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /manual entry/i }));
    fireEvent.change(screen.getByLabelText(/quote title/i), { target: { value: 'Gift boxes' } });
    fireEvent.change(screen.getByPlaceholderText('Unit Price'), { target: { value: '12' } });

    expect(screen.queryByText(/\$/)).toBeNull();
    fireEvent.submit(document.getElementById('create-quote-form')!);

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: 'HUMAN', currency: 'AED', title: 'Gift boxes' }),
    );
  });
});
