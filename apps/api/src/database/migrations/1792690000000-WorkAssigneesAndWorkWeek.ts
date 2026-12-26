import { MigrationInterface, QueryRunner } from 'typeorm';

/** Who a job or a step is given to, and when each organisation works. */
export class WorkAssigneesAndWorkWeek1792690000000 implements MigrationInterface {
  name = 'WorkAssigneesAndWorkWeek1792690000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['work_orders', 'work_order_operations']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "assignee_id" uuid, ` +
          `ADD CONSTRAINT "FK_${table}_assignee" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD "work_week" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN "work_week"`,
    );
    for (const table of ['work_order_operations', 'work_orders']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "assignee_id"`,
      );
    }
  }
}
