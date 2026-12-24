import { Injectable } from '@nestjs/common';
import { DataSource, In, IsNull, Not } from 'typeorm';
import {
  addDays,
  calculateInvoiceDueDate,
  expectedInvoiceDay,
  isQuoteValidityPast,
  periodContaining,
  type VatFrequency,
} from '@saas/shared';
import {
  SupplierBill,
  SupplierBillLine,
} from '../payables/entities/supplier-bill.entity';
import { SalesOrder } from '../orders/entities/sales-order.entity';
import { WorkOrder } from '../production/entities/work-order.entity';
import { PurchaseOrderLine } from '../purchasing/entities/purchase-order-line.entity';
import { PurchaseOrder } from '../purchasing/entities/purchase-order.entity';
import { Supplier } from '../purchasing/entities/supplier.entity';
import { Invoice, InvoiceStatus } from '../quotes/entities/invoice.entity';
import { Quote, QuoteStatus } from '../quotes/entities/quote.entity';
import { VatSettings } from '../tax/entities/vat-settings.entity';
import { TaxService } from '../tax/tax.service';
import { fxRateFor } from './fx';

/** Money expected on a day (`YYYY-MM-DD`), in base currency, VAT included. */
export interface ExpectedCash {
  day: string;
  amount: number;
}

export interface ForecastCommitments {
  /** Accepted orders, less what has been invoiced. */
  ordersIn: ExpectedCash[];
  /** Purchase orders placed, less what has been billed. */
  purchaseOrdersOut: ExpectedCash[];
  /** Approved quotes a customer can still accept, at full value. */
  quotesIfWon: ExpectedCash[];
  /** Output less input VAT per month: booked so far, plus these orders and purchase orders. */
  vatByMonth: Record<string, number>;
  /** Null when the shop charges no VAT. */
  vatPeriods: { anchor: string; frequency: VatFrequency } | null;
  /** Numbers of documents left out because their currency has no rate. */
  unconverted: string[];
}

const LIVE_ORDERS = ['OPEN', 'IN_PRODUCTION', 'FULFILLED'] as const;
const PLACED_POS = [
  'APPROVED',
  'SENT',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
] as const;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const isoDay = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

/**
 * Cash the business is committed to but has no invoice or bill for yet, for
 * the forecast. Reads other modules' entities directly, as the rest of the
 * forecast does: those modules import finance.
 */
