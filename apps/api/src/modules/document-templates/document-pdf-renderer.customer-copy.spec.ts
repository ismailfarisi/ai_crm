import {
  DEFAULT_DOCUMENT_TEMPLATE_CONFIG,
  type UniversalDocumentData,
} from '@saas/shared';
import { DocumentPdfRendererService } from './document-pdf-renderer.service';
import { extractPdfText } from './pdf/pdf-text.testing';

/**
 * What a customer reads on the printed copy: no internal workflow, the UAE's
 * own wording, and figures that never break across lines.
 */
describe('DocumentPdfRendererService customer copies', () => {
  const renderer = new DocumentPdfRendererService();
  const text = async (doc: UniversalDocumentData) =>
    extractPdfText(
      await renderer.render(doc, DEFAULT_DOCUMENT_TEMPLATE_CONFIG),
    );

  const uaeQuote: UniversalDocumentData = {
    type: 'QUOTE',
    number: 'QT-2026-0101',
    status: 'APPROVED',
    issuedAt: new Date('2026-12-01T08:00:00Z'),
    validUntil: new Date('2026-12-16T08:00:00Z'),
    currency: 'AED',
    organization: {
      name: 'Falcon Boxes FZE',
      address: 'Unit 4, Industrial Area 13, Sharjah, AE',
      taxId: '100111222300003',
      country: 'AE',
    },
    party: {
      name: 'Harbour Candles LLC',
      address: 'Office 12, Trade Tower\nDubai',
      taxId: '100444555600003',
    },
    items: [
      {
        description: 'Rigid gift box (200 × 150 × 80mm, matt)',
        quantity: 1000,
        unitPrice: 11364.5,
        taxRate: 5,
        discount: 0,
        amount: 11364500,
      },
    ],
    totals: {
      subtotal: 11364500,
      taxes: [{ rate: 5, label: 'VAT', amount: 568225 }],
      total: 11932725,
    },
  };

  it('never prints internal workflow status on a quote', async () => {
    for (const status of ['DRAFT', 'AWAITING_APPROVAL', 'APPROVED']) {
      const printed = await text({ ...uaeQuote, status });
      expect(printed).not.toMatch(/APPROVED|AWAITING|DRAFT/);
    }
  });

  it('keeps the PAID stamp on an invoice but drops ISSUED', async () => {
    const invoice: UniversalDocumentData = {
      ...uaeQuote,
      type: 'INVOICE',
      number: 'INV-2026-0101',
      validUntil: undefined,
    };
    expect(await text({ ...invoice, status: 'ISSUED' })).not.toMatch(/ISSUED/);
    expect(await text({ ...invoice, status: 'PAID' })).toMatch(/PAID/);
  });

  it('calls a UAE seller tax number TRN, for both parties, and its invoice a tax invoice', async () => {
    const printed = await text({
      ...uaeQuote,
      type: 'INVOICE',
      status: 'ISSUED',
    });
    expect(printed).toContain('TRN: 100111222300003');
    expect(printed).toContain('TRN: 100444555600003');
    expect(printed).not.toContain('Tax ID');
    expect(printed).toContain('TAX INVOICE');
  });

  it('shows the credit notes that explain the balance due', async () => {
    const invoice = (credited?: number) =>
      text({
        ...uaeQuote,
        type: 'INVOICE',
        status: 'PARTIALLY_PAID',
        totals: {
          subtotal: 4675,
          total: 4908.75,
          amountPaid: 2000,
          credited,
          balanceDue: 2810.57,
        },
      });
    expect(await invoice(98.18)).toMatch(/Credit Notes:\s*-\s?AED\s?98\.18/);
    expect(await invoice(0)).not.toContain('Credit Notes');
  });

  it('keeps "Tax ID" and the plain title outside the UAE', async () => {
    const printed = await text({
      ...uaeQuote,
      type: 'INVOICE',
      organization: { ...uaeQuote.organization, country: 'GB' },
    });
    expect(printed).toContain('Tax ID: 100111222300003');
    expect(printed).not.toContain('TAX INVOICE');
  });

  it('prints each money figure whole on one line', async () => {
    const printed = await text(uaeQuote);
    expect(printed).toMatch(/AED\s?11,364\.50/);
    expect(printed).toMatch(/AED\s?11,364,500\.00/);
  });

  it('adds no notes or payment terms the quote does not have', async () => {
    const printed = await text(uaeQuote);
    expect(printed).not.toContain('Thank you for your business');
    expect(printed).not.toContain('Payment Terms');
    expect(printed).not.toContain('Notes:');
  });

  it('prints the quote terms it is given', async () => {
    const printed = await text({
      ...uaeQuote,
      notes: 'Payment: 50% advance, balance on delivery.',
    });
    expect(printed).toContain('Payment: 50% advance, balance on delivery.');
  });

  describe('packing slip', () => {
    const slip: UniversalDocumentData = {
      type: 'DELIVERY_NOTE',
      number: 'DN-2026-0009',
      status: 'DISPATCHED',
      issuedAt: new Date('2026-12-05T08:00:00Z'),
      currency: 'AED',
      organization: uaeQuote.organization,
      party: {
        name: 'Harbour Candles LLC',
        address: 'Office 12, Trade Tower, Dubai',
      },
      secondaryParty: {
        label: 'Ship To',
        name: 'Harbour Candles LLC',
        address: 'Warehouse 9, Jebel Ali',
      },
      items: [{ description: 'Rigid gift box (Units)', quantity: 1950 }],
      totals: { total: 0 },
      notes: 'Order: SO-2026-0004',
    };

    it('bills to the customer and ships to the delivery address, once each', async () => {
      const printed = await text(slip);
      expect(printed.match(/SHIP TO/g)).toHaveLength(1);
      expect(printed.match(/BILL TO/g)).toHaveLength(1);
      expect(printed).toContain('Office 12, Trade Tower, Dubai');
      expect(printed).toContain('Warehouse 9, Jebel Ali');
    });

    it('carries no prices, totals or payment terms', async () => {
      const printed = await text(slip);
      expect(printed).not.toMatch(
        /Total|\$|Payment Terms|DISPATCHED|UNIT PRICE|AMOUNT|TAX %/,
      );
    });

    it('ends with a received-by, signature and date block', async () => {
      const printed = await text(slip);
      expect(printed).toContain('Goods received in good order and condition.');
      expect(printed).toMatch(/Received by \(name\)\s*Signature\s*Date/);
    });
  });

  describe('statement of account', () => {
    const statement: UniversalDocumentData = {
      type: 'STATEMENT',
      number: 'STM-HARBOUR-20260930',
      status: 'ISSUED',
      issuedAt: new Date('2026-09-30T12:00:00Z'),
      currency: 'AED',
      organization: uaeQuote.organization,
      party: { name: 'Harbour Candles LLC' },
      items: [],
      statementLines: [
        {
          date: new Date('2026-09-10T11:00:00Z'),
          document: 'Invoice INV-2026-0001',
          reference: 'Deposit · Due 10 Oct 2026',
          debit: 11932.73,
          balance: 12932.73,
        },
        {
          date: new Date('2026-09-10T05:00:00Z'),
          document: 'Payment received',
          reference: 'TT-1 · INV-2026-0001',
          credit: 11932.73,
          balance: 1000,
        },
      ],
      totals: { total: 1000, balanceDue: 1000 },
      statementSummary: {
        openingBalance: 1000,
        closingBalance: 1000,
        periodFrom: new Date('2026-09-01T12:00:00Z'),
        periodTo: new Date('2026-09-30T12:00:00Z'),
        aging: { current: 1000, days30: 0, days60: 0, days90Plus: 0 },
      },
    };

    it('prints its own ledger with dates and a running balance', async () => {
      const printed = await text(statement);
      expect(printed).toMatch(
        /DATE\s*DOCUMENT\s*REFERENCE\s*DEBIT \(AED\)\s*CREDIT \(AED\)\s*BALANCE \(AED\)/,
      );
      expect(printed).not.toMatch(/QTY|UNIT PRICE|DISC %|TAX %|ITEM/);
      expect(printed).not.toContain('ISSUED');
      // The title fits on one line.
      expect(printed).toContain('STATEMENT OF ACCOUNT');
      const lines = printed.split('\n');
      const row = (needle: string) =>
        lines.find((line) => line.includes(needle)) ?? '';
      expect(row('Opening balance')).toMatch(/1 Sept 2026.*1,000\.00/);
      expect(row('Invoice INV-2026-0001')).toMatch(
        /10 Sept 2026\s*Invoice INV-2026-0001\s*Deposit · Due 10 Oct 2026\s*11,932\.73\s*12,932\.73/,
      );
      expect(row('Payment received')).toMatch(/11,932\.73\s*1,000\.00/);
      expect(row('CLOSING BALANCE')).toMatch(/30 Sept 2026.*1,000\.00/);
      // The invoice before the payment it was paid by.
      expect(printed.indexOf('Invoice INV-2026-0001')).toBeLessThan(
        printed.indexOf('Payment received'),
      );
    });
  });
});
