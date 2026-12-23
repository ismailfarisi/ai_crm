import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  invoiceBalanceDue,
  type BillingScheduleLineDto,
  type SalesOrderDto,
  type SalesOrderStatus,
} from '@saas/shared';
import { LedgerService } from '../finance/ledger.service';
import { AutomationEventBridgeService } from '../automations/services/automation-event-bridge.service';
import { Invoice, InvoiceStatus } from '../quotes/entities/invoice.entity';
import { Quote } from '../quotes/entities/quote.entity';
import {
  BillingScheduleLine,
  SalesOrder,
  SalesOrderLine,
} from './entities/sales-order.entity';
import { raiseStageInvoice } from './order-provisioning';
import { ProductionService } from '../production/production.service';
import { ShopEventsService } from '@/common/events';

/**
 * Where an order can go next. Invoicing is deliberately not tied to these:
 * a deposit is billed before production starts, and a balance can be billed
 * before delivery if that is what was agreed.
 */
const NEXT_STATUS: Record<SalesOrderStatus, SalesOrderStatus[]> = {
  // Closing an order that never shipped in full accepts the short delivery:
  // only once something has gone out and the balance was billed for it.
  OPEN: ['IN_PRODUCTION', 'FULFILLED', 'CLOSED'],
  IN_PRODUCTION: ['FULFILLED', 'CLOSED'],
  FULFILLED: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

/** Statuses an order can be cancelled from; the web app's Cancel button matches. */
const CANCELLABLE: SalesOrderStatus[] = ['OPEN', 'IN_PRODUCTION'];

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(SalesOrder)
    private readonly orders: Repository<SalesOrder>,
    @InjectRepository(SalesOrderLine)
    private readonly lines: Repository<SalesOrderLine>,
    @InjectRepository(BillingScheduleLine)
    private readonly stages: Repository<BillingScheduleLine>,
    @InjectRepository(Invoice)
    private readonly invoices: Repository<Invoice>,
    @InjectRepository(Quote)
    private readonly quotes: Repository<Quote>,
    private readonly ledger: LedgerService,
    private readonly dataSource: DataSource,
    private readonly events: AutomationEventBridgeService,
    private readonly production: ProductionService,
    @Optional()
    private readonly shopEvents?: ShopEventsService,
  ) {}

  async list(
    tenantId: string,
    filter: { status?: SalesOrderStatus } = {},
  ): Promise<SalesOrderDto[]> {
    const orders = await this.orders.find({
      where: { tenantId, ...(filter.status ? { status: filter.status } : {}) },
      order: { createdAt: 'DESC' },
      take: 500,
    });
    if (!orders.length) return [];
    const ids = orders.map((o) => o.id);
    const [stages, invoices, quotes] = await Promise.all([
      this.stages.find({
        where: { salesOrderId: In(ids) },
        order: { sequence: 'ASC' },
      }),
      this.invoices.find({ where: { salesOrderId: In(ids) } }),
      this.quotes.find({ where: { id: In(orders.map((o) => o.quoteId)) } }),
    ]);
    return orders.map((order) =>
      this.toDto(
        order,
        [],
        stages.filter((s) => s.salesOrderId === order.id),
        invoices.filter((i) => i.salesOrderId === order.id),
        quotes.find((q) => q.id === order.quoteId) ?? null,
      ),
    );
  }

  async get(tenantId: string, id: string): Promise<SalesOrderDto> {
    const order = await this.findOrder(tenantId, id);
    const [lines, stages, invoices, quote] = await Promise.all([
      this.lines.find({
        where: { salesOrderId: order.id },
        order: { sequence: 'ASC' },
      }),
      this.stages.find({
        where: { salesOrderId: order.id },
        order: { sequence: 'ASC' },
      }),
      this.invoices.find({ where: { salesOrderId: order.id } }),
      this.quotes.findOne({ where: { id: order.quoteId } }),
    ]);
    const dto = this.toDto(order, lines, stages, invoices, quote);
    const made = await this.production.goodPieces(tenantId, order.id);
    dto.lines = dto.lines.map((line) => ({
      ...line,
      qtyMade: made.get(line.id) ?? null,
    }));
    dto.canClose = await this.canClose(order, dto);
    return dto;
  }

  /**
   * Whether the detail offers "Close order": everything billed and paid, and
   * either fulfilled or, short of that, shipped and billed for what shipped
   * with no job still being made.
   */
  private async canClose(
    order: SalesOrder,
    dto: SalesOrderDto,
  ): Promise<boolean> {
    if (!NEXT_STATUS[order.status].includes('CLOSED')) return false;
    const perDeliveryBilled =
      order.status !== 'FULFILLED' &&
      (await this.countUninvoicedDeliveries(order.id)) === 0;
    const settled =
      dto.billingSchedule.every(
        (s) =>
          (s.invoiceId && s.invoiceStatus !== 'CANCELLED') ||
          (s.trigger === 'ON_DELIVERY' && (s.invoicedAt || perDeliveryBilled)),
      ) && (dto.outstandingAmount ?? 0) <= 0;
    if (!settled) return false;
    if (order.status === 'FULFILLED') return true;
    if (!(dto.invoicedAmount > 0)) return false;
    const [shipped, live] = await Promise.all([
      this.countDispatched(order.id),
      this.production.countLive(order.tenantId, order.id),
    ]);
    return shipped > 0 && live === 0;
  }

  async findByQuote(
    tenantId: string,
    quoteId: string,
  ): Promise<SalesOrderDto | null> {
    const order = await this.orders.findOne({ where: { tenantId, quoteId } });
    return order ? this.get(tenantId, order.id) : null;
  }

  /** Raises the invoice for a milestone. Idempotent per stage. */
  async invoiceStage(
    tenantId: string,
    orderId: string,
    stageId: string,
  ): Promise<{ order: SalesOrderDto; invoiceId: string; isNew: boolean }> {
    const order = await this.findOrder(tenantId, orderId);
    const stage = await this.stages.findOne({
      where: { id: stageId, salesOrderId: order.id, tenantId },
    });
    if (!stage)
      throw new NotFoundException('Billing stage not found on this order');

    // Stages are billed in order. Skipping ahead would let the balance go out
    // before the deposit, which is never what anyone meant.
    const earlier = await this.stages.find({
      where: { salesOrderId: order.id },
      order: { sequence: 'ASC' },
    });
    const unbilledBefore = earlier.find(
      (s) => s.sequence < stage.sequence && !s.invoiceId,
    );
    if (unbilledBefore) {
      throw new BadRequestException(
        `Invoice "${unbilledBefore.label}" first. Stages are billed in order.`,
      );
    }

    const { invoice, isNew } = await raiseStageInvoice(
      this.dataSource,
      this.ledger,
      tenantId,
      stage.id,
    );

    if (isNew) {
      try {
        await this.events.handleCrmEvent({
          tenantId,
          eventType: 'invoice.issued',
          entityId: invoice.id,
          data: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            quoteId: order.quoteId,
            salesOrderId: order.id,
            stage: stage.label,
            amount: invoice.amount,
            dueDate: invoice.dueDate,
            customerId: invoice.customerId,
            customerEmail: invoice.customerEmail,
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to emit invoice.issued for ${invoice.id}: ${msg}`,
        );
      }
    }

    return {
      order: await this.get(tenantId, order.id),
      invoiceId: invoice.id,
      isNew,
    };
  }

  async setStatus(
    tenantId: string,
    id: string,
    status: SalesOrderStatus,
    actorId: string,
  ): Promise<SalesOrderDto> {
    if (status === 'CANCELLED') {
      throw new BadRequestException('Use cancel to cancel an order');
    }
    if (status === 'IN_PRODUCTION') {
      return this.startProduction(tenantId, id, actorId);
    }

    /*
     * One transaction, with the order locked the way `cancel` locks it: the
     * checks below are made against the row as it is, and the line quantities
     * only move once the status move itself has gone through. Before, lines
     * were marked fulfilled first and the status compare-and-set could then
     * lose, leaving fulfilled lines on an order that was not.
     */
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, tenantId, id);
      assertTransition(order, status);

      if (status === 'CLOSED' && order.status !== 'FULFILLED') {
        // Not everything shipped: closing accepts the short delivery, which
        // only makes sense once goods have gone out and nothing is still
        // being made for it.
        if (!(await this.countDispatched(order.id, manager))) {
          throw new BadRequestException(
            `Nothing has shipped on ${order.orderNumber} yet. Cancel it instead, or ship it first.`,
          );
        }
        if (await this.production.countLive(tenantId, order.id)) {
          throw new BadRequestException(
            `${order.orderNumber} still has work orders in production. Complete or cancel them first.`,
          );
        }
      }

      if (status === 'CLOSED') {
        const stages = await manager
          .getRepository(BillingScheduleLine)
          .find({ where: { salesOrderId: order.id } });
        // A per-delivery order has no stage invoice; it is billed once the
        // delivery that completed it has been invoiced — or, closed short,
        // once every delivery that went out has been.
        const shortBilled =
          order.status !== 'FULFILLED' &&
          (await this.countUninvoicedDeliveries(order.id, manager)) === 0;
        const unbilled = stages.filter(
          (s) =>
            !s.invoiceId &&
            !(s.trigger === 'ON_DELIVERY' && (s.invoicedAt || shortBilled)),
        );
        if (unbilled.length) {
          throw new BadRequestException(
            `${order.orderNumber} still has ${unbilled.length === 1 ? `"${unbilled[0].label}"` : `${unbilled.length} stages`} to invoice`,
          );
        }
      }

      if (status === 'FULFILLED') {
        const deliveries = await this.countDeliveries(order.id, manager);
        if (deliveries > 0) {
          throw new BadRequestException(
            `${order.orderNumber} ships on delivery notes. Dispatch what is left instead of marking it fulfilled.`,
          );
        }
      }

      await this.moveStatus(manager, order, order.status, status);

      if (status === 'FULFILLED') {
        await manager
          .createQueryBuilder()
          .update(SalesOrderLine)
          .set({ qtyFulfilled: () => 'qty_ordered' })
          .where('sales_order_id = :id', { id: order.id })
          .execute();
        await this.shopEvents?.emit('sales_order.fulfilled', tenantId, id, {
          manager,
          actorUserId: actorId,
        });
      }
    });
    return this.get(tenantId, id);
  }

  /*
   * "Start production" used to flip a badge and raise nothing: the
   * Production page still read "No work orders", no job existed, nothing was
   * scheduled and no material was committed — while the order list told the
   * owner work had started on the floor.
   *
   * So it now starts production. Planning is idempotent (a line that already
   * has a live work order is skipped), and when nothing at all can be
   * planned the move is refused with the reason, rather than leaving a
   * status that claims something untrue.
   *
   * Planning runs in ProductionService's own transactions, so it cannot share
   * one with the status move. The status is claimed first instead — a
   * compare-and-set only one of two racing requests can win, so only one of
   * them plans — and put back if planning fails or finds nothing to make.
   */
  private async startProduction(
    tenantId: string,
    id: string,
    actorId: string,
  ): Promise<SalesOrderDto> {
    const order = await this.findOrder(tenantId, id);
    assertTransition(order, 'IN_PRODUCTION');
    const from = order.status;
    await this.moveStatus(undefined, order, from, 'IN_PRODUCTION');

    try {
      const planned = await this.production.createFromSalesOrder(
        tenantId,
        actorId,
        order.id,
        { salesOrderLineIds: null, dueDate: null },
      );

      const alreadyRunning = await this.production.countLive(
        tenantId,
        order.id,
      );

      if (planned.created.length === 0 && alreadyRunning === 0) {
        const reasons = [...new Set(planned.skipped.map((s) => s.reason))];
        throw new BadRequestException(
          `Nothing on ${order.orderNumber} can be made into a work order, so production cannot start. ${
            reasons.join('. ') || 'The order has no lines to plan.'
          }`,
        );
      }
    } catch (err) {
      // Only undoes our own move: if the order has moved on since (cancelled,
      // say), the compare-and-set matches nothing and that state stands.
      await this.orders
        .createQueryBuilder()
        .update(SalesOrder)
        .set({ status: from })
        .where('id = :id', { id: order.id })
        .andWhere('status = :claimed', { claimed: 'IN_PRODUCTION' })
        .execute();
      throw err;
    }
    await this.shopEvents?.emit('sales_order.in_production', tenantId, id, {
      actorUserId: actorId,
    });
    return this.get(tenantId, order.id);
  }

  /** Compare-and-set on the status, so a move made on a stale read fails loudly. */
  private async moveStatus(
    manager: EntityManager | undefined,
    order: SalesOrder,
    from: SalesOrderStatus,
    to: SalesOrderStatus,
  ): Promise<void> {
    const builder = manager
      ? manager.createQueryBuilder()
      : this.orders.createQueryBuilder();
    const updated = await builder
      .update(SalesOrder)
      .set({ status: to })
      .where('id = :id', { id: order.id })
      .andWhere('status = :from', { from })
      .execute();
    if (!updated.affected) {
      throw new BadRequestException(
        `${order.orderNumber} was changed by someone else. Reload and try again.`,
      );
    }
  }

  private async lockOrder(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<SalesOrder> {
    const order = await manager
      .getRepository(SalesOrder)
      .createQueryBuilder('o')
      .setLock('pessimistic_write')
      .where('o.id = :id', { id })
      .andWhere('o.tenant_id = :tenantId', { tenantId })
      .getOne();
    if (!order) throw new NotFoundException('Sales order not found');
    return order;
  }

  /**
   * Cancels an open or in-production order nothing has been billed on. Once
   * an invoice exists the customer owes money on it, and unwinding that is a
   * credit note, not a cancellation. Its live work orders are cancelled with
   * it.
   */
  async cancel(
    tenantId: string,
    id: string,
    reason: string | null,
  ): Promise<SalesOrderDto> {
    return this.dataSource
      .transaction(async (manager) => {
        const order = await manager
          .getRepository(SalesOrder)
          .createQueryBuilder('o')
          .setLock('pessimistic_write')
          .where('o.id = :id', { id })
          .andWhere('o.tenant_id = :tenantId', { tenantId })
          .getOne();
        if (!order) throw new NotFoundException('Sales order not found');
        if (order.status === 'CANCELLED') {
          throw new BadRequestException(
            `${order.orderNumber} is already cancelled`,
          );
        }
        // A fulfilled or closed order has been made and handed over; undoing
        // it is a return or a credit note, not a cancellation.
        if (!CANCELLABLE.includes(order.status)) {
          throw new BadRequestException(
            `${order.orderNumber} is ${order.status.toLowerCase().replace('_', ' ')} and cannot be cancelled.`,
          );
        }
        const live = await manager.getRepository(Invoice).count({
          where: {
            salesOrderId: order.id,
            status: In([
              InvoiceStatus.ISSUED,
              InvoiceStatus.PARTIALLY_PAID,
              InvoiceStatus.PAID,
            ]),
          },
        });
        const shipped: unknown[] = await manager.query(
          `SELECT 1 FROM "delivery_notes" WHERE "sales_order_id" = $1 AND "status" = 'DISPATCHED' LIMIT 1`,
          [order.id],
        );
        if (shipped.length) {
          throw new BadRequestException(
            `${order.orderNumber} has shipped goods and cannot be cancelled.`,
          );
        }
        if (live > 0) {
          throw new BadRequestException(
            `${order.orderNumber} has been invoiced. Void its invoices first.`,
          );
        }
        // Its jobs go with it, under production's own rules; a completed job
        // or material still on one refuses the cancellation.
        await this.production.cancelForSalesOrder(
          manager,
          tenantId,
          order,
          reason,
        );
        order.status = 'CANCELLED';
        order.cancelledAt = new Date();
        order.cancelReason = reason;
        await manager.getRepository(SalesOrder).save(order);
        await this.shopEvents?.emit('sales_order.cancelled', tenantId, id, {
          manager,
        });
        return order;
      })
      .then((order) => this.get(tenantId, order.id));
  }

  private async countDeliveries(
    salesOrderId: string,
    manager: Pick<EntityManager, 'query'> = this.dataSource,
  ): Promise<number> {
    const rows: { n: string }[] = await manager.query(
      `SELECT COUNT(*) AS n FROM "delivery_notes" WHERE "sales_order_id" = $1 AND "status" <> 'CANCELLED'`,
      [salesOrderId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Dispatched deliveries with no live invoice. */
  private async countUninvoicedDeliveries(
    salesOrderId: string,
    manager: Pick<EntityManager, 'query'> = this.dataSource,
  ): Promise<number> {
    const rows: { n: string }[] = await manager.query(
      `SELECT COUNT(*) AS n FROM "delivery_notes" d
        WHERE d."sales_order_id" = $1 AND d."status" = 'DISPATCHED'
          AND NOT EXISTS (SELECT 1 FROM "invoices" i WHERE i."delivery_note_id" = d."id" AND i."status" <> 'CANCELLED')`,
      [salesOrderId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  private async countDispatched(
    salesOrderId: string,
    manager: Pick<EntityManager, 'query'> = this.dataSource,
  ): Promise<number> {
    const rows: { n: string }[] = await manager.query(
      `SELECT COUNT(*) AS n FROM "delivery_notes" WHERE "sales_order_id" = $1 AND "status" = 'DISPATCHED'`,
      [salesOrderId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  private async findOrder(tenantId: string, id: string): Promise<SalesOrder> {
    const order = await this.orders.findOne({ where: { id, tenantId } });
    if (!order) throw new NotFoundException('Sales order not found');
    return order;
  }

  private toDto(
    order: SalesOrder,
    lines: SalesOrderLine[],
    stages: BillingScheduleLine[],
    invoices: Invoice[],
    quote: Quote | null,
  ): SalesOrderDto {
    const live = invoices.filter((i) => i.status !== InvoiceStatus.CANCELLED);
    const invoicedAmount =
      Math.round(live.reduce((sum, i) => sum + Number(i.amount) * 100, 0)) /
      100;
    const paidAmount =
      Math.round(
        live.reduce((sum, i) => sum + Number(i.paidAmount ?? 0) * 100, 0),
      ) / 100;
    const outstandingAmount =
      Math.round(live.reduce((sum, i) => sum + invoiceBalanceDue(i) * 100, 0)) /
      100;
    const byId = new Map(invoices.map((i) => [i.id, i]));

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      quoteId: order.quoteId,
      quoteNumber: order.quoteNumber,
      customerId: order.customerId,
      customerName: order.customerName,
      status: order.status,
      currency: order.currency,
      subtotalAmount: order.subtotalAmount,
      discountAmount: order.discountAmount,
      taxAmount: order.taxAmount,
      totalAmount: order.totalAmount,
      invoicedAmount,
      paidAmount,
      outstandingAmount,
      unbilledAmount: Math.max(
        0,
        Math.round(Number(order.totalAmount) * 100 - invoicedAmount * 100) /
          100,
      ),
      acceptedAt: quote?.acceptedAt ? quote.acceptedAt.toISOString() : null,
      acceptedByName: quote?.acceptedByName ?? null,
      lines: lines.map((line) => ({
        id: line.id,
        description: line.description,
        uom: line.uom,
        qtyOrdered: line.qtyOrdered,
        qtyFulfilled: line.qtyFulfilled,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
      })),
      billingSchedule: stages.map((stage): BillingScheduleLineDto => {
        const invoice = stage.invoiceId ? byId.get(stage.invoiceId) : undefined;
        return {
          id: stage.id,
          sequence: stage.sequence,
          kind: stage.kind,
          label: stage.label,
          percent: stage.percent,
          trigger: stage.trigger,
          totalAmount: stage.totalAmount,
          invoiceId: stage.invoiceId,
          invoiceNumber: invoice?.invoiceNumber ?? null,
          invoiceStatus: invoice?.status ?? null,
          invoiceDueDate: invoice?.dueDate
            ? new Date(invoice.dueDate).toISOString()
            : null,
          invoicedAt: stage.invoicedAt ? stage.invoicedAt.toISOString() : null,
        };
      }),
      createdAt: order.createdAt.toISOString(),
    };
  }
}

function assertTransition(order: SalesOrder, to: SalesOrderStatus): void {
  if (!NEXT_STATUS[order.status].includes(to)) {
    throw new BadRequestException(
      `${order.orderNumber} is ${label(order.status)} and cannot move to ${label(to)}`,
    );
  }
}

const label = (status: SalesOrderStatus) =>
  status.toLowerCase().replace('_', ' ');
