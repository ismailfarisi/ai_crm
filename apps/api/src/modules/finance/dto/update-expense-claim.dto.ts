import type { ExpenseItemDto } from '@saas/shared';

/** Validated by `updateExpenseClaimSchema`. */
export class UpdateExpenseClaimDto {
  employeeName?: string;
  category?: string;
  amount?: number;
  currency?: string;
  merchantName?: string | null;
  expenseDate?: string | Date | null;
  receiptUrl?: string | null;
  notes?: string | null;
  items?: ExpenseItemDto[];
  /** A purchase tax code; null or left out means no VAT. */
  taxCodeId?: string | null;
  /** The VAT inside `amount`. Left out, it is worked out from the code's rate. */
  taxAmount?: number | null;
  /** The supplier's tax number (TRN) from the receipt. */
  supplierTaxId?: string | null;
  /** The customer order this expense was for; null unlinks it. Allowed after posting: it is management costing. */
  salesOrderId?: string | null;
  /** Sends a draft for approval. No other status change is made by an edit. */
  status?: 'SUBMITTED';
}
