import { z } from 'zod';
import type { AccountType } from '../finance/types';

/**
 * Cash, bank and card accounts. Validated before they reach the service: an
 * unknown account type used to get as far as the Postgres enum and come back
 * as a 500.
 */
export const FINANCE_ACCOUNT_TYPES = ['BANK', 'CASH', 'CREDIT_CARD', 'CLEARING'] as const satisfies readonly AccountType[];

const accountName = z.string().trim().min(1, 'Name the account').max(255);

/** Absent stays absent (an update that leaves it alone); blank clears it. */
const accountNumber = z
  .string()
  .trim()
  .max(100)
  .nullable()
  .transform((v) => (v === '' ? null : v))
  .optional();

export const createFinanceAccountSchema = z.object({
  name: accountName,
  accountType: z.enum(FINANCE_ACCOUNT_TYPES, {
    message: `Account type must be one of ${FINANCE_ACCOUNT_TYPES.join(', ')}`,
  }),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code (e.g. AED)')
    .optional(),
  /** Opening balance; may be negative for a card or an overdraft. */
  balance: z.coerce.number().finite().optional(),
  accountNumber,
  isDefault: z.boolean().optional(),
});

/** Balance and currency are absent on purpose: they never change by editing. */
export const updateFinanceAccountSchema = z.object({
  name: accountName.optional(),
  accountNumber,
  isDefault: z.boolean().optional(),
});

export type CreateFinanceAccountInput = z.output<typeof createFinanceAccountSchema>;
export type UpdateFinanceAccountInput = z.output<typeof updateFinanceAccountSchema>;