@Injectable()
export class ForecastCommitmentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly tax: TaxService,
  ) {}

  async load(tenantId: string, today: string): Promise<ForecastCommitments> {
    const vat = new Map<string, number>();
    const addVat = (day: string, amount: number) => {
      const month = day.slice(0, 7);
      vat.set(month, round2((vat.get(month) ?? 0) + amount));
    };
    const unconverted: string[] = [];
    const rates = new Map<string, Promise<number | null>>();
    /** Today's rate, or null after noting the document when there is none. */
    const rateFor = async (currency: string, number: string) => {
      const code = (currency ?? '').trim().toUpperCase();
      if (!rates.has(code)) {
        rates.set(
          code,
          fxRateFor(this.dataSource.manager, tenantId, code).catch(() => null),
        );
      }
      const rate = await rates.get(code)!;
      if (rate == null) unconverted.push(number);
      return rate;
    };

    const ordersIn = await this.orders(tenantId, today, rateFor, addVat);
    const purchaseOrdersOut = await this.purchases(
      tenantId,
      today,
      rateFor,
      addVat,
    );
    const quotesIfWon = await this.quotes(tenantId, today, rateFor);
    const vatPeriods = await this.bookedVat(
      tenantId,
      today,
      addVat,
      vat.size > 0,
    );
    return {
      ordersIn,
      purchaseOrdersOut,
      quotesIfWon,
      vatByMonth: Object.fromEntries(vat),
      vatPeriods,
      unconverted,
    };
  }

  private async orders(
    tenantId: string,
    today: string,
    rateFor: (currency: string, number: string) => Promise<number | null>,
    addVat: (day: string, amount: number) => void,
  ): Promise<ExpectedCash[]> {
    const manager = this.dataSource.manager;
    const orders = await manager.getRepository(SalesOrder).find({
      where: { tenantId, status: In([...LIVE_ORDERS]) },
    });
    if (!orders.length) return [];
    const ids = In(orders.map((o) => o.id));
    const [invoices, jobs] = await Promise.all([
      manager.getRepository(Invoice).find({
        where: {
          tenantId,
          salesOrderId: ids,
          status: Not(InvoiceStatus.CANCELLED),
        },
      }),
      manager.getRepository(WorkOrder).find({
        where: { tenantId, salesOrderId: ids, status: Not('CANCELLED') },
      }),
    ]);

    const out: ExpectedCash[] = [];
    for (const order of orders) {
      const total = Number(order.totalAmount);
      const invoiced = invoices
        .filter((i) => i.salesOrderId === order.id)
        .reduce((s, i) => s + Number(i.amount), 0);
      const left = round2(total - invoiced);
      if (left <= 0) continue;
      const rate = await rateFor(order.currency, order.orderNumber);
      if (rate == null) continue;
      const invoiceDay = expectedInvoiceDay({
        today,
        orderedOn: isoDay(order.createdAt),
        jobsDue: jobs
          .filter((j) => j.salesOrderId === order.id && j.dueDate)
          .map((j) => isoDay(j.dueDate!)),
      });
      out.push({
        day: payDay(invoiceDay, order.paymentTerms),
        amount: round2(left * rate),
      });
      addVat(invoiceDay, (Number(order.taxAmount) * left * rate) / total);
    }
    return out;
  }

  private async purchases(
    tenantId: string,
    today: string,
    rateFor: (currency: string, number: string) => Promise<number | null>,
    addVat: (day: string, amount: number) => void,
  ): Promise<ExpectedCash[]> {
    const manager = this.dataSource.manager;
    const pos = await manager.getRepository(PurchaseOrder).find({
      where: { tenantId, status: In([...PLACED_POS]) },
    });
    if (!pos.length) return [];
    const poIds = In(pos.map((p) => p.id));
    const [lines, bills, suppliers] = await Promise.all([
      manager
        .getRepository(PurchaseOrderLine)
        .find({ where: { tenantId, purchaseOrderId: poIds } }),
      // A draft bill is already in the forecast as a bill.
      manager.getRepository(SupplierBill).find({
        where: {
          tenantId,
          purchaseOrderId: poIds,
          status: Not('CANCELLED'),
        },
      }),
      manager.getRepository(Supplier).find({
        where: { tenantId, id: In(pos.map((p) => p.supplierId)) },
      }),
    ]);
    const billLines = bills.length
      ? await manager
          .getRepository(SupplierBillLine)
          .find({ where: { tenantId, billId: In(bills.map((b) => b.id)) } })
      : [];
    const billed = new Map<string, number>();
    for (const l of billLines) {
      if (!l.purchaseOrderLineId) continue;
      billed.set(
        l.purchaseOrderLineId,
        (billed.get(l.purchaseOrderLineId) ?? 0) + Number(l.qty),
      );
    }

    const out: ExpectedCash[] = [];
    for (const po of pos) {
      const net = round2(
        lines
          .filter((l) => l.purchaseOrderId === po.id)
          .reduce((s, l) => {
            const left = Number(l.qtyOrdered) - (billed.get(l.id) ?? 0);
            return s + Math.max(0, left) * Number(l.unitCost);
          }, 0),
      );
      if (net <= 0) continue;
      const rate = await rateFor(po.currency, po.poNumber);
      if (rate == null) continue;
      const { code, rate: taxPct } = await this.tax
        .purchaseTaxFor(tenantId, null, po.supplierId)
        .catch(() => ({ code: null, rate: 0 }));
      const tax = (net * taxPct) / 100;
      const expected = isoDay(po.expectedDate ?? po.orderDate);
      const billDay = expected > today ? expected : today;
      const terms =
        suppliers.find((s) => s.id === po.supplierId)?.paymentTermsDays ?? 0;
      out.push({
        day: addDays(billDay, terms),
        amount: round2((net + tax) * rate),
      });
      // Blocked VAT is paid and never reclaimed.
      if (code?.treatment !== 'BLOCKED') addVat(billDay, -tax * rate);
    }
    return out;
  }

  private async quotes(
    tenantId: string,
    today: string,
    rateFor: (currency: string, number: string) => Promise<number | null>,
  ): Promise<ExpectedCash[]> {
    const quotes = await this.dataSource.manager.getRepository(Quote).find({
      where: {
        tenantId,
        status: QuoteStatus.APPROVED,
        acceptedAt: IsNull(),
        supersededAt: IsNull(),
      },
    });
    const out: ExpectedCash[] = [];
    const now = new Date(`${today}T00:00:00Z`);
    for (const quote of quotes) {
      if (isQuoteValidityPast(quote.validUntil, now)) continue;
      const rate = await rateFor(quote.currency, quote.quoteNumber ?? 'Quote');
      if (rate == null) continue;
      // Taken as accepted at the end of its validity, or in a month.
      const won = quote.validUntil
        ? isoDay(quote.validUntil)
        : addDays(today, 30);
      out.push({
        day: payDay(won, quote.paymentTerms),
        amount: round2(Number(quote.totalAmount) * rate),
      });
    }
    return out;
  }

  /**
   * VAT already booked for the current return and the one before it, which
   * may still be due. Without return settings, a shop that charges VAT is
   * taken to file by calendar quarter, the FTA's usual assignment.
   */
  private async bookedVat(
    tenantId: string,
    today: string,
    addVat: (day: string, amount: number) => void,
    expectsVat: boolean,
  ): Promise<ForecastCommitments['vatPeriods']> {
    const settings = await this.dataSource.manager
      .getRepository(VatSettings)
      .findOne({ where: { tenantId } });
    const anchor = settings
      ? isoDay(settings.firstPeriodStart)
      : `${today.slice(0, 4)}-01-01`;
    const frequency = settings?.periodFrequency ?? 'QUARTERLY';

    const current = periodContaining(anchor, frequency, today);
    const previous = periodContaining(
      anchor,
      frequency,
      addDays(current.start, -1),
    );
    let charged = false;
    for (const period of [previous, current]) {
      const report = await this.tax.report(
        tenantId,
        new Date(`${period.start}T00:00:00Z`),
        new Date(`${period.end}T23:59:59.999Z`),
      );
      if (report.outputTax) charged = true;
      if (report.netPayable) addVat(period.start, report.netPayable);
    }
    return settings || charged || expectsVat ? { anchor, frequency } : null;
  }
}

/** The day an invoice raised on `invoiceDay` is due. */
function payDay(invoiceDay: string, terms: string): string {
  const due = calculateInvoiceDueDate(
    new Date(`${invoiceDay}T00:00:00Z`),
    terms,
  );
  return due ? isoDay(due) : invoiceDay;
}
