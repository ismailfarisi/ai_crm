import { describe, expect, it } from 'vitest';
import { formatPaymentTerms } from '@saas/shared';
import { paymentTermsFromDays, paymentTermsOptions } from './payment-terms';

describe('paymentTermsFromDays', () => {
  // Only 15, 30 and 60 were mapped; 45 and 90 became "Due on receipt".
  it('keeps any number of days', () => {
    expect(paymentTermsFromDays(45)).toBe('net_45');
    expect(paymentTermsFromDays(90)).toBe('net_90');
    expect(paymentTermsFromDays(30)).toBe('net_30');
    expect(formatPaymentTerms(paymentTermsFromDays(45))).toBe('Net 45 days');
  });

  it('is due on receipt with no days', () => {
    expect(paymentTermsFromDays(0)).toBe('immediate');
    expect(paymentTermsFromDays(null)).toBe('immediate');
    expect(paymentTermsFromDays(undefined)).toBe('immediate');
  });
});

describe('paymentTermsOptions', () => {
  it("adds the quote's own terms when they are not a usual one", () => {
    expect(paymentTermsOptions('net_45').at(-1)).toEqual({ value: 'net_45', label: 'Net 45 days' });
  });

  it('adds nothing for a usual one', () => {
    expect(paymentTermsOptions('net_30').filter((o) => o.value === 'net_30')).toHaveLength(1);
    expect(paymentTermsOptions('').some((o) => o.value === '')).toBe(false);
  });
});
