import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quote lines used to carry catalog costs in the organisation's base currency
 * whatever currency the quote was in. Costs are now kept in the quote's own
 * currency and converted back wherever a job or a report reads them, so an
 * older quote in another currency would be converted once too often. This
 * restates those costs, and only them: prices, totals and dates stay as sent.
 *
 * The rate is the one the reader uses: the first invoice's booked rate, else
 * the rate on the day of the order, else today's. A quote whose currency has
 * no rate is left alone; it cannot be accepted, and its next save costs it
 * again.
 *
 * The arithmetic is written out here, not imported, so that a later change to
 * the app cannot change what this migration did.
 */
const AMOUNTS = [
  'totalCost',
  'materialCost',
  'machineCost',
  'laborCost',
  'toolingCost',
  'overheadCost',
  'boughtInCost',
] as const;

type Cost = Record<string, unknown>;
interface Line {
  cost?: Cost | null;
  [key: string]: unknown;
}

const round = (n: number, places: number) => {
  const scale = 10 ** places;
  return Math.round((n + Number.EPSILON) * scale) / scale;
};

function convert(cost: Cost, factor: number): Cost {
  const next: Cost = { ...cost };
  if (next.unitCost != null)
    next.unitCost = round(Number(next.unitCost) * factor, 4);
  for (const key of AMOUNTS) {
    if (next[key] != null) next[key] = round(Number(next[key]) * factor, 2);
  }
  return next;
}

export class ConvertLegacyQuoteCosts1792650000000 implements MigrationInterface {
  name = 'ConvertLegacyQuoteCosts1792650000000';

  up(db: QueryRunner): Promise<void> {
    return this.restate(db, (rate) => 1 / rate);
  }

  down(db: QueryRunner): Promise<void> {
    return this.restate(db, (rate) => rate);
  }

  private async restate(
    db: QueryRunner,
    factorFor: (rate: number) => number,
  ): Promise<void> {
    const quotes = (await db.query(`
      SELECT q."id", q."items",
             COALESCE(inv."fx_rate", on_order."rate", latest."rate") AS "rate"
        FROM "quotes" q
        JOIN "organizations" o ON o."id" = q."tenant_id"
        LEFT JOIN LATERAL (
          SELECT i."fx_rate" FROM "invoices" i
           WHERE i."quote_id" = q."id" AND i."tenant_id" = q."tenant_id"
             AND i."status" <> 'CANCELLED'
           ORDER BY i."issued_at" ASC NULLS LAST, i."id" ASC
           LIMIT 1
        ) inv ON true
        LEFT JOIN LATERAL (
          SELECT r."rate" FROM "fx_rates" r
            JOIN "sales_orders" so
              ON so."quote_id" = q."id" AND so."tenant_id" = q."tenant_id"
           WHERE r."tenant_id" = q."tenant_id"
             AND r."currency" = UPPER(q."currency")
             AND r."rate_date" <= (so."createdAt" AT TIME ZONE 'UTC')::date
           ORDER BY r."rate_date" DESC
           LIMIT 1
        ) on_order ON true
        LEFT JOIN LATERAL (
          SELECT r."rate" FROM "fx_rates" r
           WHERE r."tenant_id" = q."tenant_id"
             AND r."currency" = UPPER(q."currency")
             AND r."rate_date" <= (now() AT TIME ZONE 'UTC')::date
           ORDER BY r."rate_date" DESC
           LIMIT 1
        ) latest ON true
       WHERE UPPER(TRIM(q."currency")) <> UPPER(TRIM(o."base_currency"))
         AND jsonb_path_exists(q."items", '$[*].cost.totalCost')
    `)) as { id: string; items: Line[]; rate: string | null }[];

    for (const quote of quotes) {
      const rate = Number(quote.rate);
      if (!(rate > 0) || rate === 1) continue;
      const factor = factorFor(rate);
      const items = quote.items.map((line) =>
        line.cost ? { ...line, cost: convert(line.cost, factor) } : line,
      );
      await db.query(
        `UPDATE "quotes" SET "items" = $1::jsonb WHERE "id" = $2`,
        [JSON.stringify(items), quote.id],
      );
    }
  }
}
