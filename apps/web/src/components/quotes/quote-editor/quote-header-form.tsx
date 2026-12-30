'use client';

import { useId } from 'react';
import { Building2, Mail, Calendar, Coins, CreditCard, Truck } from 'lucide-react';
import type { CustomerDto } from '@saas/shared';
import { CURRENCY_OPTIONS, currencyLabel } from '@saas/shared';
import { formatDate } from './format';
import { paymentTermsFromDays, paymentTermsOptions } from './payment-terms';
import { QuoteCustomerPicker } from './quote-customer-picker';

export interface QuoteHeaderFormData {
  title: string;
  quoteNumber?: string;
  customerId?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  validUntil?: string | null;
  paymentTerms: string;
  /** Prints on the quote; empty prints nothing. */
  leadTime?: string | null;
  currency: string;
}

interface QuoteHeaderFormProps {
  data: QuoteHeaderFormData;
  onChange: (data: Partial<QuoteHeaderFormData>) => void;
  readOnly?: boolean;
  /** The longest lead time any line carries, offered as the quote's. */
  longestLeadDays?: number;
  /** Offers to add a customer who is not in the list yet. */
  canCreateCustomer?: boolean;
}

/** One shared list, so a currency that can be quoted can also be banked. */
const DOCUMENT_CURRENCIES = CURRENCY_OPTIONS.map((currency) => ({
  value: currency.code,
  label: currencyLabel(currency.code),
}));

