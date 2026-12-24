import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, LessThanOrEqual, Not, Repository } from 'typeorm';
import {
  agingBucket,
  daysOverdue,
  AGING_BUCKETS,
  invoiceBalanceAsOf,
  LEDGER_ROLES,
  NORMAL_BALANCE,
  toBase,
  type BalanceSheetDto,
  type MarginReportDto,
  type MarginRowDto,
  type ProfitAndLossDto,
  type ReceivablesAgingDto,
  type StatementLineDto,
  utcDay,
} from '@saas/shared';
import {
  SalesOrder,
  SalesOrderLine,
} from '../orders/entities/sales-order.entity';
import { boughtInCosts, deliveredStockCosts } from '../orders/bought-in-cost';
import { WorkOrder } from '../production/entities/work-order.entity';
import {
  CreditNote,
  CreditNoteRefund,
} from '../credits/entities/credit-note.entity';
import { InvoicePayment } from '../quotes/entities/invoice-payment.entity';
import { Invoice, InvoiceStatus } from '../quotes/entities/invoice.entity';
import { Quote } from '../quotes/entities/quote.entity';
import { JournalEntry } from './entities/journal-entry.entity';
import { LedgerAccount } from './entities/ledger-account.entity';
import { baseCurrencyFor } from './fx';
import { LedgerService } from './ledger.service';
import { PayrollOutlookService } from './payroll-outlook.service';

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100);
const round2 = (n: number) => cents(n) / 100;

/**
 * Statements and management reports, read off the ledger and documents.
 *
 * Everything is in base currency. The statements come from journal lines
 * alone, so they agree with the trial balance by construction; the operational
 * reports (aging, margin) come from documents and say whether they reconcile.
 */
@Injectable()
export class ReportsService {
  constructor(
    @InjectRepository(JournalEntry)
    private readonly journal: Repository<JournalEntry>,
    @InjectRepository(LedgerAccount)
    private readonly accounts: Repository<LedgerAccount>,
    @InjectRepository(Invoice) private readonly invoices: Repository<Invoice>,
    @InjectRepository(CreditNote)
    private readonly creditNotes: Repository<CreditNote>,
    @InjectRepository(SalesOrder)
    private readonly orders: Repository<SalesOrder>,
    @InjectRepository(SalesOrderLine)
    private readonly orderLines: Repository<SalesOrderLine>,
    @InjectRepository(WorkOrder)
    private readonly workOrders: Repository<WorkOrder>,
    @InjectRepository(Quote) private readonly quotes: Repository<Quote>,
    private readonly ledger: LedgerService,
    private readonly payroll: PayrollOutlookService,
  ) {}

  private async balances(tenantId: string, where: object) {
    const [accounts, entries] = await Promise.all([
      this.ledger.list(tenantId),
      this.journal.find({ where: { tenantId, ...where } }),
    ]);
    const totals = new Map<string, number>();
    for (const entry of entries) {
      for (const line of entry.lines ?? []) {
        if (!line.ledgerAccountId) continue;
        totals.set(
          line.ledgerAccountId,
          (totals.get(line.ledgerAccountId) ?? 0) +
            cents(Number(line.debit ?? 0)) -
            cents(Number(line.credit ?? 0)),
        );
      }
    }
    const lines = accounts.map((account): StatementLineDto => {
      const debitMinusCredit = (totals.get(account.id) ?? 0) / 100;
      return {
        ledgerAccountId: account.id,
        code: account.code,
        name: account.name,
        type: account.type,
        parentId: account.parentId ?? null,
        amount: round2(
          NORMAL_BALANCE[account.type] === 'DEBIT'
            ? debitMinusCredit
            : -debitMinusCredit,
        ),
      };
    });
    // A parent that nets to zero stays when a child has a balance, so the
    // P&L can still show the group header the child is nested under.
    const parentsWithActivity = new Set(
      lines
        .filter((l) => l.parentId && cents(l.amount) !== 0)
        .map((l) => l.parentId),
    );
    return lines.filter(
      (line) =>
        cents(line.amount) !== 0 ||
        parentsWithActivity.has(line.ledgerAccountId),
    );
  }

