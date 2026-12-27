import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = ['e_invoices', 'e_invoice_settings'];

/**
 * UAE e-invoicing: the PINT AE file made from each invoice or credit note and
 * where it stands with the provider, how the tenant e-invoices, and what each
 * customer is legally registered as, which the file must state.
 */
export class EInvoicing1792720000000 implements MigrationInterface {
  name = 'EInvoicing1792720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "e_invoices" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "document_type" character varying(20) NOT NULL,
        "document_id" uuid NOT NULL,
        "document_number" character varying(60) NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'READY',
        "credit_reason" character varying(20),
        "xml" text NOT NULL,
        "reference" character varying(120),
        "message" text,
        "sent_at" TIMESTAMP WITH TIME ZONE,
        "created_by_id" uuid,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_e_invoices_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_e_invoices_document_type" CHECK ("document_type" IN ('INVOICE', 'CREDIT_NOTE')),
        CONSTRAINT "CHK_e_invoices_status" CHECK ("status" IN ('READY', 'SENT', 'ACCEPTED', 'REJECTED')),
        CONSTRAINT "FK_e_invoices_tenant" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_e_invoices_document" ON "e_invoices" ("tenant_id", "document_type", "document_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "e_invoice_settings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "legal_id_type" character varying(3) NOT NULL,
        "legal_id_authority" character varying(120),
        "start_date" date NOT NULL,
        "provider_name" character varying(120),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_e_invoice_settings_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_e_invoice_settings_legal_id_type" CHECK ("legal_id_type" IN ('TL', 'EID', 'PAS', 'CD')),
        CONSTRAINT "FK_e_invoice_settings_tenant" FOREIGN KEY ("tenant_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_e_invoice_settings_tenant" ON "e_invoice_settings" ("tenant_id")`,
    );
    for (const table of TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `CREATE POLICY tenant_isolation_policy ON "${table}" FOR ALL ` +
          `USING (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) ` +
          `WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR "tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
      );
    }
    await queryRunner.query(`
      ALTER TABLE "customers"
        ADD COLUMN "legalIdType" character varying(3),
        ADD COLUMN "legalId" character varying(60),
        ADD COLUMN "legalIdAuthority" character varying(120),
        ADD CONSTRAINT "CHK_customers_legal_id_type" CHECK ("legalIdType" IS NULL OR "legalIdType" IN ('TL', 'EID', 'PAS', 'CD'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "customers"
        DROP CONSTRAINT "CHK_customers_legal_id_type",
        DROP COLUMN "legalIdAuthority",
        DROP COLUMN "legalId",
        DROP COLUMN "legalIdType"
    `);
    await queryRunner.query(`DROP TABLE "e_invoice_settings"`);
    await queryRunner.query(`DROP TABLE "e_invoices"`);
  }
}
