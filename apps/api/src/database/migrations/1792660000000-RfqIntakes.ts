import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The RFQ inbox reader's log (`rfq_intakes`): one row per inbound email
 * thread it has read, so a thread is turned into a draft quote at most once.
 */
export class RfqIntakes1792660000000 implements MigrationInterface {
  name = 'RfqIntakes1792660000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "rfq_intakes" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"tenant_id" uuid NOT NULL, ` +
        `"email_thread_id" uuid NOT NULL, ` +
        `"email_message_id" uuid NOT NULL, ` +
        `"status" character varying(20) NOT NULL, ` +
        `"quote_id" uuid, ` +
        `"reason" character varying(500), ` +
        `"model" character varying(120), ` +
        `"attempts" integer NOT NULL DEFAULT 1, ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_rfq_intakes" PRIMARY KEY ("id"), ` +
        `CONSTRAINT "FK_rfq_intakes_thread" FOREIGN KEY ("email_thread_id") REFERENCES "email_threads"("id") ON DELETE CASCADE, ` +
        `CONSTRAINT "FK_rfq_intakes_quote" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_rfq_intakes_tenant_thread" ON "rfq_intakes" ("tenant_id", "email_thread_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "rfq_intakes" ENABLE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `ALTER TABLE "rfq_intakes" FORCE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `CREATE POLICY tenant_isolation_policy ON "rfq_intakes" FOR ALL ` +
        `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
        `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "rfq_intakes"`);
  }
}