  async profitAndLoss(
    tenantId: string,
    from: Date,
    to: Date,
  ): Promise<ProfitAndLossDto> {
    const lines = await this.balances(tenantId, {
      entryDate: Between(from, to),
    });
    const income = lines.filter((l) => l.type === 'INCOME');
    const expenses = lines.filter((l) => l.type === 'EXPENSE');
    const totalIncome = round2(income.reduce((s, l) => s + l.amount, 0));
    const totalExpenses = round2(expenses.reduce((s, l) => s + l.amount, 0));
    const netProfit = round2(totalIncome - totalExpenses);
    // Payroll posts on the last day of its month, so a report that ends
    // before then would show a profit nobody has made.
    const pendingPayroll = await this.payroll.pending(tenantId, from, to);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      baseCurrency: await baseCurrencyFor(this.journal.manager, tenantId),
      income,
      expenses,
      totalIncome,
      totalExpenses,
      netProfit,
      pendingPayroll,
      netProfitAfterPending: round2(
        netProfit - pendingPayroll.reduce((s, p) => s + p.amount, 0),
      ),
    };
  }

  /**
   * Assets against liabilities and equity at a date. Profit not yet closed
   * into retained earnings is shown as current earnings, which is what makes
   * the two sides agree.
   */
  async balanceSheet(tenantId: string, asOf: Date): Promise<BalanceSheetDto> {
    const lines = await this.balances(tenantId, {
      entryDate: LessThanOrEqual(asOf),
    });
    const sum = (type: StatementLineDto['type']) =>
      round2(
        lines.filter((l) => l.type === type).reduce((s, l) => s + l.amount, 0),
      );
    const assets = lines.filter((l) => l.type === 'ASSET');
    const liabilities = lines.filter((l) => l.type === 'LIABILITY');
    const equity = lines.filter((l) => l.type === 'EQUITY');
    const currentEarnings = round2(sum('INCOME') - sum('EXPENSE'));
    const totalAssets = sum('ASSET');
    const totalLiabilitiesAndEquity = round2(
      sum('LIABILITY') + sum('EQUITY') + currentEarnings,
    );
    return {
      asOf: asOf.toISOString(),
      baseCurrency: await baseCurrencyFor(this.journal.manager, tenantId),
      assets,
      liabilities,
      equity,
      currentEarnings,
      totalAssets,
      totalLiabilitiesAndEquity,
      difference: round2(totalAssets - totalLiabilitiesAndEquity),
    };
  }

  /**
   * What customers owed at `asOf`, by how late it was, and whether that
   * agrees with the receivables account on the same day.
   *
   * An invoice's own totals (`paidAmount`, `creditedAmount`) are today's, so
   * for a past date the balance is rebuilt from what had happened by then:
   * the issue, each payment, each credit note and refund, and a void. Those
   * are the same dated events the ledger posted, which is what makes the two
   * sides comparable for any day and not only for today.
   *
   * A negative balance is money owed back to the customer. It counts in
   * `total` (the ledger holds it in the same account) but not in the overdue
   * buckets: a credit is not a late debt.
   */
  async receivablesAging(
    tenantId: string,
    asOf: Date,
  ): Promise<ReceivablesAgingDto> {
    const manager = this.invoices.manager;
    const [payments, credits, refunds] = await Promise.all([
      // Every payment, later ones included: an invoice's paid total can only
      // be checked against its payment rows if all of them are here. Which
      // ones count on the day is decided by date, per invoice, below.
      manager.getRepository(InvoicePayment).find({ where: { tenantId } }),
      this.creditNotes.find({
        where: { tenantId, status: 'ISSUED', issuedAt: LessThanOrEqual(asOf) },
      }),
      manager.getRepository(CreditNoteRefund).find({
        where: { tenantId, refundedAt: LessThanOrEqual(asOf) },
      }),
    ]);
    const byInvoice = <T extends { invoiceId: string }>(rows: T[]) => {
      const map = new Map<string, T[]>();
      for (const row of rows) {
        map.set(row.invoiceId, [...(map.get(row.invoiceId) ?? []), row]);
      }
      return map;
    };
    const paymentsOf = byInvoice(payments);
    const creditsOf = byInvoice(credits);
    const refundsOf = byInvoice(refunds);

    // Every invoice that existed on the day, whatever became of it since: one
    // voided later was still owed then. An invoice issued after the day but
    // carrying a payment dated before it (possible before payment dates were
    // checked) is included too, because the ledger holds that money already.
    const paidEarly = [
      ...new Set(
        payments
          .filter((p) => new Date(p.paidAt).getTime() <= asOf.getTime())
          .map((p) => p.invoiceId),
      ),
    ];
    const invoices = await this.invoices.find({
      where: [
        { tenantId, issuedAt: LessThanOrEqual(asOf) },
        ...(paidEarly.length ? [{ tenantId, id: In(paidEarly) }] : []),
      ],
      order: { dueDate: 'ASC' },
    });

    const buckets = Object.fromEntries(
      AGING_BUCKETS.map((b) => [b, 0]),
    ) as ReceivablesAgingDto['buckets'];
    const rows: ReceivablesAgingDto['rows'] = [];
    let customerCredits = 0;
    for (const invoice of invoices) {
      const outstanding = invoiceBalanceAsOf(
        invoice,
        {
          payments: paymentsOf.get(invoice.id),
          credits: creditsOf.get(invoice.id),
          refunds: refundsOf.get(invoice.id),
        },
        asOf,
      );
      if (cents(outstanding) === 0) continue;
      const outstandingBase = toBase(outstanding, invoice.fxRate ?? 1);
      const isCredit = outstanding < 0;
      const bucket = isCredit
        ? 'CURRENT'
        : agingBucket(invoice.dueDate, utcDay(asOf));
      if (isCredit) {
        customerCredits = round2(customerCredits - outstandingBase);
      } else {
        buckets[bucket] = round2(buckets[bucket] + outstandingBase);
      }
      rows.push({
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        currency: invoice.currency,
        outstanding,
        outstandingBase,
        dueDate: invoice.dueDate?.toISOString() ?? null,
        daysOverdue:
          invoice.dueDate && !isCredit
            ? Math.max(0, daysOverdue(invoice.dueDate, utcDay(asOf)))
            : 0,
        bucket,
      });
    }
    const total = round2(rows.reduce((s, r) => s + r.outstandingBase, 0));
    const receivables = await this.ledger.byRole(
      tenantId,
      LEDGER_ROLES.ACCOUNTS_RECEIVABLE,
    );
    const trial = await this.ledger.trialBalance(tenantId, asOf);
    const ledgerBalance =
      trial.rows.find((r) => r.ledgerAccountId === receivables.id)?.balance ??
      0;
    return {
      asOf: asOf.toISOString(),
      baseCurrency: await baseCurrencyFor(this.journal.manager, tenantId),
      rows,
      buckets,
      customerCredits,
      total,
      ledgerBalance,
      difference: round2(total - ledgerBalance),
    };
  }

  /**
   * Margin on sales orders placed in a period, by customer or by product
   * template.
   *
   * Revenue is what was invoiced, net of tax and of credit notes, in base
   * currency. Cost is measured where it can be — a completed work order's
   * actual cost, and the stock, bills and claims charged to the order — and
   * quoted where it cannot, and the report says how much of each row is
   * measured, because a margin built on estimates is a forecast.
   */
  async margins(
    tenantId: string,
    from: Date,
    to: Date,
    by: 'customer' | 'template',
  ): Promise<MarginReportDto> {
    const orders = await this.orders.find({
      where: {
        tenantId,
        createdAt: Between(from, to),
        status: Not('CANCELLED'),
      },
    });
    const base = await baseCurrencyFor(this.journal.manager, tenantId);
    const empty = {
      from: from.toISOString(),
      to: to.toISOString(),
      baseCurrency: base,
      by,
      rows: [],
    };
    if (!orders.length) return empty;

    const orderIds = orders.map((o) => o.id);
    const manager = this.journal.manager;
    const [lines, invoices, workOrders, quotes, bought, delivered] =
      await Promise.all([
        this.orderLines.find({
          where: { tenantId, salesOrderId: In(orderIds) },
        }),
        this.invoices.find({
          where: {
            tenantId,
            salesOrderId: In(orderIds),
            status: Not(InvoiceStatus.CANCELLED),
          },
        }),
        this.workOrders.find({
          where: { tenantId, salesOrderId: In(orderIds), status: 'COMPLETE' },
        }),
        this.quotes.find({
          where: { tenantId, id: In(orders.map((o) => o.quoteId)) },
        }),
        boughtInCosts(manager, tenantId, orderIds),
        deliveredStockCosts(manager, tenantId, orderIds),
      ]);
    const credits = invoices.length
      ? await this.creditNotes.find({
          where: {
            tenantId,
            status: 'ISSUED',
            invoiceId: In(invoices.map((i) => i.id)),
          },
        })
      : [];

    const groups = new Map<
      string,
      MarginRowDto & {
        measured: number;
        provisional: number;
        orderIds: Set<string>;
      }
    >();
    const group = (key: string, label: string) => {
      const g = groups.get(key) ?? {
        key,
        label,
        orders: 0,
        revenue: 0,
        cost: 0,
        margin: 0,
        marginPct: null,
        measuredCostShare: 0,
        provisionalLabourShare: 0,
        measured: 0,
        provisional: 0,
        orderIds: new Set<string>(),
      };
      groups.set(key, g);
      return g;
    };

    for (const order of orders) {
      const orderInvoices = invoices.filter((i) => i.salesOrderId === order.id);
      const credited = credits
        .filter((c) => orderInvoices.some((i) => i.id === c.invoiceId))
        .reduce(
          (s, c) => s + toBase(Number(c.subtotalAmount), c.fxRate ?? 1),
          0,
        );
      const revenue = round2(
        orderInvoices.reduce(
          (s, i) => s + toBase(Number(i.subtotalAmount), i.fxRate ?? 1),
          0,
        ) - credited,
      );
      const quote = quotes.find((q) => q.id === order.quoteId);
      const quoteItems = new Map((quote?.items ?? []).map((i) => [i.id, i]));
      const orderLines = lines.filter((l) => l.salesOrderId === order.id);
      const orderNet = orderLines.reduce((s, l) => s + Number(l.lineTotal), 0);
      // A quote's costs are in its own currency; brought to base at the rate
      // its revenue was booked at. Measured costs are in base already.
      const quotedRate = Number(orderInvoices[0]?.fxRate ?? 1) || 1;

      const costed = orderLines.map((line) => {
        const item = line.quoteLineId
          ? quoteItems.get(line.quoteLineId)
          : undefined;
        const jobs = workOrders.filter(
          (w) => w.salesOrderLineId === line.id && w.actualCost,
        );
        const measured = jobs.length
          ? jobs.reduce((s, w) => s + Number(w.actualCost!.total), 0)
          : null;
        return {
          line,
          item,
          jobs,
          measured,
          quoted:
            measured == null
              ? toBase(Number(item?.cost?.totalCost ?? 0), quotedRate)
              : 0,
        };
      });
      // Bought-in work and delivered stock are booked against the order, not
      // a line. A line still standing at its quoted cost already has its own
      // share of them in that figure, so they first replace it, and only what
      // is left over is added, spread by line value.
      const other =
        (bought.get(order.id)?.counted ?? 0) + (delivered.get(order.id) ?? 0);
      const quotedTotal = costed.reduce((s, c) => s + c.quoted, 0);
      const replaced =
        quotedTotal > 0 ? Math.min(1, Math.max(0, other) / quotedTotal) : 0;
      const extra = other - replaced * quotedTotal;

      for (const { line, item, jobs, measured, quoted } of costed) {
        // A quick-costed one-off has no template; its lines share one row.
        const oneOff = !item?.templateId && item?.cost?.source === 'QUICK';
        if (by === 'template' && !item?.templateId && !oneOff) continue;
        const share = orderNet > 0 ? Number(line.lineTotal) / orderNet : 0;
        const extraCost =
          extra * (orderNet > 0 ? share : 1 / orderLines.length);
        const cost = (measured ?? quoted) + extraCost;

        const g =
          by === 'customer'
            ? group(
                order.customerId ?? `name:${order.customerName}`,
                order.customerName,
              )
            : oneOff
              ? group(ONE_OFF_GROUP_KEY, 'One-off jobs (quick costing)')
              : group(
                  item!.templateId as string,
                  (quote?.items ?? []).find(
                    (i) => i.templateId === item!.templateId,
                  )?.description ?? 'Template',
                );
        g.revenue = round2(g.revenue + revenue * share);
        g.cost = round2(g.cost + cost);
        g.measured = round2(
          g.measured + (measured ?? quoted * replaced) + extraCost,
        );
        g.provisional = round2(
          g.provisional +
            jobs.reduce((s, w) => s + (w.labourSplit?.provisional ?? 0), 0),
        );
        g.orderIds.add(order.id);
      }
    }

    const rows = [...groups.values()]
      .map(({ measured, provisional, orderIds, ...g }) => ({
        ...g,
        orders: orderIds.size,
        margin: round2(g.revenue - g.cost),
        marginPct:
          g.revenue > 0
            ? Math.round(((g.revenue - g.cost) / g.revenue) * 1000) / 1000
            : null,
        measuredCostShare:
          g.cost > 0 ? Math.round((measured / g.cost) * 1000) / 1000 : 0,
        provisionalLabourShare:
          g.cost > 0 ? Math.round((provisional / g.cost) * 1000) / 1000 : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);
    return { ...empty, rows };
  }
}

/** The template-report row for typed lines costed with a quick costing. */
export const ONE_OFF_GROUP_KEY = 'one-off';

/** Minimal RFC 4180 CSV: quotes a field only when it has to. */
export function toCsv(
  header: string[],
  rows: (string | number | null | undefined)[][],
): string {
  const field = (value: string | number | null | undefined) => {
    const text = value == null ? '' : String(value);
    // A leading = + - @ turns a cell into a formula in a spreadsheet.
    const safe =
      /^[=+\-@]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return (
    [header, ...rows].map((r) => r.map(field).join(',')).join('\r\n') + '\r\n'
  );
}
