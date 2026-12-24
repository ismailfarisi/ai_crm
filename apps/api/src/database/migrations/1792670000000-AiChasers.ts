import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Follow-ups the AI drafts for open quotes and overdue invoices
 * (`ai_chasers`), each waiting for a person's YES before it is sent.
 */
export class AiChasers1792670000000 implements MigrationInterface {
  name = 'AiChasers1792670000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "ai_chasers" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"tenant_id" uuid NOT NULL, ` +
        `"subject_type" character varying(20) NOT NULL, ` +
        `"subject_id" uuid NOT NULL, ` +
        `"stage" smallint NOT NULL, ` +
        `"status" character varying(20) NOT NULL, ` +
        `"to_email" character varying(255) NOT NULL, ` +
        `"subject" character varying(300), ` +
        `"body" text, ` +
        `"model" character varying(120), ` +
        `"reason" character varying(300), ` +
        `"sent_at" TIMESTAMP WITH TIME ZONE, ` +
        `"sent_by" uuid, ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_ai_chasers" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_ai_chasers_subject_stage" ON "ai_chasers" ("tenant_id", "subject_type", "subject_id", "stage")`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_chasers" ENABLE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_chasers" FORCE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `CREATE POLICY tenant_isolation_policy ON "ai_chasers" FOR ALL ` +
        `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
        `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_chasers"`);
  }
}
