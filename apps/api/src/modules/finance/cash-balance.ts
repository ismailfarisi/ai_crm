import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { FinanceAccount } from './entities/finance-account.entity';

const amountText = (n: number) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/**
 * Refuses to pay out more than a cash box holds.
 *
 * Only for cash: a bank account can be overdrawn and a card is meant to go
 * negative, but notes that are not in the box cannot be handed over, so a
 * negative balance there is always a wrong entry. The row is read again under
 * a lock, which the caller's balance UPDATE then holds until it commits, so
 * two payments cannot both spend the same cash.
 *
 * `amount` is in the account's own currency. Not for reversals: those correct
 * the books for money that already moved.
 */
export async function assertCashCovers(
  manager: EntityManager,
  tenantId: string,
  account: Pick<FinanceAccount, 'id' | 'accountType'>,
  amount: number,
): Promise<void> {
  if (account.accountType !== 'CASH') return;
  const held = await manager.getRepository(FinanceAccount).findOne({
    where: { id: account.id, tenantId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!held) return;
  const balance = Number(held.balance) || 0;
  if (Math.round(balance * 100) >= Math.round(amount * 100)) return;
  throw new BadRequestException(
    `${held.name} holds ${held.currency} ${amountText(balance)}, which does not cover ${held.currency} ${amountText(amount)}. Pay part of it, move money in first, or use another account.`,
  );
}
