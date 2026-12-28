import type { EntityManager } from 'typeorm';
import { todayInDubai } from '@saas/shared';

/**
 * Registry of per-tenant number sequences backed by the `tenant_sequences`
 * table (see migration 1786100000000). Deliberately not a TypeORM entity —
 * it's accessed only via raw upserts, so `migration:generate` never sees it
 * and can't propose "fixing" it.
 */
export type TenantSequenceName =
  | 'quote_number'
  | 'invoice_number'
  | 'claim_number'
  // Pre-allocated for the rest of the roadmap. Adding a name costs nothing —
  // rows are created on demand by the upsert below, so an unused name never
  // writes one — and declaring them together avoids six branches each editing
  // this same line.
  | 'purchase_order_number'
  | 'goods_receipt_number'
  | 'bill_number'
  | 'sales_order_number'
  | 'work_order_number'
  | 'credit_note_number'
  | 'delivery_note_number'
  | 'employee_number'
  | 'payroll_run_number'
  | 'settlement_number'
  | 'journal_number'
  | 'dieline_number';

/**
 * Sequences that keep counting across years. Everything else restarts at 1 on
 * the first number of a new year, because its number shows the year
 * (`INV-2027-0001`). An employee number is an identity, not a document of the
 * year, so it never restarts.
 */
const CONTINUOUS_SEQUENCES: ReadonlySet<TenantSequenceName> = new Set([
  'employee_number',
]);

/**
 * The year a document is numbered in: the calendar year in Dubai, not the
 * server's clock (UTC), so a quote raised at 00:30 on 1 January in the UAE is
 * a quote of the new year.
 */
export function documentYear(now: Date = new Date()): number {
  return Number(todayInDubai(now).slice(0, 4));
}

/** A value from a tenant sequence and the year it was allocated in. */
export interface AllocatedSequence {
  value: number;
  year: number;
}

/**
 * Atomically allocates the next value for (tenantId, sequenceName), and the
 * year it belongs to.
 *
 * A yearly sequence restarts at 1 on its first allocation of a new year, so
 * numbers read `QT-2027-0001` and not `QT-2027-0143`. It restarts only while
 * its number still shows the year: a tenant pattern without `{Y}` keeps one
 * running count, because restarting it would reissue numbers already used.
 * A row from before years were tracked (`period_year` NULL) carries on
 * counting and is stamped with this year.
 *
 * The year only moves forward. Two allocations racing across midnight on
 * 31 December can reach the row out of order: one that read 2026 from the
 * clock but commits after a 2027 number carries on the 2027 count and is
 * numbered in 2027 (the returned year is the row's, never the caller's), so
 * it can neither restart the count backwards nor reissue a number.
 *
 * Plain function (no DI) so it works from a Nest service's `repository.manager`
 * and from the DI-free Temporal activity's `AppDataSource.manager` alike.
 */
export async function allocateNextSequence(
  manager: EntityManager,
  tenantId: string,
  sequenceName: TenantSequenceName,
  now: Date = new Date(),
): Promise<AllocatedSequence> {
  const year = documentYear(now);
  const yearly = !CONTINUOUS_SEQUENCES.has(sequenceName);
  const rows: Array<{ current_value: number; period_year?: number | null }> =
    await manager.query(
      `INSERT INTO "tenant_sequences" ("tenant_id", "sequence_name", "current_value", "period_year")
     VALUES ($1, $2, 1, $3)
     ON CONFLICT ("tenant_id", "sequence_name")
     DO UPDATE SET
       "current_value" = CASE
         WHEN $4::boolean
          AND "tenant_sequences"."period_year" IS NOT NULL
          AND EXCLUDED."period_year" > "tenant_sequences"."period_year"
          AND ("tenant_sequences"."number_pattern" IS NULL OR "tenant_sequences"."number_pattern" LIKE '%{Y}%')
         THEN 1
         ELSE "tenant_sequences"."current_value" + 1
       END,
       "period_year" = GREATEST("tenant_sequences"."period_year", EXCLUDED."period_year"),
       "updated_at" = now()
     RETURNING "current_value", "period_year"`,
      [tenantId, sequenceName, year, yearly],
    );
  return {
    value: Number(rows[0].current_value),
    year: Number(rows[0].period_year ?? year),
  };
}

