import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QuoteSentAt1792530000000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE quotes ADD COLUMN last_sent_at timestamptz');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE quotes DROP COLUMN last_sent_at');
  }
}
