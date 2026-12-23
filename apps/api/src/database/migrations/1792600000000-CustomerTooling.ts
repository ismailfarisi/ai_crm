import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The tooling each customer has paid for (`customer_tooling`): a cutting die
 * or foil block charged on an accepted quote is theirs, so a repeat order is
 * costed without charging it again.
 */
export class CustomerTooling1792600000000 implements MigrationInterface {
  name = 'CustomerTooling1792600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "customer_tooling" (` +
        `"id" uuid NOT NULL DEFAULT uuid_generate_v4(), ` +
        `"tenant_id" uuid NOT NULL, ` +
        `"customer_id" uuid NOT NULL, ` +
        `"tooling_id" uuid NOT NULL, ` +
        `"quote_id" uuid, ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_customer_tooling" PRIMARY KEY ("id"), ` +
        `CONSTRAINT "FK_customer_tooling_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE, ` +
        `CONSTRAINT "FK_customer_tooling_tooling" FOREIGN KEY ("tooling_id") REFERENCES "catalog_tooling"("id") ON DELETE CASCADE, ` +
        `CONSTRAINT "FK_customer_tooling_quote" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_customer_tooling_customer_tool" ON "customer_tooling" ("tenant_id", "customer_id", "tooling_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_tooling" ENABLE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `ALTER TABLE "customer_tooling" FORCE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `CREATE POLICY tenant_isolation_policy ON "customer_tooling" FOR ALL ` +
        `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
        `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "customer_tooling"`);
  }
}
