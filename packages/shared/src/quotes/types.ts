import type { BillingStage } from '../orders/billing';
import { documentTaxLines, type DocumentTaxLine } from '../tax/tax';
import { addCalendarDays, documentDay, endOfDocumentDate, startOfDocumentDay } from '../platform/dates';
import type { LineOperations } from '../costing/operations';
import type { QuickCostInput } from '../costing/quick';
import type { DielineCostNote } from '../costing/types';

export type QuoteLineItemType = 'product' | 'section' | 'note';

export type QuoteStatus = 'DRAFT' | 'AWAITING_APPROVAL' | 'APPROVED' | 'REJECTED';

/**
 * The state a person sees. A quote the customer has accepted keeps
 * `status = 'APPROVED'` (the quote workflow, acceptance links and order
 * creation all read that), so "accepted" is worked out from `acceptedAt`, and
 * "sent" from the acceptance link: issuing one, by email, WhatsApp or copy, is
 * how a quote goes out, and it always sets `acceptanceExpiresAt`.
 * Every screen, filter and export shows this rather than the raw status.
 */
export type QuoteDisplayStatus = QuoteStatus | 'SENT' | 'ACCEPTED';

export const QUOTE_DISPLAY_STATUSES: readonly QuoteDisplayStatus[] = [
  'DRAFT',
  'AWAITING_APPROVAL',
  'APPROVED',
  'SENT',
  'ACCEPTED',
  'REJECTED',
];

export const QUOTE_STATUS_LABELS: Record<QuoteDisplayStatus, string> = {
  DRAFT: 'Draft',
  AWAITING_APPROVAL: 'Awaiting approval',
  APPROVED: 'Approved',
  SENT: 'Sent',
  ACCEPTED: 'Accepted',
  REJECTED: 'Rejected',
};

export function quoteDisplayStatus(quote: {
  /** A `QuoteStatus`; typed loosely so the API's enum can be passed as it is. */
  status: string;
  acceptedAt?: string | Date | null;
  /** When the acceptance link expires; null until the quote has been sent. */
  acceptanceExpiresAt?: string | Date | null;
}): QuoteDisplayStatus {
  if (quote.status === 'APPROVED') {
    if (quote.acceptedAt) return 'ACCEPTED';
    if (quote.acceptanceExpiresAt) return 'SENT';
  }
  return quote.status as QuoteStatus;
}
export type QuoteCreatedBy = 'AI' | 'HUMAN';

/**
 * Where a line's cost came from.
 * - `STANDARD` — copied from a catalog item's standing cost.
 * - `COMPUTED` — produced by the costing engine from a product template.
 * - `QUICK`    — a typed line's quick costing: materials and hours at catalog
 *                rates, plus bought-in amounts a person typed.
 * - `MANUAL`   — typed by hand. Unverified, and margin reporting says so.
 */
export type QuoteLineCostSource = 'STANDARD' | 'COMPUTED' | 'QUICK' | 'MANUAL';

/**
 * Cost snapshot for one line, taken when the line was added.
 *
 * Kept as a single nested object on purpose: stripping cost from a response
 * for an actor without `quote:view_cost` is then one `delete line.cost`
 * rather than six field deletions that someone will eventually forget.
 */
export interface QuoteLineCostSnapshot {
  unitCost: number;
  totalCost: number;
  source: QuoteLineCostSource;
  materialCost?: number;
  machineCost?: number;
  laborCost?: number;
  toolingCost?: number;
  overheadCost?: number;
  /** Quick costing only: what is bought in for the job, as typed. */
  boughtInCost?: number;
  /** Set when the material was to be measured from a die line: whether it was, and what is still a guess. */
  dieline?: DielineCostNote;
}

export interface QuoteLineItem {
  id: string;
  type: QuoteLineItemType;
  description: string;
  /** Printed under or instead of `description` on Arabic and bilingual documents. */
  descriptionAr?: string | null;
  quantity?: number;
  uom?: string; // Units, Hours, Days, Licenses, Months, etc.
  unitPrice?: number;
  discount?: number; // 0 - 100 percentage
  taxRate?: number; // 0, 5, 10, 20 etc. percentage
  /**
   * Set by the server from the tax rules when any exist. `taxRate` still holds
   * the percentage, so totals are computed exactly as before.
   */
  taxCodeId?: string | null;
  taxCode?: string | null;
  /** Charged at 0%; the invoice has to say the customer accounts for the tax. */
  taxReverseCharge?: boolean;
  subtotal?: number; // line untaxed total after discount

