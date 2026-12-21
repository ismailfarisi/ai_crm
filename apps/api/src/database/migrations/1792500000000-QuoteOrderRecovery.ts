import { MigrationInterface, QueryRunner } from 'typeorm';

export class QuoteOrderRecovery1792500000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // Deliberately leave historical acceptances for staff reconciliation.
    await runner.query(`ALTER TABLE quotes
      ADD order_retry_at timestamptz,
      ADD order_retry_count integer NOT NULL DEFAULT 0`);
    await runner.query(`CREATE INDEX idx_quotes_order_retry ON quotes (order_retry_at)
      WHERE order_retry_at IS NOT NULL`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE quotes
      DROP COLUMN order_retry_at, DROP COLUMN order_retry_count`);
  }
}
