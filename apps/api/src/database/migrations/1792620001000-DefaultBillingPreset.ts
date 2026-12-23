import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The billing schedule a new quote starts with, per organisation. Existing
 * organisations keep 'full' (everything invoiced on acceptance), so nothing
 * changes until someone picks another, such as a deposit with the balance on
 * delivery for made-to-order work.
 */
export class DefaultBillingPreset1792620001000 implements MigrationInterface {
  name = 'DefaultBillingPreset1792620001000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "costing_policies" ADD "default_billing_preset" character varying(30) NOT NULL DEFAULT 'full'`,
    );
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "costing_policies" DROP COLUMN "default_billing_preset"`,
    );
  }
}
