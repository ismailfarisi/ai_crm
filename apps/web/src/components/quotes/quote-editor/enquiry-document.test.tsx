import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { apiUpload } from '@/lib/api/client';
import { EnquiryDocument } from './enquiry-document';

vi.mock('@/lib/api/client', () => ({ apiUpload: vi.fn() }));

it('requires an explicit upload and staff price before previewing a document', async () => {
  const review = vi.fn();
  vi.mocked(apiUpload).mockResolvedValueOnce([{ description: 'Box', quantity: 5, length_mm: 80, price: 410 }]);
  render(<EnquiryDocument currency="AED" onReview={review} />);
  const file = new File(['%PDF-'], 'quote.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByLabelText('RFQ file'), { target: { files: [file] } });
  expect(apiUpload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Read document'));
  const preview = await screen.findByText('Preview document lines');
  expect(apiUpload).toHaveBeenCalledWith('/quotes/read-enquiry', file);
  fireEvent.click(preview);
  expect(review).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Unit price (AED)'), { target: { value: '2.50' } });
  fireEvent.click(preview);
  expect(review).toHaveBeenCalledWith([expect.objectContaining({
    description: 'Box · L 80 mm', quantity: 5, unitPrice: 2.5, subtotal: 12.5,
  })]);
});