  /**
   * Soft links back to what produced this line. Deliberately not foreign keys:
   * a quote from March must still print March's numbers after the catalog
   * changes, and deleting a catalog item must not corrupt an old quote.
   */
  catalogItemId?: string | null;
  templateId?: string | null;
  templateVersion?: number | null;
  sku?: string | null;

  /** Template inputs, so a parametric line can be reopened and re-costed. */
  parameters?: Record<string, string | number | boolean> | null;
  /**
   * Template lines: the tooling ids the customer already owns, as the line was
   * costed with. Kept so a re-cost on save does not charge the die again.
   */
  toolingAlreadyOwned?: string[] | null;
  /**
   * Set on the line that bills a template line's tooling in full ("whole cost
   * on first order"): the id of that template line. It is priced at cost and
   * re-costed from its template line, never added a second time.
   */
  toolingForLineId?: string | null;
  /**
   * Template lines: the die line the material cost is measured from, redrawn
   * at this line's own size. A typed line keeps its die line in `quickCost`.
   */
  dielineId?: string | null;

  cost?: QuoteLineCostSnapshot | null;

  /**
   * Set by the server when the line's template needs a supplier price nobody
   * typed: the labels of what is missing. Such a line has a price and no cost,
   * so the quote cannot be approved until it is filled in.
   */
  missingPrices?: string[] | null;

  /**
   * What a typed line is made of, so the server can cost it at catalog rates
   * (see `costQuickLine`). Reveals cost, so it travels with `cost` and is
   * stripped with it.
   */
  quickCost?: QuickCostInput | null;

  /**
   * Template lines: a typed operations budget and operations the template does
   * not have. Reveals cost, so it is stripped with `cost` and `quickCost`. A
   * typed line keeps its own inside `quickCost`.
   */
  operations?: LineOperations | null;

  /** Drives the delivery estimate, not the price. */
  effortMinutes?: number;
  leadTimeDays?: number;
}

export interface QuoteTotals {
  subtotalAmount: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  /** Sum of line costs. Lines with no cost snapshot contribute nothing. */
  costAmount: number;
  marginAmount: number;
  /** Fraction of the untaxed subtotal, 0-1. Tax is never margin. */
  marginPct: number;
  /**
   * False when any priced line has no cost snapshot — a hand-typed line, say.
   * The margin above is then an overstatement, and the UI must not present it
   * as fact.
   */
  hasCompleteCost: boolean;
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** A line that carries a price. A line saved without a type is a product line. */
export const isPricedQuoteLine = (item: Pick<QuoteLineItem, 'type'>): boolean =>
  (item.type ?? 'product') === 'product';

/**
 * A line's untaxed amount after its discount, to the cent, from its quantity,
 * unit price and discount. Never read from the line's own `subtotal`: that
 * field is what this produces.
 */
export function quoteLineSubtotal(
  item: Pick<QuoteLineItem, 'quantity' | 'unitPrice' | 'discount'>,
): number {
  const qty = Number(item.quantity) || 0;
  const price = Number(item.unitPrice) || 0;
  const discountPercent = Math.min(100, Math.max(0, Number(item.discount) || 0));
  const grossLine = qty * price;
  return round2(grossLine - grossLine * (discountPercent / 100));
}

/**
 * The lines as they are stored: every priced line carries the subtotal its own
 * figures give, whatever the caller sent, and a line sent without a type is a
 * product line, which is how everything downstream already reads it.
 */
export function withLineSubtotals(items: QuoteLineItem[] | null | undefined): QuoteLineItem[] {
  return (items || []).map((item) =>
    isPricedQuoteLine(item)
      ? { ...item, type: 'product', subtotal: quoteLineSubtotal(item) }
      : item,
  );
}

/**
 * A document's totals from its lines.
 *
 * `subtotalAmount` is after discount and before tax, and it is the sum of the
 * line subtotals as they print, each to the cent; `totalAmount` is that plus
 * the tax. So the lines add up to the subtotal and subtotal + tax is the
 * total, exactly. `discountAmount` is what came off on the way, for showing,
 * and is not subtracted again.
 */
export function calculateQuoteTotals(items: QuoteLineItem[]): QuoteTotals {
  let subtotalAmount = 0;
  let discountAmount = 0;
  let taxAmount = 0;
  let costAmount = 0;
  let hasCompleteCost = true;

  for (const item of items || []) {
    if (isPricedQuoteLine(item)) {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.unitPrice) || 0;
      const discountPercent = Math.min(100, Math.max(0, Number(item.discount) || 0));
      const taxPercent = Math.max(0, Number(item.taxRate) || 0);

      const grossLine = qty * price;
      const lineSubtotal = quoteLineSubtotal(item);
      const lineTax = lineSubtotal * (taxPercent / 100);

      subtotalAmount += lineSubtotal;
      discountAmount += grossLine * (discountPercent / 100);
      taxAmount += lineTax;

      if (item.cost && Number.isFinite(Number(item.cost.totalCost))) {
        costAmount += Number(item.cost.totalCost);
      } else if (grossLine > 0) {
        // A line that carries price but no cost makes the margin a guess.
        hasCompleteCost = false;
      }
    }
  }

