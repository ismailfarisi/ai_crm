import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Every tenant gets a 0% `ZERO` sales and purchase code at sign-up. A UAE
 * tenant that turned VAT on was then also given `ZR` (zero rated) for both,
 * so its pickers offered "No tax (0%)" and "Zero rated" side by side — two
 * names for one treatment. Seeding the UAE codes now deactivates the sign-up
 * code; this does the same for tenants seeded before that.
 *
 * Only a `ZERO` code nothing refers to is deactivated (no rule, catalog item,
 * recurring expense, claim, bill, credit note line, quote or invoice carries it),
 * and only where an active `ZR` of the same kind stands beside it. Nothing is
 * deleted; the tax settings screen can turn a code back on.
 *
 * `down` changes nothing: which codes were active before cannot be told apart
 * from codes a tenant deactivated itself, and an inactive duplicate is
 * harmless.
 */
export class RetireDuplicateZeroTaxCodes1792630000000
  implements MigrationInterface
{
  name = 'RetireDuplicateZeroTaxCodes1792630000000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `UPDATE "tax_codes" z SET "is_active" = false
       WHERE z."code" = 'ZERO' AND z."rate" = 0
         AND z."is_reverse_charge" = false AND z."is_active" = true
         AND EXISTS (SELECT 1 FROM "tax_codes" zr
                     WHERE zr."tenant_id" = z."tenant_id" AND zr."kind" = z."kind"
                       AND zr."code" = 'ZR' AND zr."is_active" = true)
         AND NOT EXISTS (SELECT 1 FROM "tax_rules" r WHERE r."tax_code_id" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "catalog_items" c WHERE c."tax_code_id" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "recurring_expenses" re WHERE re."taxCodeId" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "expense_claims" ec WHERE ec."taxCodeId" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "supplier_bills" b WHERE b."tax_code_id" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "credit_note_lines" cn WHERE cn."tax_code_id" = z."id")
         AND NOT EXISTS (SELECT 1 FROM "quotes" q
                         WHERE q."tenant_id" = z."tenant_id"
                           AND q."items"::text LIKE '%' || z."id"::text || '%')
         AND NOT EXISTS (SELECT 1 FROM "invoices" i
                         WHERE i."tenant_id" = z."tenant_id"
                           AND (i."items"::text LIKE '%' || z."id"::text || '%'
                                OR COALESCE(i."tax_breakdown"::text, '') LIKE '%' || z."id"::text || '%'))`,
    );
  }

  async down(): Promise<void> {
    // Intentionally empty; see the class comment.
  }
}
