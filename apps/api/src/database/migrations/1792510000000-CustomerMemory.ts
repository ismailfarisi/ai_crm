import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomerMemory1792510000000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE customers ADD COLUMN customer_memory jsonb');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE customers DROP COLUMN customer_memory');
  }
}
