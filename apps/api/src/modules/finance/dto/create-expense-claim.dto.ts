import type { ClaimantExpenseStatus, ExpenseItemDto } from '@saas/shared';

/**
 * Validated by `createExpenseClaimSchema`. The claimant is the signed-in user;
 * only their display name can be given.
 */
export class CreateExpenseClaimDto {
  employeeName?: string;
  category?: string;
  amount: number;
  currency?: string;
  merchantName?: string | null;
  expenseDate?: string | Date;
  receiptUrl?: string | null;
  notes?: string | null;
  items?: ExpenseItemDto[];
  /** A purchase tax code; null or left out means no VAT. */
  taxCodeId?: string | null;
  /** The VAT inside `amount`. Left out, it is worked out from the code's rate. */
  taxAmount?: number | null;
  /** The supplier's tax number (TRN) from the receipt. */
  supplierTaxId?: string | null;
  /** The customer order this expense was for; its cost then counts against that job. */
  salesOrderId?: string | null;
  /** Draft or submitted; nothing further can be chosen when creating. */
  status?: ClaimantExpenseStatus;
}
