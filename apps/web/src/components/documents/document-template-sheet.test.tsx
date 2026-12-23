import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DEFAULT_DOCUMENT_TEMPLATE_CONFIG, type UniversalDocumentData } from '@saas/shared';
import { DocumentTemplateSheet } from './document-template-sheet';

const quote = (country?: string): UniversalDocumentData => ({
  type: 'QUOTE',
  number: 'QT-2026-0101',
  status: 'APPROVED',
  issuedAt: new Date('2026-12-01T08:00:00Z'),
  currency: 'AED',
  organization: { name: 'Falcon Boxes FZE', taxId: '100111222300003', country },
  party: { name: 'Harbour Candles LLC' },
  items: [{ description: 'Rigid gift box', quantity: 10, unitPrice: 9, amount: 90 }],
  totals: { total: 90 },
});

describe('DocumentTemplateSheet', () => {
  it("labels a UAE seller's tax number TRN", () => {
    render(<DocumentTemplateSheet data={quote('AE')} config={DEFAULT_DOCUMENT_TEMPLATE_CONFIG} />);
    expect(screen.getByText('TRN: 100111222300003')).toBeDefined();
  });

  it('keeps "Tax ID" elsewhere', () => {
    render(<DocumentTemplateSheet data={quote('GB')} config={DEFAULT_DOCUMENT_TEMPLATE_CONFIG} />);
    expect(screen.getByText('Tax ID: 100111222300003')).toBeDefined();
  });

  it('adds no thank-you note or payment terms the document does not have', () => {
    const { container } = render(
      <DocumentTemplateSheet data={quote('AE')} config={DEFAULT_DOCUMENT_TEMPLATE_CONFIG} />,
    );
    expect(container.textContent).not.toMatch(/Thank you for your business|Payment due within/);
    expect(container.textContent).not.toMatch(/APPROVED/);
  });

  it('shows the credit notes that explain the balance due', () => {
    render(
      <DocumentTemplateSheet
        data={{ ...quote('AE'), type: 'INVOICE', totals: { total: 90, amountPaid: 40, credited: 10, balanceDue: 40 } }}
        config={{
          ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
          totals: { ...DEFAULT_DOCUMENT_TEMPLATE_CONFIG.totals, showAmountPaid: true, showBalanceDue: true },
        }}
      />,
    );
    expect(screen.getByText('Credit Notes:').parentElement?.textContent).toMatch(/-.*10\.00/);
  });
});
