import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PublicQuoteDto } from '@saas/shared';
import { PublicQuoteView } from './public-quote-view';

// Asserted rather than annotated so fields other quote-link work adds to
// PublicQuoteDto do not break this fixture.
const quote = (overrides: Partial<PublicQuoteDto> = {}): PublicQuoteDto =>
  ({
    language: 'en',
    organizationName: 'Meridian Packaging',
    seller: {
      legalName: null,
      legalNameAr: 'ميريديان للتغليف',
      taxId: '100234567800003',
      registrationNumber: null,
      email: null,
      phone: null,
      website: null,
      addressLines: ['Al Quoz 3, Dubai'],
      addressAr: 'القوز 3، دبي',
      documentFooter: null,
      logoUrl: null,
    },
    quoteNumber: 'Q-2026-0107',
    title: 'Gift boxes',
    customerName: 'Al Noor Sweets',
    customerNameAr: 'حلويات النور',
    currency: 'AED',
    validUntil: null,
    paymentTerms: 'NET_30',
    termsAndConditions: null,
    items: [
      {
        description: 'Rigid gift box',
        descriptionAr: 'صندوق هدايا صلب',
        quantity: 500,
        uom: 'pcs',
        unitPrice: 12.5,
        discount: 0,
        taxRate: 5,
        subtotal: 6250,
      },
    ],
    subtotalAmount: 6250,
    discountAmount: 0,
    taxAmount: 312.5,
    totalAmount: 6562.5,
    billingSchedule: [{ label: 'On acceptance', percent: 100, totalAmount: 6562.5 }],
    acceptedAt: null,
    acceptedByName: null,
    customerResponse: null,
    proofs: [],
    proofRequired: false,
    proofBlocksAcceptance: false,
    ...overrides,
  }) as PublicQuoteDto;

const serve = (body: PublicQuoteDto) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );

afterEach(() => vi.unstubAllGlobals());

describe('PublicQuoteView', () => {
  // It used the browser's locale: 6.562,50 on the page, 6,562.50 on the PDF.
  it('writes money as the app and the PDF do, whatever the browser locale, in Arabic too', async () => {
    const german = vi
      .spyOn(Number.prototype, 'toLocaleString')
      .mockImplementation(function (this: number, locales, options) {
        return new Intl.NumberFormat(locales ?? 'de-DE', options).format(this);
      });
    try {
      serve(quote({ language: 'ar' }));
      render(<PublicQuoteView token="t" />);
      expect((await screen.findAllByText('AED 6,562.50')).length).toBeGreaterThan(0);
      expect(screen.queryByText(/6\.562,50/)).not.toBeInTheDocument();
    } finally {
      german.mockRestore();
    }
  });

  it('shows an English quote left to right without Arabic', async () => {
    serve(quote());
    render(<PublicQuoteView token="t" />);
    expect(await screen.findByText('Rigid gift box')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'ltr');
    expect(screen.queryByText('صندوق هدايا صلب')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept quote' })).toBeInTheDocument();
  });

  it('shows an Arabic quote right to left in Arabic', async () => {
    serve(quote({ language: 'ar' }));
    render(<PublicQuoteView token="t" />);
    expect(await screen.findByText('صندوق هدايا صلب')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'rtl');
    expect(screen.queryByText('Rigid gift box')).not.toBeInTheDocument();
    expect(screen.getByText('ميريديان للتغليف')).toBeInTheDocument();
    expect(screen.getByText('الإجمالي')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'قبول عرض السعر' })).toBeInTheDocument();
  });

  it('shows both languages on a bilingual quote', async () => {
    serve(quote({ language: 'bilingual' }));
    render(<PublicQuoteView token="t" />);
    expect(await screen.findByText('Rigid gift box')).toBeInTheDocument();
    expect(screen.getByText('صندوق هدايا صلب')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('Total / الإجمالي')).toBeInTheDocument();
  });

  it('says when payment is due, which the acceptance binds the customer to', async () => {
    serve(quote());
    render(<PublicQuoteView token="t" />);
    expect(await screen.findByText('Payment terms')).toBeDefined();
    expect(screen.getByText('Net 30 days')).toBeDefined();
  });
});
