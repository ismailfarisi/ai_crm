import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, In, IsNull, Not, type EntityManager } from 'typeorm';
import {
  calculateQuoteTotals,
  DEFAULT_COSTING_POLICY,
  PERMISSIONS,
  summariseJobCost,
  workHasStarted,
  type OrderJobCostDto,
} from '@saas/shared';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { ShopEventsService } from '@/common/events/shop-events.service';
import { CostingPolicy } from '../catalog/entities/costing-policy.entity';
import { baseCurrencyFor, fxRateFor } from '../finance/fx';
import { JobCostService } from '../job-costing/job-cost.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  WorkOrder,
  WorkOrderMaterial,
  WorkOrderOperation,
} from '../production/entities/work-order.entity';
import { Quote } from '../quotes/entities/quote.entity';
import {
  boughtInCosts,
  deliveredStockCosts,
  type BoughtInCost,
} from './bought-in-cost';
import { SalesOrder } from './entities/sales-order.entity';

/** Orders still worth watching; a closed or cancelled one has stopped spending. */
const WATCHED_ORDERS = ['OPEN', 'IN_PRODUCTION', 'FULFILLED'] as const;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Quoted against actual cost for a customer order, and the over-budget alert.
 *
 * Read-only over the books: linking a bill or a claim to a job is management
 * costing, so nothing here posts. Each cost is counted from one place only:
 *
 * - Stock (a PO line for a stock material) counts when it is issued to one of
 *   the order's work orders or dispatched on its delivery, at moving average.
 *   Its purchase order and bill are never counted again.
 * - A free-text PO line (outsourced print, an installer) counts once: the
 *   billed quantity at the bill's price, and anything received but not yet
 *   billed at the received value. Ordered and not yet received is shown as
 *   "on order", not as cost.
 * - A bill with no purchase order, or a bill's extra lines that match no order
 *   line, count at their net amount, plus VAT only when it is blocked. A
 *   landed-cost line is not one of them: it raised the stock's average.
 * - An expense claim counts at its amount less the VAT claimed back.
 */
@Injectable()
export class OrderCostService {
  private readonly logger = new Logger(OrderCostService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly jobCost: JobCostService,
    private readonly notifications: NotificationsService,
    private readonly tenantContext: TenantContextService,
    @Optional()
    private readonly shopEvents?: ShopEventsService,
  ) {}

  async forOrder(tenantId: string, orderId: string): Promise<OrderJobCostDto> {
    const dto = await this.compute(this.dataSource.manager, tenantId, orderId);
    await this.alertIfOverBudget(tenantId, orderId, dto);
    return dto;
  }

  async compute(
    manager: EntityManager,
    tenantId: string,
    orderId: string,
  ): Promise<OrderJobCostDto> {
    const order = await manager
      .getRepository(SalesOrder)
      .findOne({ where: { id: orderId, tenantId } });
    if (!order) throw new NotFoundException('Sales order not found');

    const [currency, policy, quote] = await Promise.all([
      baseCurrencyFor(manager, tenantId),
      manager.getRepository(CostingPolicy).findOne({ where: { tenantId } }),
      manager
        .getRepository(Quote)
        .findOne({ where: { id: order.quoteId, tenantId } }),
    ]);

    let priceRate = 1;
    let priceRateMissing = false;
    try {
      priceRate = await fxRateFor(
        manager,
        tenantId,
        order.currency,
        order.createdAt,
      );
    } catch {
      priceRateMissing = true;
    }
    const price = r2(Number(order.subtotalAmount) * priceRate);

    const totals = quote ? calculateQuoteTotals(quote.items ?? []) : null;
    // Quote lines are costed in the quote's currency, like its prices.
    const quotedCost =
      totals && totals.costAmount > 0
        ? r2(totals.costAmount * priceRate)
        : null;

    const production = await this.productionCost(manager, tenantId, order.id);
    const delivered = await this.deliveredStock(manager, tenantId, order.id);
    const bought = await this.boughtIn(manager, tenantId, order.id);
    const alertPct =
      policy?.overBudgetAlertPct ??
      DEFAULT_COSTING_POLICY.overBudgetAlertPct ??
      0.1;

    const summary = summariseJobCost({
      price,
      quotedCost,
      material: production.material + delivered,
      labour: production.labour,
      machineAndOverhead: production.machineAndOverhead,
      boughtIn: bought.counted,
      alertPct,
    });
    return {
      orderId: order.id,
      currency,
      price,
      quotedCost,
      quotedCostComplete: totals?.hasCompleteCost ?? false,
      ...summary,
      onOrder: bought.onOrder,
      alertPct,
      workOrders: production.count,
      sources: bought.sources,
      ...(priceRateMissing ? { priceRateMissing } : {}),
    };
  }

