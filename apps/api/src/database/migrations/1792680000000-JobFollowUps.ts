import { MigrationInterface, QueryRunner } from 'typeorm';

/** Questions the AI plans and asks staff about production jobs (`job_follow_ups`). */
export class JobFollowUps1792680000000 implements MigrationInterface {
  name = 'JobFollowUps1792680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "job_follow_ups" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"tenant_id" uuid NOT NULL, ` +
        `"work_order_id" uuid NOT NULL, ` +
        `"status" character varying(12) NOT NULL, ` +
        `"ask_at" TIMESTAMP WITH TIME ZONE NOT NULL, ` +
        `"question" text, ` +
        `"reason" text, ` +
        `"board_state" character varying(64) NOT NULL, ` +
        `"user_id" uuid, ` +
        `"provider" character varying(30), ` +
        `"asked_at" TIMESTAMP WITH TIME ZONE, ` +
        `"reply" text, ` +
        `"answered_at" TIMESTAMP WITH TIME ZONE, ` +
        `"health" character varying(12), ` +
        `"progress_pct" smallint, ` +
        `"summary" text, ` +
        `"expected_finish" date, ` +
        `"model" character varying(120), ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_job_follow_ups" PRIMARY KEY ("id"), ` +
        `CONSTRAINT "FK_job_follow_ups_work_order" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE CASCADE)`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_job_follow_ups_job" ON "job_follow_ups" ("tenant_id", "work_order_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_job_follow_ups_open" ON "job_follow_ups" ("tenant_id", "work_order_id") WHERE "status" IN ('PLANNED', 'ASKED')`,
    );
    await queryRunner.query(
      `ALTER TABLE "job_follow_ups" ENABLE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `ALTER TABLE "job_follow_ups" FORCE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `CREATE POLICY tenant_isolation_policy ON "job_follow_ups" FOR ALL ` +
        `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
        `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "job_follow_ups"`);
  }
}
