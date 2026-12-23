import { formatPaymentTerms, paymentTermsFromDays } from '@saas/shared';

export const PAYMENT_TERMS_OPTIONS = [
  { value: 'immediate', label: 'Due on receipt' },
  { value: 'net_15', label: 'Net 15 days' },
  { value: 'net_30', label: 'Net 30 days' },
  { value: 'net_60', label: 'Net 60 days' },
  { value: 'end_of_month', label: 'End of the month' },
];

/**
 * A customer's agreed terms as a quote's `paymentTerms`. Shared with the API,
 * which fills a new quote's terms from the customer the same way.
 */
export { paymentTermsFromDays };

/** The usual terms, plus the quote's own when it is not one of them, so the select can show it. */
export function paymentTermsOptions(current: string | null | undefined) {
  if (!current || PAYMENT_TERMS_OPTIONS.some((option) => option.value === current)) {
    return PAYMENT_TERMS_OPTIONS;
  }
  return [...PAYMENT_TERMS_OPTIONS, { value: current, label: formatPaymentTerms(current) }];
}