  /**
   * Work orders: a finished one by the cost written at completion (kept up to
   * date when payroll lands), a live one by the same sum run on what it has
   * used so far.
   */
  private async productionCost(
    manager: EntityManager,
    tenantId: string,
    orderId: string,
  ): Promise<{
    material: number;
    labour: number;
    machineAndOverhead: number;
    count: number;
  }> {
    const wos = await manager.getRepository(WorkOrder).find({
      where: { tenantId, salesOrderId: orderId, status: Not('CANCELLED') },
    });
    let material = 0;
    let labour = 0;
    let other = 0;
    for (const wo of wos) {
      let cost = wo.status === 'COMPLETE' ? wo.actualCost : null;
      if (!cost) {
        const [ops, mats] = await Promise.all([
          manager
            .getRepository(WorkOrderOperation)
            .find({ where: { workOrderId: wo.id, tenantId } }),
          manager
            .getRepository(WorkOrderMaterial)
            .find({ where: { workOrderId: wo.id, tenantId } }),
        ]);
        const materialValue = r2(
          mats.reduce((s, m) => s + Number(m.valueIssued), 0),
        );
        // Planned and not touched: its die and overhead are still only a plan.
        if (!workHasStarted(ops, materialValue)) continue;
        ({ cost } = await this.jobCost.costFor(
          manager,
          tenantId,
          wo,
          ops,
          materialValue,
          wo.qtyCompleted || wo.qty,
        ));
      }
      material += cost.material;
      labour += cost.labor;
      other += cost.machine + cost.tooling + cost.overhead;
    }
    return {
      material: r2(material),
      labour: r2(labour),
      machineAndOverhead: r2(other),
      count: wos.length,
    };
  }

  /** Stock that left on the order's delivery notes, at the average it left at. */
  private async deliveredStock(
    manager: EntityManager,
    tenantId: string,
    orderId: string,
  ): Promise<number> {
    const costs = await deliveredStockCosts(manager, tenantId, [orderId]);
    return costs.get(orderId) ?? 0;
  }

  private async boughtIn(
    manager: EntityManager,
    tenantId: string,
    orderId: string,
  ): Promise<BoughtInCost> {
    const costs = await boughtInCosts(manager, tenantId, [orderId]);
    return costs.get(orderId) ?? { counted: 0, onOrder: 0, sources: [] };
  }

  /**
   * Tells the people who see cost, once, when a job passes its threshold, and
   * re-arms when it drops back under, so a second overrun alerts again.
   */
  async alertIfOverBudget(
    tenantId: string,
    orderId: string,
    dto: OrderJobCostDto,
  ): Promise<boolean> {
    const repo = this.dataSource.manager.getRepository(SalesOrder);
    if (!dto.overBudget) {
      await repo.update(
        { id: orderId, tenantId, overBudgetAlertedAt: Not(IsNull()) },
        { overBudgetAlertedAt: null },
      );
      return false;
    }
    const claimed = await repo.update(
      { id: orderId, tenantId, overBudgetAlertedAt: IsNull() },
      { overBudgetAlertedAt: new Date() },
    );
    if (!claimed.affected) return false;
    const order = await repo.findOne({ where: { id: orderId, tenantId } });
    if (!order) return false;
    const overBy = Math.round((dto.overByPct ?? 0) * 100);
    const money = (n: number) =>
      `${dto.currency} ${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
    await this.notifications.notifyHolders(
      tenantId,
      PERMISSIONS.QUOTE_VIEW_COST,
      {
        type: 'JOB_OVER_BUDGET',
        title: `${order.orderNumber} is ${overBy}% over its quoted cost`,
        body: `${order.customerName}: spent ${money(dto.actual.total)} against ${money(dto.quotedCost ?? 0)} quoted. Margin left ${money(dto.marginLeft)}.`,
        link: `/orders/${order.id}`,
        entityType: 'sales_order',
        entityId: order.id,
      },
      { refresh: true },
    );
    await this.shopEvents?.emit('sales_order.over_budget', tenantId, order.id, {
      extra: {
        quotedCost: dto.quotedCost,
        actualCost: dto.actual.total,
        overByPct: overBy,
        alertPct: Math.round(dto.alertPct * 100),
      },
    });
    return true;
  }

  /**
   * Costs land from many places (bills, claims, timesheets, stock issues), so
   * rather than hook each one this re-checks the watched orders every half
   * hour. Opening an order's cost card checks it straight away as well.
   */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async sweep(): Promise<void> {
    const orders = await this.tenantContext.runAsSystem(() =>
      this.dataSource.manager.getRepository(SalesOrder).find({
        where: { status: In([...WATCHED_ORDERS]) },
        select: { id: true, tenantId: true },
        order: { createdAt: 'DESC' },
        take: 2000,
      }),
    );
    for (const o of orders) {
      try {
        await this.tenantContext.runWithTenant(o.tenantId, async () => {
          const dto = await this.compute(
            this.dataSource.manager,
            o.tenantId,
            o.id,
          );
          await this.alertIfOverBudget(o.tenantId, o.id, dto);
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Job budget check failed for ${o.id}: ${msg}`);
      }
    }
  }
}
