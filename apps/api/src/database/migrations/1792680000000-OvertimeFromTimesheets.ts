import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Overtime comes from timesheets: the shop's weekly rest day, and a mark on
 * payroll lines whose overtime someone typed. Lines that already hold overtime
 * were all typed, so they are marked and a refresh keeps them.
 *
 * Also lets a shop's first overhead rate come from a starter template.
 */
export class OvertimeFromTimesheets1792680000000 implements MigrationInterface {
  name = 'OvertimeFromTimesheets1792680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "payroll_settings"
        ADD "weekly_rest_day" smallint DEFAULT 0,
        ADD CONSTRAINT "chk_payroll_settings_weekly_rest_day"
          CHECK ("weekly_rest_day" IS NULL OR "weekly_rest_day" BETWEEN 0 AND 6)
    `);
    await queryRunner.query(`
      ALTER TABLE "payroll_run_lines"
        ADD "overtime_overridden" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      UPDATE "payroll_run_lines"
         SET "overtime_overridden" = true
       WHERE "overtime_hours" > 0 OR "overtime_hours_premium" > 0
    `);
    await queryRunner.query(`
      ALTER TABLE "costing_policies"
        DROP CONSTRAINT "chk_costing_policies_default_overhead_source",
        ADD CONSTRAINT "chk_costing_policies_default_overhead_source"
          CHECK ("default_overhead_source" IS NULL OR "default_overhead_source" IN ('BOOKS', 'TYPED', 'STARTER'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "costing_policies"
         SET "default_overhead_source" = 'TYPED'
       WHERE "default_overhead_source" = 'STARTER'
    `);
    await queryRunner.query(`
      ALTER TABLE "costing_policies"
        DROP CONSTRAINT "chk_costing_policies_default_overhead_source",
        ADD CONSTRAINT "chk_costing_policies_default_overhead_source"
          CHECK ("default_overhead_source" IS NULL OR "default_overhead_source" IN ('BOOKS', 'TYPED'))
    `);
    await queryRunner.query(
      `ALTER TABLE "payroll_run_lines" DROP COLUMN "overtime_overridden"`,
    );
    await queryRunner.query(`
      ALTER TABLE "payroll_settings"
        DROP CONSTRAINT "chk_payroll_settings_weekly_rest_day",
        DROP COLUMN "weekly_rest_day"
    `);
  }
}
