import { z } from 'zod';
import { EXPENSE_NOTES_MAX_LENGTH } from '../finance/types';

/*
 * Expense claim bodies. The claimant can create and edit a claim, but only
 * the signal endpoint (with expense:approve) moves it to approved, rejected or
 * paid, and the approver is always the person signed in, never a name in the
 * body. So status here is limited to what a claimant may choose: keep it as
 * a draft or send it for approval.
 */

const dateLike = z
  .string()
  .trim()
  .min(1)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date');

const money = z.coerce.number().finite();
const nullableText = (max: number) => z.string().trim().max(max).nullish();
// Ids are checked against the database by the service, which says which
// record was not found; a format check here would only blur that message.
const id = z.string().trim().max(64);
const nullableId = id.nullish();

export const expenseItemSchema = z.object({
  description: z.string().max(500).default(''),
  quantity: money.default(1),
  unitPrice: money.default(0),
  amount: money.default(0),
});

/** What a claimant may set a claim's status to: nothing past submitted. */
export const CLAIMANT_EXPENSE_STATUSES = ['DRAFT', 'SUBMITTED'] as const;
export type ClaimantExpenseStatus = (typeof CLAIMANT_EXPENSE_STATUSES)[number];

const claimantStatus = z.enum(CLAIMANT_EXPENSE_STATUSES, {
  error: 'A claim can only be saved as a draft or submitted. Approval happens on the claim itself.',
});

const fields = {
  /** Who the claim is for, as shown; blank means the person signed in. */
  employeeName: z.string().trim().max(255).optional(),
  category: z.string().trim().max(100).optional(),
  amount: money.positive('Enter an amount above zero'),
  currency: z.string().trim().max(10).optional(),
  merchantName: nullableText(255),
  expenseDate: dateLike.optional(),
  receiptUrl: z.string().trim().max(2048).nullish(),
  // The service trims and enforces the length with its own message.
  notes: z.string().max(EXPENSE_NOTES_MAX_LENGTH * 2).nullish(),
  items: z.array(expenseItemSchema).max(200).optional(),
  taxCodeId: nullableId,
  taxAmount: money.nonnegative().nullish(),
  supplierTaxId: nullableText(64),
  salesOrderId: nullableId,
};

export const createExpenseClaimSchema = z.object({
  ...fields,
  /** Left out, the claim is submitted. */
  status: claimantStatus.optional(),
});

export const updateExpenseClaimSchema = z.object({
  employeeName: fields.employeeName,
  category: fields.category,
  amount: fields.amount.optional(),
  currency: fields.currency,
  merchantName: fields.merchantName,
  expenseDate: dateLike.nullish(),
  receiptUrl: fields.receiptUrl,
  notes: fields.notes,
  items: fields.items,
  taxCodeId: fields.taxCodeId,
  taxAmount: fields.taxAmount,
  supplierTaxId: fields.supplierTaxId,
  salesOrderId: fields.salesOrderId,
  /** Only a draft can be sent for approval this way; nothing else moves. */
  status: z
    .literal('SUBMITTED', {
      error: 'Only a draft can be submitted here. Approve, reject or pay a claim from its actions.',
    })
    .optional(),
});

export const EXPENSE_SIGNAL_ACTIONS = ['APPROVE', 'REJECT', 'REIMBURSE'] as const;

export const signalExpenseClaimSchema = z.object({
  action: z.enum(EXPENSE_SIGNAL_ACTIONS, { error: 'Choose approve, reject or reimburse' }),
  reason: z.string().trim().max(EXPENSE_NOTES_MAX_LENGTH).optional(),
  /** The account a reimbursement is paid from. */
  accountId: id.optional(),
  notes: z.string().trim().max(EXPENSE_NOTES_MAX_LENGTH).optional(),
});

export type CreateExpenseClaimBody = z.output<typeof createExpenseClaimSchema>;
export type UpdateExpenseClaimBody = z.output<typeof updateExpenseClaimSchema>;
export type SignalExpenseClaimBody = z.output<typeof signalExpenseClaimSchema>;
