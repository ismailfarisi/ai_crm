import { assertCashCovers } from './cash-balance';

const tenantId = '11111111-1111-1111-1111-111111111111';

function manager(row: Record<string, unknown>) {
  const findOne = jest.fn().mockResolvedValue(row);
  return { findOne, manager: { getRepository: () => ({ findOne }) } as any };
}

describe('assertCashCovers', () => {
  const till = {
    id: 'a1',
    name: 'Petty cash',
    accountType: 'CASH' as const,
    currency: 'AED',
    balance: 1000,
  };

  it('refuses to take more out of a cash box than is in it', async () => {
    const m = manager(till);
    await expect(
      assertCashCovers(m.manager, tenantId, till, 1555.05),
    ).rejects.toThrow(
      'Petty cash holds AED 1,000.00, which does not cover AED 1,555.05. Pay part of it, move money in first, or use another account.',
    );
    // Read again under a lock: two payments must not both see the 1,000.
    expect(m.findOne).toHaveBeenCalledWith({
      where: { id: 'a1', tenantId },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('allows the whole of it', async () => {
    const m = manager(till);
    await expect(
      assertCashCovers(m.manager, tenantId, till, 1000),
    ).resolves.toBeUndefined();
  });

  it('leaves banks and cards alone: they have overdrafts and limits', async () => {
    for (const accountType of ['BANK', 'CREDIT_CARD'] as const) {
      const m = manager({ ...till, accountType });
      await expect(
        assertCashCovers(m.manager, tenantId, { ...till, accountType }, 5000),
      ).resolves.toBeUndefined();
    }
  });
});
