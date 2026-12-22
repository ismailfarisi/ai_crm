import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Remembers which year each tenant sequence last numbered, so a document
 * sequence whose number shows the year restarts at 1 in a new year
 * (`INV-2027-0001`), see allocateNextSequence in tenant-sequence.util.ts.
 *
 * Existing rows are stamped with the Dubai year of their last allocation, so
 * a sequence last used this year carries on counting this year and restarts
 * on its first number of the next one.
 */
export class TenantSequencePeriodYear1792550000000 implements MigrationInterface {
  name = 'TenantSequencePeriodYear1792550000000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "tenant_sequences" ADD COLUMN "period_year" integer`,
    );
    await db.query(
      `UPDATE "tenant_sequences"
          SET "period_year" = EXTRACT(YEAR FROM ("updated_at" AT TIME ZONE 'Asia/Dubai'))::int`,
    );
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`ALTER TABLE "tenant_sequences" DROP COLUMN "period_year"`);
  }
}
