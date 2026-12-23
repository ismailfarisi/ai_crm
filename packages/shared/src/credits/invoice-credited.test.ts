import { describe, expect, it } from 'vitest';
import { invoiceBalanceDue, invoiceCredited } from './credit-notes';

describe('invoiceCredited', () => {
  it('is the figure that takes total less paid down to the balance due', () => {
    const invoice = { amount: '4908.75', paidAmount: '2000.00', creditedAmount: '198.18', refundedAmount: '100.00' };
    expect(invoiceCredited(invoice)).toBe(98.18);
    expect(4908.75 - 2000 - invoiceCredited(invoice)).toBeCloseTo(invoiceBalanceDue(invoice), 2);
  });

  it('is nothing on an invoice with no credit note', () => {
    expect(invoiceCredited({ creditedAmount: null })).toBe(0);
  });
});