export function QuoteHeaderForm({
  data,
  onChange,
  readOnly = false,
  longestLeadDays = 0,
  canCreateCustomer = false,
}: QuoteHeaderFormProps) {
  const fieldId = useId();
  const handleCustomerSelect = (customer: CustomerDto | null) => {
    if (!customer) {
      onChange({
        customerId: null,
      });
      return;
    }

    onChange({
      customerId: customer.id,
      customerName: customer.companyName || customer.contactName || '',
      customerEmail: customer.email || '',
      currency: customer.currency || data.currency,
      paymentTerms: paymentTermsFromDays(customer.paymentTermsDays),
    });
  };
  const suggested = `${longestLeadDays} day${longestLeadDays === 1 ? '' : 's'}`;
  const termsOptions = paymentTermsOptions(data.paymentTerms);

  // Convert validUntil (ISO or YYYY-MM-DD) to date input value
  const dateValue = data.validUntil
    ? data.validUntil.includes('T')
      ? data.validUntil.split('T')[0]
      : data.validUntil
    : '';

  return (
    <div className="bg-surface rounded-2xl border border-border/60 p-4 sm:p-6 shadow-[0_2px_10px_rgba(0,0,0,0.015)] space-y-6">
      {/* The title; the number already heads the page */}
      <div className="border-b border-border/60 pb-5">
        <div className="space-y-1.5">
          {readOnly ? (
            <p className="text-base font-semibold text-ink">{data.title || 'Untitled quote'}</p>
          ) : (
            <>
            <label htmlFor={`${fieldId}-title`} className="block text-xs font-medium text-ink">
              Quote title
            </label>
            <input
              id={`${fieldId}-title`}
              type="text"
              value={data.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder="What is this quote for? (e.g. Ramadan gift boxes for Al Noor)"
              className="w-full rounded-xl border border-border-control bg-surface-muted/40 px-3.5 py-2 text-base font-semibold text-ink placeholder:text-ink-subtle focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
              required
            />
            </>
          )}
        </div>
      </div>

      {/* Customer, send-to, expiry, then terms and currency, which need the most room */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
        {/* Customer Selector */}
        <div className="space-y-1.5">
          <label htmlFor={`${fieldId}-customer`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Building2 className="size-3.5 text-ink-subtle" aria-hidden />
            Customer
          </label>
          {readOnly ? (
            <div className="flex min-h-10 items-center text-sm font-medium text-ink">
              {data.customerName || 'No customer set'}
            </div>
          ) : (
            <div className="space-y-2">
              <QuoteCustomerPicker
                inputId={`${fieldId}-customer`}
                customerId={data.customerId}
                customerName={data.customerName}
                onSelect={handleCustomerSelect}
                canCreate={canCreateCustomer}
              />

              {/* For a one-off customer. A linked one is already named above. */}
              {!data.customerId && <input
                type="text"
                placeholder="Or type a customer name"
                aria-label="Customer name, if not in the list"
                value={data.customerName || ''}
                onChange={(e) => onChange({ customerName: e.target.value })}
                className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-3 text-sm text-ink placeholder:text-ink-subtle focus:bg-surface focus:border-brand-ring focus:outline-hidden transition-colors"
              />}
            </div>
          )}
        </div>

        {/* Customer Email */}
        <div className="space-y-1.5">
          <label htmlFor={`${fieldId}-email`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Mail className="size-3.5 text-ink-subtle" aria-hidden />
            Send to
          </label>
          {readOnly ? (
            <div className="flex min-h-10 items-center text-sm text-ink">
              {data.customerEmail || '—'}
            </div>
          ) : (
            <input
              id={`${fieldId}-email`}
              type="email"
              placeholder="buyer@customer.com"
              value={data.customerEmail || ''}
              onChange={(e) => onChange({ customerEmail: e.target.value })}
              className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-3 text-sm text-ink placeholder:text-ink-subtle focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
            />
          )}
        </div>

        {/* Expiration Date */}
        <div className="space-y-1.5">
          <label htmlFor={`${fieldId}-valid`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Calendar className="size-3.5 text-ink-subtle" aria-hidden />
            Valid until
          </label>
          {readOnly ? (
            <div className="flex min-h-10 items-center text-sm text-ink">
              {dateValue ? formatDate(dateValue) : 'No date set'}
            </div>
          ) : (
            <input
              id={`${fieldId}-valid`}
              type="date"
              value={dateValue}
              onChange={(e) => onChange({ validUntil: e.target.value || null })}
              className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-3 text-sm text-ink focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
            />
          )}
        </div>

        {/* Lead time: the customer reads it on the quote, so nothing is assumed. */}
        <div className="space-y-1.5">
          <label htmlFor={`${fieldId}-lead`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Truck className="size-3.5 text-ink-subtle" aria-hidden />
            Lead time
          </label>
          {readOnly ? (
            <div className="flex min-h-10 items-center text-sm text-ink">{data.leadTime || 'Not set'}</div>
          ) : (
            <>
              <input
                id={`${fieldId}-lead`}
                value={data.leadTime ?? ''}
                maxLength={120}
                placeholder="3 weeks after artwork approval"
                onChange={(e) => onChange({ leadTime: e.target.value || null })}
                className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-3 text-sm text-ink focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
              />
              {!data.leadTime && longestLeadDays > 0 && (
                <button
                  type="button"
                  onClick={() => onChange({ leadTime: suggested })}
                  className="text-xs text-brand underline-offset-2 hover:underline"
                >
                  Use {suggested}, the longest on the lines
                </button>
              )}
            </>
          )}
        </div>

        {/* Payment Terms & Currency */}
        <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-2">
          {/* Payment Terms */}
          <div className="space-y-1.5">
            <label htmlFor={`${fieldId}-terms`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
              <CreditCard className="size-3.5 text-ink-subtle" aria-hidden />
              Payment terms
            </label>
            {readOnly ? (
              <div className="flex min-h-10 items-center text-sm text-ink ">
                {termsOptions.find((p) => p.value === data.paymentTerms)?.label ||
                  data.paymentTerms}
              </div>
            ) : (
              <select
                id={`${fieldId}-terms`}
                value={data.paymentTerms}
                onChange={(e) => onChange({ paymentTerms: e.target.value })}
                className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-2.5 text-sm text-ink focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
              >
                {termsOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Currency */}
          <div className="space-y-1.5">
            <label htmlFor={`${fieldId}-currency`} className="flex items-center gap-1.5 text-xs font-medium text-ink">
              <Coins className="size-3.5 text-ink-subtle" aria-hidden />
              Currency
            </label>
            {readOnly ? (
              <div className="flex min-h-10 items-center text-sm font-semibold text-ink ">
                {data.currency}
              </div>
            ) : (
              <select
                id={`${fieldId}-currency`}
                value={data.currency}
                onChange={(e) => onChange({ currency: e.target.value })}
                className="w-full h-10 rounded-xl border border-border-control bg-surface-muted/40 px-2.5 text-sm font-semibold text-ink focus:bg-surface focus:border-brand-ring focus:ring-1 focus:ring-brand-ring focus:outline-hidden transition-colors"
              >
                {DOCUMENT_CURRENCIES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
