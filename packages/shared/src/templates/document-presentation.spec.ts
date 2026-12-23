import { describe, expect, it } from 'vitest';
import {
  documentDayKey,
  documentLineCode,
  documentStampStatus,
  documentTaxIdLabelKey,
} from './document-presentation';

describe('documentStampStatus', () => {
  it('never stamps internal workflow statuses on a customer copy', () => {
    for (const status of ['DRAFT', 'AWAITING_APPROVAL', 'APPROVED', 'ISSUED', 'SENT', 'REJECTED']) {
      expect(documentStampStatus('QUOTE', status)).toBeNull();
      expect(documentStampStatus('INVOICE', status)).toBeNull();
    }
    expect(documentStampStatus('STATEMENT', 'ISSUED')).toBeNull();
    expect(documentStampStatus('DELIVERY_NOTE', 'DISPATCHED')).toBeNull();
    expect(documentStampStatus('PURCHASE_ORDER', 'APPROVED')).toBeNull();
  });

  it('keeps the stamps a reader needs on an invoice', () => {
    expect(documentStampStatus('INVOICE', 'PAID')).toBe('PAID');
    expect(documentStampStatus('INVOICE', 'partially_paid')).toBe('PARTIALLY_PAID');
    expect(documentStampStatus('INVOICE', 'CANCELLED')).toBe('CANCELLED');
  });
});

describe('documentTaxIdLabelKey', () => {
  it('says TRN for a UAE seller and Tax ID elsewhere', () => {
    expect(documentTaxIdLabelKey('AE')).toBe('trn');
    expect(documentTaxIdLabelKey('United Arab Emirates')).toBe('trn');
    expect(documentTaxIdLabelKey('US')).toBe('taxId');
    expect(documentTaxIdLabelKey(undefined)).toBe('taxId');
    expect(documentTaxIdLabelKey('US', 'bilingual')).toBe('trn');
  });
});

describe('documentDayKey', () => {
  it('reads the day in the document time zone', () => {
    // 21:30 UTC is already the next day in Dubai.
    expect(documentDayKey(new Date('2026-09-15T21:30:00Z'))).toBe('2026-09-16');
    expect(documentDayKey('2026-09-15T08:00:00Z')).toBe('2026-09-15');
  });
});

describe('documentLineCode', () => {
  it("prints a catalog SKU but never a template's internal key", () => {
    expect(documentLineCode({ sku: 'rigid-box', templateId: 't1' })).toBeUndefined();
    expect(documentLineCode({ sku: 'RIB-SAT-25' })).toBe('RIB-SAT-25');
    expect(documentLineCode({ sku: '  ' })).toBeUndefined();
  });
});
