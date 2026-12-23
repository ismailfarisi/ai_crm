import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A quote's acceptance link used to expire at the moment its valid-until date
 * is stored as, UTC midnight, which is 04:00 in Dubai: a quote valid until
 * 31 Dec closed four hours into 31 Dec. Links are now sent to run to the end
 * of that day in UAE time (see quoteValidityEndsAt in @saas/shared).
 *
 * Links already sent that copied the valid-until date are moved to the end of
 * that same UAE day, so they behave as newly sent ones do. A link sent with
 * the default window (no valid-until date, or one already past) is untouched.
 */
export class QuoteAcceptanceLastDay1792561000000 implements MigrationInterface {
  name = 'QuoteAcceptanceLastDay1792561000000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `UPDATE "quotes"
          SET "acceptance_expires_at" =
                ((("valid_until" AT TIME ZONE 'Asia/Dubai')::date + 1)::timestamp AT TIME ZONE 'Asia/Dubai')
                - interval '1 millisecond'
        WHERE "acceptance_expires_at" IS NOT NULL
          AND "valid_until" IS NOT NULL
          AND "acceptance_expires_at" = "valid_until"`,
    );
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(
      `UPDATE "quotes"
          SET "acceptance_expires_at" = "valid_until"
        WHERE "acceptance_expires_at" IS NOT NULL
          AND "valid_until" IS NOT NULL
          AND "acceptance_expires_at" =
                ((("valid_until" AT TIME ZONE 'Asia/Dubai')::date + 1)::timestamp AT TIME ZONE 'Asia/Dubai')
                - interval '1 millisecond'`,
    );
  }
}
