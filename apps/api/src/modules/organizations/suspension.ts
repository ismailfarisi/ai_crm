import { Raw, type EntityManager, type FindOperator } from 'typeorm';

/**
 * A platform admin suspends a company by setting `organizations.suspended_at`.
 *
 * People are stopped at sign-in and on every request (JwtStrategy). What runs
 * with nobody signed in is stopped here: AI calls, incoming chat, automations
 * (through `BillingService.restrictionFor`), and the schedules that message
 * people or read mailboxes. Links a company's customers already hold keep
 * working, so a customer can still pay an invoice.
 */

export const COMPANY_SUSPENDED =
  'Your company’s access to Kerf is suspended. Contact Kerf support.';

/** For raw SQL: `tenant_id NOT IN (${SUSPENDED_IDS})`. */
export const SUSPENDED_IDS =
  'SELECT "id" FROM "organizations" WHERE "suspended_at" IS NOT NULL';

/** For a `where` on a tenant column: `{ tenantId: notSuspended() }`. */
export const notSuspended = (): FindOperator<string> =>
  Raw(
    (column) => `${column} NOT IN (${SUSPENDED_IDS})`,
  ) as FindOperator<string>;

export async function isSuspended(
  manager: EntityManager,
  organizationId: string,
): Promise<boolean> {
  const rows: unknown[] = await manager.query(
    `${SUSPENDED_IDS} AND "id" = $1`,
    [organizationId],
  );
  return rows.length > 0;
}
