import { DOCUMENT_TIME_ZONE, invoiceOverdueCutoff } from '@saas/shared';
import type { Repository } from 'typeorm';
import type { Invoice } from './entities/invoice.entity';
import { Quote, QuoteStatus } from './entities/quote.entity';

export async function quoteSummary(
  repo: Repository<Quote>,
  tenant: string,
  currency: string,
) {
  // Restrict the list projection explicitly. Neither costs nor acceptance tokens
  // are needed by a dashboard, including for users who may otherwise see them.
  const waiting = (
    status: QuoteStatus,
    take: number,
    direction: 'ASC' | 'DESC',
  ) =>
    repo
      .createQueryBuilder('q')
      .select([
        'q.id',
        'q.quoteNumber',
        'q.title',
        'q.customerName',
        'q.totalAmount',
        'q.currency',
        'q.createdAt',
        'q.updatedAt',
      ])
      .where(
        'q.tenant_id = :tenant AND q.status = :status AND q.superseded_at IS NULL',
        { tenant, status },
      )
      .orderBy('q.updatedAt', direction)
      .addOrderBy('q.id', 'ASC')
      .take(take)
      .getMany();

  const [totals, approvals, drafts] = await Promise.all([
    repo.query<
      Array<{
        won: number;
        lost: number;
        approvals: number;
        other: number;
        amount: string;
        drafts: number;
      }>
    >(
      `WITH scoped AS (
        SELECT status, accepted_at, currency, "totalAmount",
          status = 'AWAITING_APPROVAL' AND superseded_at IS NULL AS waiting,
          status = 'DRAFT' AND superseded_at IS NULL AS draft
        FROM quotes WHERE tenant_id = $1
      )
      SELECT count(*) FILTER (WHERE status = 'APPROVED' AND accepted_at IS NOT NULL)::int AS won,
        count(*) FILTER (WHERE status = 'REJECTED')::int AS lost,
        count(*) FILTER (WHERE waiting)::int AS approvals,
        count(*) FILTER (WHERE waiting AND currency <> $2)::int AS other,
        coalesce(sum("totalAmount") FILTER (WHERE waiting AND currency = $2), 0) AS amount,
        count(*) FILTER (WHERE draft)::int AS drafts
      FROM scoped`,
      [tenant, currency],
    ),
    waiting(QuoteStatus.AWAITING_APPROVAL, 5, 'ASC'),
    waiting(QuoteStatus.DRAFT, 3, 'DESC'),
  ]);
  const [row] = totals;
  const decided = row.won + row.lost;
  return {
    currency,
    winRate: {
      won: row.won,
      decided,
      percentage: decided ? Math.round((row.won * 100) / decided) : 0,
    },
    approvals: {
      count: row.approvals,
      amount: Number(row.amount),
      otherCurrencies: row.other,
      items: approvals,
    },
    drafts: { count: row.drafts, items: drafts },
  };
}

export async function invoiceSummary(
  repo: Repository<Invoice>,
  tenant: string,
  currency: string,
  now = new Date(),
) {
  const [overdue, series] = await Promise.all([
    repo.query<Array<{ count: number; other: number; amount: string }>>(
      `SELECT count(*)::int AS count,
        count(*) FILTER (WHERE currency <> $2)::int AS other,
        coalesce(sum(greatest(0, amount - coalesce(paid_amount, 0)
          - coalesce(credited_amount, 0) + coalesce(refunded_amount, 0)))
          FILTER (WHERE currency = $2), 0) AS amount
      FROM invoices WHERE tenant_id = $1 AND status IN ('ISSUED','PARTIALLY_PAID')
        AND due_date < $3`,
      [tenant, currency, invoiceOverdueCutoff(now)],
    ),
    repo.query<Month[]>(
      `WITH period AS (
        SELECT date_trunc('month', $3::timestamptz AT TIME ZONE $4) AS current_month
      ), months AS (
        SELECT generate_series(current_month - interval '23 months', current_month, interval '1 month') AS m FROM period
      ), revenue AS (
        SELECT date_trunc('month', issued_at AT TIME ZONE $4) AS m,
          sum(amount) FILTER (WHERE currency = $2) AS value,
          count(*) FILTER (WHERE currency <> $2)::int AS other
        FROM invoices, period WHERE tenant_id = $1 AND status <> 'CANCELLED'
          AND issued_at >= ((current_month - interval '23 months') AT TIME ZONE $4)
          AND issued_at < ((current_month + interval '1 month') AT TIME ZONE $4)
        GROUP BY 1
      )
      SELECT to_char(m, 'Mon') AS month, to_char(m, 'Mon YYYY') AS label,
        coalesce(value, 0) AS value, coalesce(other, 0) AS other
      FROM months LEFT JOIN revenue USING (m) ORDER BY m`,
      [tenant, currency, now, DOCUMENT_TIME_ZONE],
    ),
  ]);
  type Month = { month: string; label: string; value: string; other: number };
  return {
    currency,
    overdue: {
      count: overdue[0].count,
      amount: Number(overdue[0].amount),
      otherCurrencies: overdue[0].other,
    },
    revenue: {
      series: series.map(({ month, label, value }: Month) => ({
        month,
        label,
        value: Number(value),
      })),
      otherCurrencies: series.reduce(
        (n: number, row: Month) => n + row.other,
        0,
      ),
    },
  };
}
