/**
 * Everything one customer has done with you, on one screen.
 *
 * Customers could be created, listed, searched, sorted and exported, but a row
 * was not clickable and there was no `/customers/[id]` route — so there was no
 * way to open a company and see their quotes, orders, invoices and balance
 * together, which is the reason to have a CRM at all. Contacts had a detail
 * page; the companies you actually sell to did not.
 *
 * Shaped by the API rather than assembled in the browser, so the page does not
 * have to pull every quote and invoice in the tenant and filter them.
 */
export interface CustomerDocumentDto {
  id: string;
  /** `QT-2026-0001`, or null on a draft that has not been numbered yet. */
  number: string | null;
  /**
   * The document's own status; for a quote, `quoteDisplayStatus` (so `ACCEPTED`
   * once the customer accepts), or `REPLACED` once a revision superseded it.
   */
  status: string;
  currency: string;
  amount: number;
  /**
   * Still owed on an invoice after payments, credit notes and refunds; negative
   * when money is owed back to the customer. Absent on documents that cannot be paid.
   */
  outstanding?: number;
  date: string;
}

export interface CustomerOverviewDto {
  customerId: string;
  /**
   * What the totals are in: the currency their live invoices share, else the
   * base currency with each invoice converted at the rate it was booked at.
   */
  currency: string;
  quotes: CustomerDocumentDto[];
  orders: CustomerDocumentDto[];
  invoices: CustomerDocumentDto[];
  totals: {
    /** Quotes sent, and how many of those the customer accepted. */
    quotesSent: number;
    quotesAccepted: number;
    ordersPlaced: number;
    /** Everything invoiced, ever — not the open balance. */
    invoicedTotal: number;
    /**
     * What they owe right now: invoiced less paid, credited and refunded, the
     * same as the receivables ageing. Negative when they are in credit.
     */
    outstandingTotal: number;
    /** Null until something has been ordered. */
    lastOrderedAt: string | null;
  };
}

/**
 * A reusable tool (die, foil block, plate) the customer has already paid for.
 * The quote editor ticks these as owned, so a repeat order is not charged
 * for them again.
 */
export interface CustomerToolingDto {
  toolingId: string;
  name: string;
  /** The accepted quote that charged it, when that quote still exists. */
  quoteId: string | null;
  quoteNumber: string | null;
  createdAt: string;
}
