import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A job completed without all of its planned material issued now records
 * who chose to complete it anyway and what was missing. Completion otherwise
 * refuses, or issues the rest from stock (backflush).
 */
export class WorkOrderShortIssue1792620000000 implements MigrationInterface {
  name = 'WorkOrderShortIssue1792620000000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(`ALTER TABLE "work_orders" ADD "short_issue" jsonb`);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`ALTER TABLE "work_orders" DROP COLUMN "short_issue"`);
  }
}
