import { describe, expect, it } from 'vitest';
import {
  createExpenseClaimSchema,
  signalExpenseClaimSchema,
  updateExpenseClaimSchema,
} from './expense-claim';

describe('expense claim schemas', () => {
  it('accepts what the submit form sends', () => {
    const parsed = createExpenseClaimSchema.parse({
      merchantName: 'Corner Stationers',
      category: 'Office Supplies',
      expenseDate: '2026-12-01',
      amount: 42.5,
      receiptUrl: null,
      notes: null,
      salesOrderId: null,
      status: 'SUBMITTED',
      items: [{ description: 'Pens', quantity: 2, unitPrice: 21.25, amount: 42.5 }],
    });
    expect(parsed.status).toBe('SUBMITTED');
    expect(parsed.amount).toBe(42.5);
  });

  it.each(['APPROVED', 'PAID', 'REJECTED'])('refuses a new claim marked %s', (status) => {
    expect(createExpenseClaimSchema.safeParse({ amount: 10, status }).success).toBe(false);
  });

  it('drops a claimant id or approver smuggled into the body', () => {
    const parsed = createExpenseClaimSchema.parse({
      amount: 10,
      employeeId: 'someone-else',
      approvedById: 'manager',
      claimNumber: 'EXP-1',
    });
    expect(parsed).not.toHaveProperty('employeeId');
    expect(parsed).not.toHaveProperty('approvedById');
    expect(parsed).not.toHaveProperty('claimNumber');
  });

  it('lets an edit only submit a draft', () => {
    expect(updateExpenseClaimSchema.safeParse({ status: 'SUBMITTED' }).success).toBe(true);
    expect(updateExpenseClaimSchema.safeParse({ status: 'APPROVED' }).success).toBe(false);
    expect(updateExpenseClaimSchema.safeParse({ notes: 'Taxi' }).success).toBe(true);
  });

  it('takes no approver name on a signal', () => {
    const parsed = signalExpenseClaimSchema.parse({ action: 'APPROVE', approvedBy: 'manager' });
    expect(parsed).toEqual({ action: 'APPROVE' });
    expect(signalExpenseClaimSchema.safeParse({ action: 'PAY' }).success).toBe(false);
  });
});
