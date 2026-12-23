import { describe, expect, it } from 'vitest';
import { billLineSchema } from './bill';

const base = { description: 'Lease', qty: 1, unitCost: 100 };

describe('billLineSchema service period', () => {
  it('accepts a full period', () => {
    const r = billLineSchema.safeParse({ ...base, servicePeriodStart: '2026-01-01', servicePeriodEnd: '2026-12-31' });
    expect(r.success).toBe(true);
  });
  it('accepts neither', () => {
    const r = billLineSchema.parse(base);
    expect(r.servicePeriodStart).toBeNull();
    expect(r.servicePeriodEnd).toBeNull();
  });
  it('rejects only a start', () => {
    expect(billLineSchema.safeParse({ ...base, servicePeriodStart: '2026-01-01' }).success).toBe(false);
  });
  it('rejects an end before the start', () => {
    expect(billLineSchema.safeParse({ ...base, servicePeriodStart: '2026-02-01', servicePeriodEnd: '2026-01-01' }).success).toBe(false);
  });
  it('rejects a period on an order line', () => {
    const r = billLineSchema.safeParse({
      ...base,
      purchaseOrderLineId: '11111111-1111-4111-8111-111111111111',
      servicePeriodStart: '2026-01-01',
      servicePeriodEnd: '2026-12-31',
    });
    expect(r.success).toBe(false);
  });
});

describe('billLineSchema landed cost', () => {
  const po = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
  it('takes an order to carry the cost on an unordered line', () => {
    expect(billLineSchema.parse({ ...base, landedCostPurchaseOrderId: po }).landedCostPurchaseOrderId).toBe(po);
  });
  it('refuses it on a line that bills ordered goods', () => {
    const r = billLineSchema.safeParse({ ...base, purchaseOrderLineId: po, landedCostPurchaseOrderId: po });
    expect(r.success).toBe(false);
  });
  it('refuses a spread landed cost', () => {
    const r = billLineSchema.safeParse({
      ...base,
      landedCostPurchaseOrderId: po,
      servicePeriodStart: '2026-01-01',
      servicePeriodEnd: '2026-06-30',
    });
    expect(r.success).toBe(false);
  });
});