/** {@link allocateNextSequence} for callers that only need the integer. */
export async function allocateNextSequenceValue(
  manager: EntityManager,
  tenantId: string,
  sequenceName: TenantSequenceName,
): Promise<number> {
  return (await allocateNextSequence(manager, tenantId, sequenceName)).value;
}

/**
 * Non-mutating "what would the next value be" — for preview-only call sites.
 * Knows about the yearly restart, so on 1 January it previews 1, not the
 * count carried over from last year.
 */
export async function peekNextSequence(
  manager: EntityManager,
  tenantId: string,
  sequenceName: TenantSequenceName,
  now: Date = new Date(),
): Promise<AllocatedSequence> {
  const year = documentYear(now);
  const rows: Array<{
    current_value: number;
    period_year?: number | null;
    number_pattern?: string | null;
  }> = await manager.query(
    `SELECT "current_value", "period_year", "number_pattern" FROM "tenant_sequences" WHERE "tenant_id" = $1 AND "sequence_name" = $2`,
    [tenantId, sequenceName],
  );
  const row = rows[0];
  if (!row) return { value: 1, year };
  const storedYear = row.period_year == null ? null : Number(row.period_year);
  const restarts =
    !CONTINUOUS_SEQUENCES.has(sequenceName) &&
    storedYear !== null &&
    year > storedYear &&
    (!row.number_pattern || row.number_pattern.includes('{Y}'));
  return {
    value: restarts ? 1 : Number(row.current_value ?? 0) + 1,
    year: storedYear !== null && storedYear > year ? storedYear : year,
  };
}

/** {@link peekNextSequence} for callers that only need the integer. */
export async function peekNextSequenceValue(
  manager: EntityManager,
  tenantId: string,
  sequenceName: TenantSequenceName,
): Promise<number> {
  return (await peekNextSequence(manager, tenantId, sequenceName)).value;
}

export function formatSequenceNumber(
  prefix: string,
  value: number,
  pad = 4,
  year: number = documentYear(),
): string {
  return `${prefix}-${year}-${String(value).padStart(pad, '0')}`;
}

/**
 * Renders a tenant's custom number pattern (tenant_sequences.number_pattern,
 * migration 1791700000000). Tokens: `{Y}` = the document's 4-digit year, `{N}` =
 * raw value, `{N:k}` = value zero-padded to k digits. Everything else is
 * literal. `INV{N:4}` → `INV1035`; `{N:5}` → `00723`.
 */
export function renderNumberPattern(
  pattern: string,
  value: number,
  year: number = documentYear(),
): string {
  return pattern
    .replace(/\{Y\}/g, String(year))
    .replace(/\{N(?::(\d+))?\}/g, (_m, p) =>
      p ? String(value).padStart(Number(p), '0') : String(value),
    );
}

/**
 * Formats an allocated sequence value with the tenant's `number_pattern`
 * when the sequence row carries one, otherwise the default
 * `PREFIX-YYYY-NNNN` shape. Identical to formatSequenceNumber for every
 * sequence that has no pattern set, so existing tenants are unaffected.
 *
 * Pass what {@link allocateNextSequence} returned, so the number carries the
 * year it was allocated in even if the clock has since passed midnight on
 * 31 December. A bare integer is formatted in the current year.
 */
export async function formatTenantSequenceNumber(
  manager: EntityManager,
  tenantId: string,
  sequenceName: TenantSequenceName,
  fallbackPrefix: string,
  allocated: number | AllocatedSequence,
  pad = 4,
): Promise<string> {
  const { value, year } =
    typeof allocated === 'number'
      ? { value: allocated, year: documentYear() }
      : allocated;
  const rows: Array<{ number_pattern: string | null }> = await manager.query(
    `SELECT "number_pattern" FROM "tenant_sequences" WHERE "tenant_id" = $1 AND "sequence_name" = $2`,
    [tenantId, sequenceName],
  );
  const pattern = rows[0]?.number_pattern;
  return pattern
    ? renderNumberPattern(pattern, value, year)
    : formatSequenceNumber(fallbackPrefix, value, pad, year);
}