  subtotalAmount = round2(subtotalAmount);
  taxAmount = round2(taxAmount);

  // Margin is against the post-discount, pre-tax subtotal. Tax is collected on
  // behalf of the state and is never margin.
  const marginAmount = subtotalAmount - costAmount;

  return {
    subtotalAmount,
    discountAmount: round2(discountAmount),
    taxAmount,
    totalAmount: round2(subtotalAmount + taxAmount),
    costAmount: Number(costAmount.toFixed(2)),
    marginAmount: Number(marginAmount.toFixed(2)),
    marginPct: subtotalAmount > 0 ? Number((marginAmount / subtotalAmount).toFixed(4)) : 0,
    hasCompleteCost,
  };
}

/**
 * Removes every cost trace from a set of lines, for an actor without
 * `quote:view_cost`. Hiding cost in the browser is not hiding it — the API
 * must not put it on the wire in the first place.
 */
export function stripLineCosts(items: QuoteLineItem[]): QuoteLineItem[] {
  return (items || []).map(({ cost: _cost, quickCost: _quickCost, operations: _operations, ...rest }) => rest);
}

/**
 * For a save by an actor without `quote:view_cost`, who was sent the lines
 * with their costing stripped: whatever quick costing or operations budget they
 * send is ignored and each line keeps the one already stored under its id, so editing a price or
 * a description does not wipe the estimator's costing. The cost itself is
 * worked out again on the server from that costing.
 */
export function keepStoredQuickCosts(
  incoming: QuoteLineItem[],
  stored: QuoteLineItem[] | null | undefined,
): QuoteLineItem[] {
  const storedById = new Map((stored ?? []).map((item) => [item.id, item]));
  return (incoming || []).map(({ quickCost: _sent, operations: _typed, ...item }) => {
    const kept = storedById.get(item.id);
    return {
      ...item,
      ...(kept?.quickCost ? { quickCost: kept.quickCost } : {}),
      ...(kept?.operations ? { operations: kept.operations } : {}),
    };
  });
}

/**
 * The tax lines a printed quote or invoice shows, one per rate, from its
 * product lines and its stored tax. See `documentTaxLines`.
 */
export function quoteDocumentTaxes(
  items: QuoteLineItem[] | null | undefined,
  taxAmount: number,
  label?: string,
): DocumentTaxLine[] | undefined {
  const lines = (items || [])
    .filter((item) => item.type === 'product' || !item.type)
    .map((item) => {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.unitPrice) || 0;
      const discount = Math.min(100, Math.max(0, Number(item.discount) || 0));
      return {
        net: item.subtotal != null ? Number(item.subtotal) : qty * price * (1 - discount / 100),
        rate: Number(item.taxRate) || 0,
        reverseCharge: item.taxReverseCharge,
      };
    });
  return documentTaxLines(lines, taxAmount, label);
}

/** The subset of `QuoteTotals` that is safe without `quote:view_cost`. */
export function stripTotalsCosts(totals: QuoteTotals): QuoteTotals {
  return {
    ...totals,
    costAmount: 0,
    marginAmount: 0,
    marginPct: 0,
    hasCompleteCost: false,
  };
}

export interface CreateQuotePayload {
  title: string;
  quoteNumber?: string;
  customerId?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  validUntil?: string | null;
  paymentTerms?: string;
  /** How long the goods take, as the customer reads it. Null: nothing is printed. */
  leadTime?: string | null;
  currency?: string;
  items?: QuoteLineItem[];
  subtotalAmount?: number;
  discountAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  termsAndConditions?: string | null;
  notes?: string | null;
  /** For whoever checks the draft; never printed. See `Quote.reviewNotes`. */
  reviewNotes?: string | null;
  prompt?: string | null;
  createdBy?: QuoteCreatedBy;
  /** Null or absent: invoice everything when the customer accepts. See `orders/billing.ts`. */
  billingSchedule?: BillingStage[] | null;
}

