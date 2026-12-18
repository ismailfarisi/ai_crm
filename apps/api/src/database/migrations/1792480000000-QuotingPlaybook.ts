import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A shop's quoting playbook on its costing policy: house rules, past prices
 * quoted outside the CRM, the terms every reply carries, bought-in part
 * prices and the inbox addresses that are its own. Null until the shop sets
 * any of it; the API falls back to generic defaults.
 */
export class QuotingPlaybook1792480000000 implements MigrationInterface {
  name = 'QuotingPlaybook1792480000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "costing_policies" ADD "quoting_playbook" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "costing_policies" DROP COLUMN "quoting_playbook"`,
    );
  }
}
