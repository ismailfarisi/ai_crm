import { describe, it, expect } from 'vitest';
import {
  calculateInvoiceDueDate,
  normalisePaymentTerms,
  calculateQuoteTotals,
  formatPaymentTerms,
  invoiceOverdueCutoff,
  isInvoiceOverdue,
  isQuoteValidityPast,
  quoteValidityEndsAt,
  QUOTE_STATUS_LABELS,
  quoteDisplayStatus,
  QuoteLineItem,
  quoteLineSubtotal,
  withLineSubtotals,
} from './types';
import { agingBucket } from '../payables/matching';
import { formatDisplayDate } from '../platform/dates';

describe('quoteDisplayStatus: sent', () => {
  it('tells an approved quote that went out from one that did not', () => {
    const approved = { status: 'APPROVED' as const, acceptedAt: null };
    expect(quoteDisplayStatus({ ...approved, acceptanceExpiresAt: null })).toBe('APPROVED');
    expect(quoteDisplayStatus({ ...approved, acceptanceExpiresAt: '2027-01-01T00:00:00Z' })).toBe('SENT');
    expect(quoteDisplayStatus({ status: 'APPROVED', acceptedAt: '2026-12-01', acceptanceExpiresAt: '2027-01-01' })).toBe('ACCEPTED');
    // A link left from an earlier round says nothing about a quote back in draft.
    expect(quoteDisplayStatus({ status: 'DRAFT', acceptedAt: null, acceptanceExpiresAt: '2027-01-01' })).toBe('DRAFT');
    expect(QUOTE_STATUS_LABELS.SENT).toBe('Sent');
  });
});

describe('calculateQuoteTotals', () => {
  it('correctly calculates untaxed subtotal, discounts, taxes, and total amount', () => {
    const items: QuoteLineItem[] = [
      {
        id: '1',
        type: 'section',
        description: 'Software Licenses',
      },
      {
        id: '2',
        type: 'product',
        description: 'Cloud License',
        quantity: 10,
        uom: 'Licenses',
        unitPrice: 100,
        discount: 10, // 10% discount -> $90 unit total -> $900 line total
        taxRate: 10, // 10% tax -> $90 tax
      },
      {
        id: '3',
        type: 'product',
        description: 'Setup Fee',
        quantity: 1,
        uom: 'Units',
        unitPrice: 500,
        discount: 0,
        taxRate: 0,
      },
      {
        id: '4',
        type: 'note',
        description: 'Includes 1 year maintenance',
      },
    ];

    const totals = calculateQuoteTotals(items);
    expect(totals.subtotalAmount).toBe(1400); // 900 + 500
    expect(totals.discountAmount).toBe(100); // 1000 - 900
    expect(totals.taxAmount).toBe(90); // 90 on 900
    expect(totals.totalAmount).toBe(1490); // 1400 + 90
  });

  it('handles empty items array gracefully', () => {
    const totals = calculateQuoteTotals([]);
    expect(totals.subtotalAmount).toBe(0);
    expect(totals.discountAmount).toBe(0);
    expect(totals.taxAmount).toBe(0);
    expect(totals.totalAmount).toBe(0);
  });

  it('handles rounding to 2 decimal places accurately', () => {
    const items: QuoteLineItem[] = [
      {
        id: '1',
        type: 'product',
        description: 'Item with fractional cents',
        quantity: 3,
        unitPrice: 19.99,
        discount: 15, // 3 * 19.99 = 59.97, discount 15% = 8.9955 -> subtotal = 50.9745
        taxRate: 8.25, // 50.9745 * 0.0825 = 4.20539625
      },
    ];

    const totals = calculateQuoteTotals(items);
    expect(totals.subtotalAmount).toBe(50.97);
    expect(totals.discountAmount).toBe(9.0);
    expect(totals.taxAmount).toBe(4.21);
    expect(totals.totalAmount).toBe(55.18);
  });

  it('ignores sections and notes in calculations', () => {
    const items: QuoteLineItem[] = [
      { id: '1', type: 'section', description: 'Section Title' },
      { id: '2', type: 'note', description: 'Terms and notes' },
    ];

    const totals = calculateQuoteTotals(items);
    expect(totals.subtotalAmount).toBe(0);
    expect(totals.discountAmount).toBe(0);
    expect(totals.taxAmount).toBe(0);
    expect(totals.totalAmount).toBe(0);
  });
});

