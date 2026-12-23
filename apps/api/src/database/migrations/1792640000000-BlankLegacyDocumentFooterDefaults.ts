import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Templates saved from the template studio copied the old built-in footer
 * defaults, so every quote, invoice and packing slip printed "Thank you for
 * your business." and "Payment due within 30 days of issue date." whether or
 * not anyone wrote them (a 50% advance quote said net 30). The defaults are
 * now blank; a saved template still holding the exact old default text is
 * blanked the same way. Text a shop typed itself is untouched.
 *
 * Down is a no-op: a blank footer cannot be told apart from one a shop
 * cleared on purpose.
 */
export class BlankLegacyDocumentFooterDefaults1792640000000 implements MigrationInterface {
  name = 'BlankLegacyDocumentFooterDefaults1792640000000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `UPDATE "document_templates"
          SET "config" = jsonb_set("config", '{footer,notes}', '""'::jsonb)
        WHERE "config" #>> '{footer,notes}' = 'Thank you for your business.'`,
    );
    await db.query(
      `UPDATE "document_templates"
          SET "config" = jsonb_set("config", '{footer,paymentTerms}', '""'::jsonb)
        WHERE "config" #>> '{footer,paymentTerms}' = 'Payment due within 30 days of issue date.'`,
    );
  }

  async down(): Promise<void> {
    // Nothing to restore; see above.
  }
}
