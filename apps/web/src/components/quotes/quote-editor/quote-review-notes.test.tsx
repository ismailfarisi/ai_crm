import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QuoteReviewNotes } from './quote-review-notes';

describe('QuoteReviewNotes', () => {
  it('shows the notes under a heading', () => {
    render(<QuoteReviewNotes notes={'House rules to check:\n- A mailer box on its own'} />);
    expect(screen.getByRole('region', { name: 'Before you send' })).toBeTruthy();
    expect(screen.getByText(/A mailer box on its own/)).toBeTruthy();
  });
});
