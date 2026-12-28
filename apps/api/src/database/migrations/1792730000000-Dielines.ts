import { MigrationInterface, QueryRunner } from 'typeorm';

/** Die lines: a box described well enough to draw, and who approved it for cutting. */
export class Dielines1792730000000 implements MigrationInterface {
  name = 'Dielines1792730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "dielines" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "number" character varying(60) NOT NULL,
        "title" character varying(120) NOT NULL,
        "style" character varying(30) NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'DRAFT',
        "source" character varying(20) NOT NULL,
        "revision" integer NOT NULL DEFAULT 1,
        "spec" jsonb NOT NULL,
        "size_label" character varying(80) NOT NULL DEFAULT '',
        "ready" boolean NOT NULL DEFAULT false,
        "request" text,
        "not_covered" jsonb NOT NULL DEFAULT '[]',
        "unconfirmed_sizes" jsonb NOT NULL DEFAULT '[]',
        "quote_id" uuid,
        "model" character varying(120),
        "approved_drawing" jsonb,
        "approved_by_id" uuid,
        "approved_by_name" character varying(200),
        "approved_at" TIMESTAMP WITH TIME ZONE,
        "created_by_id" uuid,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_dielines_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_dielines_status" CHECK ("status" IN ('DRAFT', 'APPROVED')),
        CONSTRAINT "CHK_dielines_source" CHECK ("source" IN ('REQUEST', 'QUOTE', 'MANUAL')),
        CONSTRAINT "CHK_dielines_approved" CHECK (("status" = 'APPROVED') = ("approved_drawing" IS NOT NULL)),
        CONSTRAINT "FK_dielines_tenant" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_dielines_quote" FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_dielines_tenant_number" ON "dielines" ("tenant_id", "number")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_dielines_tenant_updated" ON "dielines" ("tenant_id", "updatedAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_dielines_quote" ON "dielines" ("quote_id")`,
    );
    await queryRunner.query(`ALTER TABLE "dielines" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE "dielines" FORCE ROW LEVEL SECURITY`);
    await queryRunner.query(
      `CREATE POLICY tenant_isolation_policy ON "dielines" FOR ALL ` +
        `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
        `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "dielines"`);
  }
}
