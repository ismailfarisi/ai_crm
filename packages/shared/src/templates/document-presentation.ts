import { isUaeCountry } from '../tax/uae';
import type { DocumentLanguage } from './document-language';
import { DOCUMENT_TIME_ZONE, type DocumentType } from './document-template.schema';

/**
 * Statuses a customer copy may carry as a stamp, by document type. Everything
 * else is internal workflow (DRAFT, AWAITING_APPROVAL, APPROVED, ISSUED, SENT)
 * and means nothing to the reader, or worse: "APPROVED" on a quote reads as
 * if the customer already agreed to it.
 */
const STAMP_STATUSES: Partial<Record<DocumentType, ReadonlySet<string>>> = {
  INVOICE: new Set(['PAID', 'PARTIALLY_PAID', 'OVERDUE', 'VOID', 'CANCELLED']),
  PURCHASE_ORDER: new Set(['CANCELLED']),
};

/** The stamp a customer-facing document shows, or null for none. */
export function documentStampStatus(
  type: DocumentType,
  status: string | null | undefined,
): string | null {
  const upper = (status ?? '').trim().toUpperCase();
  if (!upper) return null;
  return STAMP_STATUSES[type]?.has(upper) ? upper : null;
}

/**
 * Which label a tax number prints under. A UAE seller's documents say "TRN"
 * (for its own number and the customer's); elsewhere "Tax ID". Arabic and
 * bilingual documents always use the FTA wording.
 */
export function documentTaxIdLabelKey(
  sellerCountry: string | null | undefined,
  language: DocumentLanguage = 'en',
): 'trn' | 'taxId' {
  if (language !== 'en') return 'trn';
  return isUaeCountry(sellerCountry) ? 'trn' : 'taxId';
}

const DAY_KEY = new Intl.DateTimeFormat('en-CA', {
  timeZone: DOCUMENT_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * The calendar day a document prints a date as ("2026-09-15"), in the
 * document time zone. Rows printed on the same day sort by kind, not by the
 * hour they were keyed in.
 */
export function documentDayKey(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : DAY_KEY.format(date);
}

/**
 * The code a customer document prints in its ITEM / CODE column. A catalog
 * item's SKU is a real product code; a template line's `sku` is the
 * template's internal key ("rigid-box") and means nothing to the customer.
 */
export function documentLineCode(item: {
  sku?: string | null;
  code?: string | null;
  templateId?: string | null;
}): string | undefined {
  if (item.templateId) return undefined;
  const code = (item.sku || item.code || '').trim();
  return code || undefined;
}
