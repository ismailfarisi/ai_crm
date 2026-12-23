import type { QueryRunner } from 'typeorm';
import { RetireDuplicateZeroTaxCodes1792630000000 } from './migrations/1792630000000-RetireDuplicateZeroTaxCodes';

/**
 * Run against a recording query runner; CI's schema job runs it on Postgres.
 * (Kept outside migrations/: TypeORM loads every file there as a migration.)
 */
describe('RetireDuplicateZeroTaxCodes1792630000000', () => {
  it('deactivates only unused ZERO codes that have an active ZR beside them', async () => {
    const query = jest.fn(async () => []);
    await new RetireDuplicateZeroTaxCodes1792630000000().up({
      query,
    } as unknown as QueryRunner);
    expect(query).toHaveBeenCalledTimes(1);
    const sql = (query.mock.calls[0] as unknown[])[0] as string;
    expect(sql).toMatch(/^UPDATE "tax_codes" z SET "is_active" = false/);
    expect(sql).not.toMatch(/DELETE/i);
    expect(sql).toContain(`zr."code" = 'ZR' AND zr."is_active" = true`);
    for (const table of [
      'tax_rules',
      'catalog_items',
      'recurring_expenses',
      'expense_claims',
      'supplier_bills',
      'credit_note_lines',
      'quotes',
      'invoices',
    ]) {
      expect(sql).toContain(`NOT EXISTS (SELECT 1 FROM "${table}"`);
    }
  });

  it('changes nothing on the way down', async () => {
    const query = jest.fn(async () => []);
    await new RetireDuplicateZeroTaxCodes1792630000000().down();
    expect(query).not.toHaveBeenCalled();
  });
});