describe('calculateQuoteTotals: the document adds up', () => {
  const c = (n: number) => Math.round(n * 100);

  it('ignores a subtotal the caller sent', () => {
    const line: QuoteLineItem = {
      id: '1', type: 'product', description: 'Sign', quantity: 10, unitPrice: 1000, discount: 20, taxRate: 5,
    };
    const totals = calculateQuoteTotals([line]);
    expect(calculateQuoteTotals([{ ...line, subtotal: 1 }])).toEqual(totals);
    expect(totals).toMatchObject({ subtotalAmount: 8000, discountAmount: 2000, taxAmount: 400, totalAmount: 8400 });
  });

  it('counts a line saved without a type as a product line', () => {
    const line = { id: '1', description: 'Sign', quantity: 2, unitPrice: 50, taxRate: 5 } as QuoteLineItem;
    expect(calculateQuoteTotals([line])).toMatchObject({ subtotalAmount: 100, taxAmount: 5, totalAmount: 105 });
  });

  it('makes the subtotal the sum of the lines as they print', () => {
    // Each line is 94.9905 after discount: 94.99 printed three times is
    // 284.97, where the unrounded sum would print 284.98.
    const items: QuoteLineItem[] = [1, 2, 3].map((n) => ({
      id: String(n), type: 'product', description: 'Panel', quantity: 1, unitPrice: 99.99, discount: 5, taxRate: 5,
    }));
    const totals = calculateQuoteTotals(items);
    expect(c(totals.subtotalAmount)).toBe(items.reduce((s, item) => s + c(quoteLineSubtotal(item)), 0));
    expect(totals.subtotalAmount).toBe(284.97);
  });

  it('makes subtotal + tax the total, where rounding each separately is a cent out', () => {
    // Net 0.094 and tax 0.0047 round to 0.09 and 0.00; their sum rounds to 0.10.
    const totals = calculateQuoteTotals([
      { id: '1', type: 'product', description: 'Washer', quantity: 1, unitPrice: 0.094, taxRate: 5 },
    ]);
    expect(c(totals.subtotalAmount) + c(totals.taxAmount)).toBe(c(totals.totalAmount));

    for (let i = 1; i <= 500; i++) {
      const t = calculateQuoteTotals([
        { id: 'a', type: 'product', description: 'A', quantity: i % 9 + 0.5, unitPrice: i * 1.37, discount: i % 4 ? 7.5 : 0, taxRate: 5 },
        { id: 'b', type: 'product', description: 'B', quantity: 3, unitPrice: 33.33 + i / 7, discount: 12.5, taxRate: i % 2 ? 5 : 0 },
      ]);
      expect(c(t.subtotalAmount) + c(t.taxAmount)).toBe(c(t.totalAmount));
      expect(t.discountAmount).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('withLineSubtotals', () => {
  it('derives each priced line from its quantity, price and discount', () => {
    const [missing, wrong, untyped, section] = withLineSubtotals([
      { id: '1', type: 'product', description: 'No subtotal sent', quantity: 10, unitPrice: 1000, discount: 20 },
      { id: '2', type: 'product', description: 'Wrong subtotal sent', quantity: 3, unitPrice: 19.99, discount: 15, subtotal: 9999 },
      { id: '3', description: 'No type sent', quantity: 2, unitPrice: 50 } as QuoteLineItem,
      { id: '4', type: 'section', description: 'Heading' },
    ]);
    expect(missing.subtotal).toBe(8000);
    expect(wrong.subtotal).toBe(50.97);
    expect(untyped).toMatchObject({ type: 'product', subtotal: 100 });
    expect(section).toEqual({ id: '4', type: 'section', description: 'Heading' });
  });

  it('survives a missing list and missing figures', () => {
    expect(withLineSubtotals(null)).toEqual([]);
    expect(withLineSubtotals([{ id: '1', type: 'product', description: 'Blank' }])[0].subtotal).toBe(0);
  });
});

describe('formatPaymentTerms', () => {
  it('turns the stored codes into words a customer can read', () => {
    expect(formatPaymentTerms('net_30')).toBe('Net 30 days');
    expect(formatPaymentTerms('net_15')).toBe('Net 15 days');
    expect(formatPaymentTerms('immediate')).toBe('Due on receipt');
    expect(formatPaymentTerms('end_of_month')).toBe('End of month');
  });

  it('prints free text as it was typed', () => {
    expect(formatPaymentTerms('50% advance, balance on delivery')).toBe('50% advance, balance on delivery');
  });
});

describe('isInvoiceOverdue', () => {
  const open = (dueDate: string | null) => ({ dueDate, status: 'ISSUED' as const });

  it('is not overdue on its due day, even when due on receipt', () => {
    const issued = '2026-11-24T09:15:00.000Z';
    expect(isInvoiceOverdue(open(issued), new Date('2026-11-24T09:16:00.000Z'))).toBe(false);
    // 23:59:59 in Dubai, the last second of the due day.
    expect(isInvoiceOverdue(open(issued), new Date('2026-11-24T19:59:59.000Z'))).toBe(false);
    expect(isInvoiceOverdue(open(issued), new Date('2026-11-24T20:00:00.000Z'))).toBe(true);
  });

  it('reads a date-only due date as that UAE day', () => {
    expect(isInvoiceOverdue(open('2026-11-24'), new Date('2026-11-24T19:59:00Z'))).toBe(false);
    expect(isInvoiceOverdue(open('2026-11-24'), new Date('2026-11-24T20:00:00Z'))).toBe(true);
  });

  it('is overdue once the due day has ended', () => {
    expect(isInvoiceOverdue(open('2026-11-24T09:15:00.000Z'), new Date('2026-11-25T00:00:00.000Z'))).toBe(true);
  });

  it('agrees with the ageing buckets on every hour around midnight', () => {
    const due = '2026-11-24T22:30:00.000Z';
    for (const now of ['2026-11-24T23:00:00Z', '2026-11-25T00:00:00Z', '2026-11-25T01:00:00Z']) {
      const asOf = new Date(now);
      expect(isInvoiceOverdue(open(due), asOf)).toBe(agingBucket(due, asOf) !== 'CURRENT');
    }
  });

  it('is never overdue when paid, voided or without a due date', () => {
    const later = new Date('2027-01-01T00:00:00Z');
    expect(isInvoiceOverdue({ dueDate: '2026-11-01', status: 'PAID' }, later)).toBe(false);
    expect(isInvoiceOverdue({ dueDate: '2026-11-01', status: 'CANCELLED' }, later)).toBe(false);
    expect(isInvoiceOverdue(open(null), later)).toBe(false);
  });

  it('cuts off at midnight UAE time', () => {
    expect(invoiceOverdueCutoff(new Date('2026-11-25T19:59:00Z')).toISOString()).toBe('2026-11-24T20:00:00.000Z');
    expect(invoiceOverdueCutoff(new Date('2026-11-25T20:00:00Z')).toISOString()).toBe('2026-11-25T20:00:00.000Z');
  });
});

describe('quoteDisplayStatus', () => {
  it('shows an approved quote the customer accepted as accepted', () => {
    expect(quoteDisplayStatus({ status: 'APPROVED', acceptedAt: '2026-11-24T10:00:00Z' })).toBe('ACCEPTED');
    expect(QUOTE_STATUS_LABELS[quoteDisplayStatus({ status: 'APPROVED', acceptedAt: new Date() })]).toBe('Accepted');
  });

  it('leaves every other quote at its own status', () => {
    expect(quoteDisplayStatus({ status: 'APPROVED', acceptedAt: null })).toBe('APPROVED');
    expect(quoteDisplayStatus({ status: 'DRAFT' })).toBe('DRAFT');
    expect(quoteDisplayStatus({ status: 'REJECTED', acceptedAt: null })).toBe('REJECTED');
  });
});

describe('calculateInvoiceDueDate', () => {
  // 1 Dec 01:00 in Dubai is still 30 Nov in UTC, the server's clock.
  const earlyDubaiMorning = new Date('2026-11-30T21:00:00.000Z');

  it('ends the month on the UAE calendar, not the server clock', () => {
    const due = calculateInvoiceDueDate(earlyDubaiMorning, 'end_of_month')!;
    expect(due.toISOString()).toBe('2026-12-31T19:59:59.999Z');
    expect(isInvoiceOverdue({ dueDate: due.toISOString(), status: 'ISSUED' }, earlyDubaiMorning)).toBe(false);
    expect(isInvoiceOverdue({ dueDate: due.toISOString(), status: 'ISSUED' }, new Date('2026-12-31T19:59:00Z'))).toBe(false);
    expect(isInvoiceOverdue({ dueDate: due.toISOString(), status: 'ISSUED' }, new Date('2026-12-31T20:00:00Z'))).toBe(true);
  });

  it('counts net days from the UAE issue day', () => {
    expect(calculateInvoiceDueDate(earlyDubaiMorning, 'net_30')!.toISOString()).toBe('2026-12-31T19:59:59.999Z');
    // 23:30 on 30 Nov in Dubai: day 30 after it is 30 Dec.
    expect(calculateInvoiceDueDate(new Date('2026-11-30T19:30:00Z'), 'net_30')!.toISOString()).toBe(
      '2026-12-30T19:59:59.999Z',
    );
  });

  it('is due on the day of issue when due on receipt, and has no date for free text', () => {
    expect(calculateInvoiceDueDate(earlyDubaiMorning, 'immediate')!.toISOString()).toBe(earlyDubaiMorning.toISOString());
    expect(calculateInvoiceDueDate(earlyDubaiMorning, 'when the job is done')).toBeNull();
  });
});

describe('normalisePaymentTerms', () => {
  it('reads the ways people write the stored codes', () => {
    for (const [typed, code] of [
      ['Net 30', 'net_30'], ['net-45 days', 'net_45'], ['NET30', 'net_30'], ['30 days', 'net_30'], ['net_60', 'net_60'],
      ['Due on receipt', 'immediate'], ['immediate', 'immediate'], ['net 0', 'immediate'],
      ['End of month', 'end_of_month'], ['EOM', 'end_of_month'],
    ]) {
      expect(normalisePaymentTerms(typed), typed).toBe(code);
    }
  });

  it('returns null for terms that give no due date', () => {
    for (const typed of ['when the job is done', '', '50% now, 30 days for the rest', 'net_9999']) {
      expect(normalisePaymentTerms(typed), typed).toBeNull();
    }
  });

  it('gives an invoice with loosely written terms its due date', () => {
    const issued = new Date('2026-12-01T08:00:00Z');
    expect(calculateInvoiceDueDate(issued, 'Net 30')).toEqual(calculateInvoiceDueDate(issued, 'net_30'));
  });
});

describe('quoteValidityEndsAt', () => {
  it('keeps a quote open until the end of its last day in Dubai', () => {
    // A date picked as 31 Dec is stored as UTC midnight, 04:00 in Dubai.
    for (const validUntil of ['2026-12-31', '2026-12-31T00:00:00.000Z', new Date('2026-12-31T00:00:00Z')]) {
      expect(quoteValidityEndsAt(validUntil).toISOString()).toBe('2026-12-31T19:59:59.999Z');
      expect(isQuoteValidityPast(validUntil, new Date('2026-12-31T05:00:00Z'))).toBe(false);
      expect(isQuoteValidityPast(validUntil, new Date('2026-12-31T19:59:59Z'))).toBe(false);
      expect(isQuoteValidityPast(validUntil, new Date('2026-12-31T20:00:00Z'))).toBe(true);
    }
    expect(isQuoteValidityPast(null)).toBe(false);
  });

  it('still prints as the day the quote is valid until', () => {
    expect(formatDisplayDate(quoteValidityEndsAt('2026-12-31'))).toBe('31 Dec 2026');
  });
});