export interface UpdateQuotePayload extends Partial<CreateQuotePayload> {
  corrections?: import('./corrections').QuoteCorrection[];
  status?: QuoteStatus;
}

export type InvoiceStatus = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'CANCELLED';

export interface InvoiceDto {
  id: string;
  tenantId: string;
  quoteId: string;
  /** The quote's document number, so lists need never print a raw UUID. */
  quoteNumber?: string | null;
  salesOrderId?: string | null;
  billingScheduleLineId?: string | null;
  /** "30% deposit" on a part invoice; null when the invoice bills the whole quote. */
  stageLabel?: string | null;
  deliveryNoteId?: string | null;
  creditedAmount?: number;
  refundedAmount?: number;
  taxBreakdown?: import('../tax/tax').TaxBreakdownLine[] | null;
  invoiceNumber: string;
  customerId?: string | null;
  customerName: string;
  customerEmail?: string | null;
  currency: string;
  items: QuoteLineItem[];
  subtotalAmount: number;
  discountAmount: number;
  taxAmount: number;
  amount: number;
  status: InvoiceStatus;
  paymentTerms: string;
  dueDate?: string | null;
  notes?: string | null;
  paidAt?: string | null;
  paidAmount?: number | null;
  paidViaAccountId?: string | null;
  sentAt?: string | null;
  voidedAt?: string | null;
  voidedById?: string | null;
  voidReason?: string | null;
  overdueNotifiedAt?: string | null;
  issuedAt: string;
}

export interface InvoicePaymentDto {
  id: string;
  tenantId: string;
  invoiceId: string;
  amount: number;
  paidAt: string;
  accountId?: string | null;
  recordedById?: string | null;
  notes?: string | null;
  createdAt: string;
}

/** @deprecated use RecordInvoicePaymentPayload with POST /invoices/:id/payments */
export interface MarkInvoicePaidPayload {
  accountId: string;
  paidAmount?: number;
  paidAt?: string;
  notes?: string;
}

export interface RecordInvoicePaymentPayload {
  accountId: string;
  /** Omit to pay off the remaining balance in full. */
  amount?: number;
  paidAt?: string;
  notes?: string;
}

export interface VoidInvoicePayload {
  reason?: string;
}

/**
 * The moment an invoice due before it counts as overdue: the start of today
 * in UAE time, the day every screen and PDF prints. An invoice is overdue once
 * its whole due day has passed, so one due today (including "Due on receipt",
 * whose due date is the moment it was issued) is not overdue yet.
 */
export function invoiceOverdueCutoff(now: Date = new Date()): Date {
  return startOfDocumentDay(now);
}

/** True when `dueDate` fell on a day that has already ended, by the same day as {@link invoiceOverdueCutoff}. */
export function isPastDueDay(dueDate: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!dueDate) return false;
  return new Date(dueDate).getTime() < invoiceOverdueCutoff(now).getTime();
}

/** Derived, not stored — "overdue" is a view of (dueDate, status), never its own status value. */
export function isInvoiceOverdue(
  invoice: Pick<InvoiceDto, 'dueDate' | 'status'>,
  now: Date = new Date(),
): boolean {
  if (invoice.status !== 'ISSUED' && invoice.status !== 'PARTIALLY_PAID') return false;
  return isPastDueDay(invoice.dueDate, now);
}

/**
 * The last moment a quote valid until `validUntil` can be accepted: the end
 * of that day in UAE time, the day its PDF and acceptance page print. A quote
 * valid until 31 Dec is open all of 31 Dec in Dubai and closes at midnight
 * (20:00 UTC). `validUntil` is stored as UTC midnight of the chosen day, which
 * is 04:00 in Dubai, so comparing it with now directly closed the quote four
 * hours into its last day.
 */
export function quoteValidityEndsAt(validUntil: Date | string): Date {
  return endOfDocumentDate(documentDay(validUntil));
}

/** True once the whole UAE day `validUntil` names has passed. */
export function isQuoteValidityPast(
  validUntil: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!validUntil) return false;
  return quoteValidityEndsAt(validUntil).getTime() < now.getTime();
}

/**
 * Payment terms as they are stored (`immediate`, `net_N`, `end_of_month`),
 * read from the ways people and other systems write them ("Net 30", "30
 * days", "Due on receipt"). Null when the text gives no due date.
 */
