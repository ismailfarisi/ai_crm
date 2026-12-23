import type { QueryRunner } from 'typeorm';
import { DEFAULT_DOCUMENT_TEMPLATE_CONFIG } from '@saas/shared';
import { BlankLegacyDocumentFooterDefaults1792640000000 } from './migrations/1792640000000-BlankLegacyDocumentFooterDefaults';

/**
 * Saved templates holding the old built-in footer text are blanked; nothing
 * else is touched. Recorded, not run (CI's schema job runs it on Postgres).
 * (Kept outside migrations/: TypeORM loads every file there as a migration.)
 */
describe('BlankLegacyDocumentFooterDefaults1792640000000', () => {
  it('blanks only the exact old default note and payment terms', async () => {
    const query = jest.fn(async () => []);
    await new BlankLegacyDocumentFooterDefaults1792640000000().up({
      query,
    } as unknown as QueryRunner);
    const sql = query.mock.calls.map((c) => (c as unknown[])[0] as string);

    expect(sql).toHaveLength(2);
    expect(sql[0]).toContain(`'{footer,notes}'`);
    expect(sql[0]).toContain(`= 'Thank you for your business.'`);
    expect(sql[1]).toContain(`'{footer,paymentTerms}'`);
    expect(sql[1]).toContain(`= 'Payment due within 30 days of issue date.'`);
    for (const statement of sql) {
      expect(statement).toMatch(/^\s*UPDATE "document_templates"/);
      expect(statement).toContain('WHERE');
    }
  });

  it('matches the new blank built-in defaults', () => {
    expect(DEFAULT_DOCUMENT_TEMPLATE_CONFIG.footer.notes).toBe('');
    expect(DEFAULT_DOCUMENT_TEMPLATE_CONFIG.footer.paymentTerms).toBe('');
  });
});
