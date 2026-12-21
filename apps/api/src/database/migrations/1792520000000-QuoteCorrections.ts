import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QuoteCorrections1792520000000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE quotes ADD COLUMN ai_corrections jsonb');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE quotes DROP COLUMN ai_corrections');
  }
}