export function normalisePaymentTerms(terms: string | null | undefined): string | null {
  const text = String(terms ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (['immediate', 'immediately', 'due on receipt', 'on receipt', 'cod', 'cash on delivery'].includes(text)) {
    return 'immediate';
  }
  if (['end of month', 'eom'].includes(text)) return 'end_of_month';
  const days = /^(?:net ?(\d{1,3})(?: days?)?|(\d{1,3}) days?)$/.exec(text);
  return days ? paymentTermsFromDays(Number(days[1] ?? days[2])) : null;
}

/**
 * Shared by the Nest service (sync fallback) and the DI-free Temporal
 * activity that creates the invoice when the quote is accepted, so both paths agree
 * on how a quote's paymentTerms turn into a due date.
 *
 * Days are counted on the UAE calendar, the day every screen, PDF and the
 * overdue check ({@link isPastDueDay}) read, never on the server's clock: an
 * invoice issued at 01:00 on 1 Dec in Dubai is still 30 Nov in UTC. A net or
 * month-end due date is the last moment of its UAE due day.
 */
export function calculateInvoiceDueDate(issuedAt: Date, terms: string): Date | null {
  // Quotes saved before terms were checked can hold "Net 30" as typed.
  const paymentTerms = normalisePaymentTerms(terms) ?? terms;
  if (paymentTerms === 'immediate') {
    return new Date(issuedAt);
  }

  const issuedDay = documentDay(issuedAt);

  const netMatch = /^net_(\d+)$/.exec(paymentTerms);
  if (netMatch) {
    return endOfDocumentDate(addCalendarDays(issuedDay, Number(netMatch[1])));
  }

  if (paymentTerms === 'end_of_month') {
    const [year, month] = issuedDay.split('-').map(Number);
    return endOfDocumentDate(new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10));
  }

  return null;
}

/**
 * A customer's agreed terms (`paymentTermsDays`) as a quote's `paymentTerms`:
 * any whole number of days is a `net_N`, nothing or zero is due on receipt.
 */
export function paymentTermsFromDays(days: number | null | undefined): string {
  return days != null && days > 0 ? `net_${Math.round(days)}` : 'immediate';
}

/**
 * paymentTerms as a customer should read it on a document ("Net 30 days",
 * not "net_30"). Anything that is not one of the stored codes is free text
 * someone typed, and prints as it is.
 */
export function formatPaymentTerms(paymentTerms: string): string {
  if (paymentTerms === 'immediate') return 'Due on receipt';
  if (paymentTerms === 'end_of_month') return 'End of month';

  const netMatch = /^net_(\d+)$/.exec(paymentTerms);
  if (netMatch) return `Net ${netMatch[1]} days`;

  return paymentTerms;
}

export interface QuoteDto {
  id: string;
  tenantId: string;
  quoteNumber: string;
  customerId?: string | null;
  customerName: string;
  customerEmail?: string | null;
  title: string;
  status: QuoteStatus;
  createdBy: QuoteCreatedBy;
  validUntil?: string | null;
  paymentTerms: string;
  leadTime?: string | null;
  currency: string;
  items: QuoteLineItem[];
  subtotalAmount: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  termsAndConditions?: string | null;
  notes?: string | null;
  /** Internal notes on an AI draft: rule flags, past-price warnings, cheaper builds. Never printed; null without cost rights. */
  reviewNotes?: string | null;
  prompt?: string | null;
  workflowId?: string | null;
  billingSchedule?: BillingStage[] | null;
  acceptanceExpiresAt?: string | null;
  acceptedAt?: string | null;
  orderRetryAt?: string | null;
  orderRetryCount?: number;
  acceptedByName?: string | null;
  version?: number;
  parentQuoteId?: string | null;
  supersededAt?: string | null;
  /** Null follows the organisation's default until the quote is first sent. */
  proofRequired?: boolean | null;
  customerResponse?: 'DECLINED' | 'CHANGES_REQUESTED' | null;
  customerResponseNote?: string | null;
  customerRespondedAt?: string | null;
  customerRespondedByName?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A staff-only reference, never a replacement price for the current quote. */
export interface QuoteHistoryMatch {
  quoteId: string;
  quoteNumber: string | null;
  version: number;
  acceptedAt: string;
  description: string;
  sku: string | null;
  quantity: number | null;
  uom: string | null;
  unitPrice: number | null;
  currency: string;
  discount: number | null;
  reason: 'sku' | 'phrase' | 'terms' | 'related' | 'semantic';
}

export interface QuoteHistoryResults {
  matches: QuoteHistoryMatch[];
  expansion: 'off' | 'used' | 'unavailable';
}
