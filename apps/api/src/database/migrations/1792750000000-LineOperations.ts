import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Operations typed on a quote line: a work centre can carry what it usually
 * costs, and a step on a job no longer has to be on the shop's list.
 */
export class LineOperations1792750000000 implements MigrationInterface {
  name = 'LineOperations1792750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "catalog_work_centers" ADD COLUMN "usual_cost" numeric(14,4)`,
    );
    await queryRunner.query(
      `ALTER TABLE "catalog_work_centers" ADD COLUMN "usual_cost_per" character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_order_operations" ALTER COLUMN "work_center_id" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The old column cannot be empty: a step off the list points at nothing.
    await queryRunner.query(
      `UPDATE "work_order_operations" SET "work_center_id" = '00000000-0000-0000-0000-000000000000' WHERE "work_center_id" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_order_operations" ALTER COLUMN "work_center_id" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "catalog_work_centers" DROP COLUMN "usual_cost_per"`,
    );
    await queryRunner.query(
      `ALTER TABLE "catalog_work_centers" DROP COLUMN "usual_cost"`,
    );
  }
}
