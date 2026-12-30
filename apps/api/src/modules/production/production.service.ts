import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { startOfDocumentDay } from '@saas/shared';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  canTransitionWorkOrder,
  DEFAULT_BOARD_COLUMNS,
  describeShortfall,
  materialShortfall,
  untimedOperations,
  type MaterialShortfall,
  type WorkOrderCompletionDto,
  type WorkOrderShortIssue,
  elapsedMinutes,
  isOnTheFloor,
  LEDGER_ROLES,
  MAX_SESSION_MINUTES,
  rankVariance,
  type AssignWorkOrderPayload,
  type CostSplit,
  type JournalLineInput,
  type ProductionBoardColumn,
  type QuoteLineItem,
  type VarianceRow,
  type WorkOrderAssigneeDto,
  type WorkOrderDto,
  type WorkOrderQueryPayload,
} from '@saas/shared';
import {
  allocateNextSequence,
  formatTenantSequenceNumber,
} from '@/database/tenant-sequence.util';
import { activeUserInTenant } from '../approval-notifications/approval-recipients';
import { CostingService } from '../catalog/costing.service';
import { LedgerService } from '../finance/ledger.service';
import { JournalEntry } from '../finance/entities/journal-entry.entity';
import { InventoryService } from '../inventory/inventory.service';
import { JobCostService } from '../job-costing/job-cost.service';
import { machineMinutesByOperation } from '../job-costing/machine-time';
import { lockJobCosting } from '../job-costing/job-costing.lock';
import { LabourAbsorptionService } from '../job-costing/labour-absorption.service';
import { TimesheetsService } from '../job-costing/timesheets.service';
import {
  SalesOrder,
  SalesOrderLine,
} from '../orders/entities/sales-order.entity';
import { Quote } from '../quotes/entities/quote.entity';
import {
  WorkOrder,
  WorkOrderMaterial,
  WorkOrderOperation,
} from './entities/work-order.entity';
import { ProductionBoardSetting } from './entities/production-board-settings.entity';
import { ShopEventsService } from '@/common/events';
import { fxRateFor } from '../finance/fx';
import { goodPiecesByLine } from './good-pieces';

const POSTGRES_UNIQUE_VIOLATION = '23505';
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
/** UTC calendar day: the platform has no tenant time zone. */
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export interface OperationPace {
  workCenterId: string;
  /** Null: every template on that work centre together. */
  templateName: string | null;
  jobs: number;
  /** 1.4 means 40% longer than estimated. */
  ratio: number;
}

export interface CreateWorkOrdersResult {
  created: WorkOrderDto[];
  skipped: { salesOrderLineId: string; description: string; reason: string }[];
}

/**
 * Work orders: planned from a sales order line's template, run on the floor,
 * costed on completion.
 *
 * Every state-changing method takes the work order row `FOR UPDATE` first.
 * Two tablets pressing stop on the same operation, or a material issue racing
 * completion, then queue instead of both reading the same minutes or the
 * same WIP balance.
 */
@Injectable()
export class ProductionService {
  private readonly logger = new Logger(ProductionService.name);

  constructor(
    @InjectRepository(WorkOrder)
    private readonly workOrders: Repository<WorkOrder>,
    @InjectRepository(WorkOrderOperation)
    private readonly operations: Repository<WorkOrderOperation>,
    @InjectRepository(WorkOrderMaterial)
    private readonly materials: Repository<WorkOrderMaterial>,
    @InjectRepository(SalesOrder)
    private readonly salesOrders: Repository<SalesOrder>,
    @InjectRepository(SalesOrderLine)
    private readonly salesOrderLines: Repository<SalesOrderLine>,
    @InjectRepository(Quote)
    private readonly quotes: Repository<Quote>,
    @InjectRepository(ProductionBoardSetting)
    private readonly boardSettingsRepo: Repository<ProductionBoardSetting>,
    private readonly costing: CostingService,
    private readonly inventory: InventoryService,
    private readonly ledger: LedgerService,
    private readonly dataSource: DataSource,
    private readonly jobCost: JobCostService,
    private readonly timesheets: TimesheetsService,
    private readonly absorption: LabourAbsorptionService,
    @Optional()
    private readonly shopEvents?: ShopEventsService,
  ) {}

  /* ------------------------------------------------------------------ *
   * Reading
   * ------------------------------------------------------------------ */

  async floorSummary(tenantId: string) {
    const [result] = await this.workOrders.query<
      Array<{ count: number; overdue: number; dueToday: number }>
    >(
      `SELECT count(*)::int AS count,
        count(*) FILTER (WHERE due_date < $2)::int AS overdue,
        count(*) FILTER (WHERE due_date >= $2 AND due_date < $2::timestamptz + interval '24 hours')::int AS "dueToday"
       FROM work_orders WHERE tenant_id = $1 AND status IN ('RELEASED', 'IN_PROGRESS')`,
      [tenantId, startOfDocumentDay(new Date())],
    );
    return result;
  }

  async list(
    tenantId: string,
    query: WorkOrderQueryPayload,
    canSeeCost: boolean,
  ): Promise<WorkOrderDto[]> {
    const qb = this.workOrders
      .createQueryBuilder('wo')
      .where('wo.tenant_id = :tenantId', { tenantId })
      .orderBy('wo.due_date', 'ASC', 'NULLS LAST')
      .addOrderBy('wo.createdAt', 'DESC')
      .take(500);
    if (query.status)
      qb.andWhere('wo.status = :status', { status: query.status });
    if (query.salesOrderId) {
      qb.andWhere('wo.sales_order_id = :salesOrderId', {
        salesOrderId: query.salesOrderId,
      });
    }
    if (query.dueBefore) {
      qb.andWhere('wo.due_date <= :dueBefore', { dueBefore: query.dueBefore });
    }
    if (query.workCenterId) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM "work_order_operations" op WHERE op."work_order_id" = wo.id AND op."work_center_id" = :workCenterId)`,
        { workCenterId: query.workCenterId },
      );
    }
    const rows = await qb.getMany();
    return this.toDtos(tenantId, rows, canSeeCost);
  }

  /**
   * One work order with its labour panel (lists leave `labour` null).
   * Labour amounts follow `canSeeCost`; per-employee rates and amounts
   * also need `canSeePay` (payroll:read).
   */
  async get(
    tenantId: string,
    id: string,
    canSeeCost: boolean,
    canSeePay = false,
  ): Promise<WorkOrderDto> {
    const wo = await this.workOrders.findOne({ where: { id, tenantId } });
    if (!wo) throw new NotFoundException('Work order not found');
    const [dto] = await this.toDtos(tenantId, [wo], canSeeCost);
    dto.labour = await this.jobCost.breakdown(
      this.dataSource.manager,
      tenantId,
      id,
      { cost: canSeeCost, pay: canSeePay },
    );
    return dto;
  }

  /** For chat: jobs someone could be logging time against right now. */
  async findOpenByNumber(
    tenantId: string,
    woNumber: string,
  ): Promise<WorkOrder | null> {
    return this.workOrders.findOne({
      where: { tenantId, woNumber: woNumber.toUpperCase() },
    });
  }

  async listOperations(
    tenantId: string,
    workOrderId: string,
  ): Promise<WorkOrderOperation[]> {
    return this.operations.find({
      where: { tenantId, workOrderId },
      order: { sequence: 'ASC' },
    });
  }

  /* ------------------------------------------------------------------ *
   * Planning
   * ------------------------------------------------------------------ */

  /**
   * One work order per template-priced line on a sales order.
   *
   * The routing and bill of materials come from the costing engine, run
   * against the template version the quote line was priced on. A line typed
   * by hand or sold from the catalog has no routing to follow, so it is
   * skipped with a reason rather than given an empty job.
   */
  /**
   * Work orders on this sales order that are still alive.
   *
   * Used to decide whether "start production" is claiming something true: an
   * order already being made does not need to plan again, and one with nothing
   * planned and nothing plannable should not be able to say it is in
   * production at all.
   */
  /** Good pieces per sales order line, for lines whose job has finished. */
  async goodPieces(
    tenantId: string,
    salesOrderId: string,
  ): Promise<Map<string, number>> {
    return goodPiecesByLine(this.workOrders.manager, tenantId, salesOrderId);
  }

  async countLive(tenantId: string, salesOrderId: string): Promise<number> {
    return this.workOrders.count({
      where: { tenantId, salesOrderId, status: Not('CANCELLED') },
    });
  }

  async createFromSalesOrder(
    tenantId: string,
    actorId: string,
    salesOrderId: string,
    input: { salesOrderLineIds: string[] | null; dueDate: Date | null },
  ): Promise<CreateWorkOrdersResult> {
    const order = await this.salesOrders.findOne({
      where: { id: salesOrderId, tenantId },
    });
    if (!order) throw new NotFoundException('Sales order not found');
    if (order.status === 'CANCELLED' || order.status === 'CLOSED') {
      throw new BadRequestException(
        `${order.orderNumber} is ${order.status.toLowerCase()} and cannot be put into production`,
      );
    }

    const allLines = await this.salesOrderLines.find({
      where: { salesOrderId: order.id, tenantId },
      order: { sequence: 'ASC' },
    });
    const lines = input.salesOrderLineIds
      ? allLines.filter((l) => input.salesOrderLineIds!.includes(l.id))
      : allLines;
    if (
      input.salesOrderLineIds &&
      lines.length !== input.salesOrderLineIds.length
    ) {
      throw new NotFoundException('One or more lines are not on this order');
    }

    const quote = await this.quotes.findOne({
      where: { id: order.quoteId, tenantId },
    });
    const quoteItems = new Map<string, QuoteLineItem>(
      (quote?.items ?? []).map((item) => [item.id, item]),
    );

    const live = await this.workOrders.find({
      where: {
        tenantId,
        salesOrderLineId: In(lines.map((l) => l.id)),
      },
    });
    const liveLineIds = new Set(
      live
        .filter((w) => w.status !== 'CANCELLED')
        .map((w) => w.salesOrderLineId),
    );

    const result: CreateWorkOrdersResult = { created: [], skipped: [] };
    for (const line of lines) {
      const skip = (reason: string) =>
        result.skipped.push({
          salesOrderLineId: line.id,
          description: line.description,
          reason,
        });

      if (liveLineIds.has(line.id)) {
        skip('Already has a work order');
        continue;
      }
      const item = line.quoteLineId
        ? quoteItems.get(line.quoteLineId)
        : undefined;
      if (!item?.templateId) {
        skip(
          'Not priced from a product template, so there is no routing to follow',
        );
        continue;
      }

      if (!(Number(line.qtyOrdered) > 0)) {
        skip('Nothing is ordered on this line');
        continue;
      }
      // The costing engine plans whole pieces. Rounding to nearest planned
      // 1 for an order of 1.4; a part piece still has to be made.
      const qty = Math.ceil(round4(Number(line.qtyOrdered)));
      let planned: Awaited<ReturnType<CostingService['breakdownForTemplate']>>;
      try {
        planned = await this.costing.breakdownForTemplate(
          tenantId,
          item.templateId,
          item.parameters ?? {},
          qty,
          item.dielineId,
          item.operations,
        );
      } catch (err) {
        skip(
          err instanceof Error
            ? `Could not be costed: ${err.message}`
            : 'Could not be costed',
        );
        continue;
      }

      try {
        const wo = await this.dataSource.transaction((manager) =>
          this.insertWorkOrder(manager, {
            tenantId,
            actorId,
            order,
            line,
            item,
            qty,
            dueDate: input.dueDate,
            planned,
          }),
        );
        result.created.push(await this.get(tenantId, wo.id, true));
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (
          err instanceof QueryFailedError &&
          code === POSTGRES_UNIQUE_VIOLATION
        ) {
          // Someone else planned this line between our check and our insert.
          skip('Already has a work order');
          continue;
        }
        throw err;
      }
    }
    return result;
  }

  private async insertWorkOrder(
    manager: EntityManager,
    p: {
      tenantId: string;
      actorId: string;
      order: SalesOrder;
      line: SalesOrderLine;
      item: QuoteLineItem;
      qty: number;
      dueDate: Date | null;
      planned: Awaited<ReturnType<CostingService['breakdownForTemplate']>>;
    },
  ): Promise<WorkOrder> {
    // The order row, shared: a cancellation holds it FOR UPDATE while it
    // cancels the order's jobs, so a job planned now either waits and sees
    // the cancellation, or commits first and is cancelled with the others.
    const current = await manager
      .getRepository(SalesOrder)
      .createQueryBuilder('o')
      .setLock('pessimistic_read')
      .where('o.id = :id', { id: p.order.id })
      .andWhere('o.tenant_id = :tenantId', { tenantId: p.tenantId })
      .getOne();
    if (!current) throw new NotFoundException('Sales order not found');
    if (current.status === 'CANCELLED' || current.status === 'CLOSED') {
      throw new BadRequestException(
        `${current.orderNumber} is ${current.status.toLowerCase()} and cannot be put into production`,
      );
    }

    const { breakdown, template, catalog } = p.planned;
    const number = await allocateNextSequence(
      manager,
      p.tenantId,
      'work_order_number',
    );

    // The quote's cost is in the quote's currency; everything on a job is in
    // base. With no rate it is left out rather than recorded as the wrong sum.
    const quotedUnitCost = p.item.cost?.unitCost ?? null;
    const quotedRate =
      quotedUnitCost === null
        ? 1
        : await fxRateFor(manager, p.tenantId, p.order.currency).catch(
            (error: unknown) => {
              if (error instanceof BadRequestException) return null;
              throw error;
            },
          );

    const estimated: CostSplit = {
      material: breakdown.materialCost,
      machine: breakdown.machineCost,
      labor: breakdown.laborCost,
      tooling: breakdown.amortizedToolingCost,
      overhead: breakdown.overheadCost,
      total: breakdown.totalCost,
      unit: breakdown.unitCost,
    };

    const repo = manager.getRepository(WorkOrder);
    const wo = await repo.save(
      repo.create({
        tenantId: p.tenantId,
        woNumber: await formatTenantSequenceNumber(
          manager,
          p.tenantId,
          'work_order_number',
          'WO',
          number,
        ),
        status: 'PLANNED',
        salesOrderId: p.order.id,
        salesOrderLineId: p.line.id,
        description: p.line.description,
        templateId: template.id,
        templateKey: template.templateKey,
        templateName: template.name,
        templateVersion: template.version,
        parameters: (p.item.parameters ?? {}) as Record<string, unknown>,
        qty: p.qty,
        dueDate: p.dueDate,
        // The rate the estimate used — the template's own or the shop rate
        // at the time — so later changes to either leave this job alone.
        overheadPct: breakdown.overheadPct,
        quotedUnitCost:
          quotedUnitCost === null || quotedRate === null
            ? null
            : quotedUnitCost * quotedRate,
        estimatedCost: estimated,
        createdById: p.actorId,
      }),
    );

    const opRepo = manager.getRepository(WorkOrderOperation);
    await opRepo.save(
      [...breakdown.operations]
        .sort((a, b) => a.sequence - b.sequence)
        .map((op, index) => {
          const center = op.workCenterId
            ? catalog.workCenters[op.workCenterId]
            : undefined;
          return opRepo.create({
            tenantId: p.tenantId,
            workOrderId: wo.id,
            sequence: index + 1,
            operationKey: op.key,
            label: op.label,
            workCenterId: op.workCenterId,
            workCenterName: op.workCenterName,
            status: 'PENDING',
            estimatedSetupMinutes: op.setupMinutes,
            estimatedRunMinutes: op.runMinutes,
            estimatedChargedMinutes: op.chargedMinutes,
            machineCostPerHour: center?.machineCostPerHour ?? 0,
            laborCostPerHour: center?.laborCostPerHour ?? 0,
            // The engine applied this to the run minutes above; the costing
            // review measures actual time against it.
            plannedScrapPct: center ? (center.scrapPct ?? 0) : null,
          });
        }),
    );

    // The unique index is per material, and two template lines can draw on
    // the same board. Their allowances can differ, so the combined one is
    // planned over net: what the job was planned to draw against what it
    // needed before waste.
    const byMaterial = new Map<string, WorkOrderMaterial>();
    const netNeed = new Map<string, number>();
    const matRepo = manager.getRepository(WorkOrderMaterial);
    for (const m of breakdown.materials) {
      // Money paid to a supplier is billed, not drawn from the shelf.
      if (m.uom === 'AMOUNT') continue;
      const net = m.purchaseUnits / (1 + (m.wastePct ?? 0));
      netNeed.set(m.materialId, (netNeed.get(m.materialId) ?? 0) + net);
      const existing = byMaterial.get(m.materialId);
      if (existing) {
        existing.qtyPlanned = round4(existing.qtyPlanned + m.purchaseUnits);
        continue;
      }
      byMaterial.set(
        m.materialId,
        matRepo.create({
          tenantId: p.tenantId,
          workOrderId: wo.id,
          materialId: m.materialId,
          materialName: m.materialName,
          uom: m.uom,
          qtyPlanned: round4(m.purchaseUnits),
          estimatedUnitCost: m.unitCost,
        }),
      );
    }
    for (const [materialId, row] of byMaterial) {
      const net = netNeed.get(materialId) ?? 0;
      row.plannedWastePct =
        net > 0
          ? Math.round((row.qtyPlanned / net - 1) * 10_000) / 10_000
          : null;
    }
    if (byMaterial.size) await matRepo.save([...byMaterial.values()]);

    return wo;
  }

  /* ------------------------------------------------------------------ *
   * Board Configuration & Movement
   * ------------------------------------------------------------------ */

  async getBoardColumns(tenantId: string): Promise<ProductionBoardColumn[]> {
    const setting = await this.boardSettingsRepo.findOne({
      where: { tenantId },
    });
    if (setting && setting.columns && setting.columns.length > 0) {
      return [...setting.columns].sort((a, b) => a.sequence - b.sequence);
    }
    return DEFAULT_BOARD_COLUMNS;
  }

  async updateBoardColumns(
    tenantId: string,
    columns: ProductionBoardColumn[],
  ): Promise<ProductionBoardColumn[]> {
    const normalized = columns.map((col, idx) => ({
      ...col,
      sequence: idx,
    }));
    try {
      let setting = await this.boardSettingsRepo.findOne({
        where: { tenantId },
      });
      if (!setting) {
        setting = this.boardSettingsRepo.create({
          tenantId,
          columns: normalized,
        });
      } else {
        setting.columns = normalized;
      }
      await this.boardSettingsRepo.save(setting);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (
        (err instanceof QueryFailedError &&
          code === POSTGRES_UNIQUE_VIOLATION) ||
        code === POSTGRES_UNIQUE_VIOLATION
      ) {
        const setting = await this.boardSettingsRepo.findOne({
          where: { tenantId },
        });
        if (setting) {
          setting.columns = normalized;
          await this.boardSettingsRepo.save(setting);
        }
      } else {
        throw err;
      }
    }
    return normalized;
  }

  /** Active members a job can be given to. */
  assignees(tenantId: string): Promise<WorkOrderAssigneeDto[]> {
    return this.workOrders.query(
      `SELECT "id", trim("firstName" || ' ' || "lastName") AS "name" FROM "users"
        WHERE "tenant_id" = $1 AND "isActive" ORDER BY 2, 1`,
      [tenantId],
    );
  }

  /** Gives a job, or one step of it, to someone. Null takes it back. */
  async assign(
    tenantId: string,
    id: string,
    { assigneeId, operationId }: AssignWorkOrderPayload,
    canSeeCost: boolean,
  ): Promise<WorkOrderDto> {
    if (
      assigneeId &&
      !(await activeUserInTenant(this.workOrders, tenantId, assigneeId))
    ) {
      throw new BadRequestException('That person is not an active member');
    }
    await this.dataSource.transaction(async (manager) => {
      const wo = await this.lock(manager, tenantId, id);
      if (wo.status === 'COMPLETE' || wo.status === 'CANCELLED') {
        throw new BadRequestException(
          `${wo.woNumber} is ${wo.status.toLowerCase()}`,
        );
      }
      if (operationId) {
        const op = await this.findOperation(manager, wo, operationId);
        await manager
          .getRepository(WorkOrderOperation)
          .update({ id: op.id }, { assigneeId });
      } else {
        await manager
          .getRepository(WorkOrder)
          .update({ id: wo.id, tenantId }, { assigneeId });
      }
    });
    return this.get(tenantId, id, canSeeCost);
  }

  async updateWorkOrderColumn(
    tenantId: string,
    id: string,
    columnId: string,
    actorId: string,
    canSeeCost: boolean,
  ): Promise<WorkOrderDto> {
    const columns = await this.getBoardColumns(tenantId);
    const targetCol = columns.find((c) => c.id === columnId);
    if (!targetCol) {
      throw new BadRequestException(
        `Target column "${columnId}" not found on board`,
      );
    }

    const currentWo = await this.workOrders.findOne({
      where: { id, tenantId },
    });
    if (!currentWo) throw new NotFoundException('Work order not found');

    if (currentWo.status === 'COMPLETE' || currentWo.status === 'CANCELLED') {
      throw new BadRequestException(
        `Cannot move a ${currentWo.status.toLowerCase()} work order`,
      );
    }

    if (targetCol.status === 'COMPLETE') {
      if (currentWo.status === 'PLANNED') {
        throw new BadRequestException(
          'Cannot complete a planned job without releasing first',
        );
      }
      return this.complete(
        tenantId,
        id,
        actorId,
        { qtyCompleted: null, columnId: targetCol.id },
        canSeeCost,
      );
    }

    await this.dataSource.transaction(async (manager) => {
      const wo = await this.lock(manager, tenantId, id);
      if (wo.status === 'COMPLETE' || wo.status === 'CANCELLED') {
        throw new BadRequestException(
          `Cannot move a ${wo.status.toLowerCase()} work order`,
        );
      }

      const wasPlanned = wo.status === 'PLANNED';
      if (targetCol.status !== wo.status) {
        await this.assertOrderNotCancelled(manager, wo, 'moved on');
        if (wo.status === 'PLANNED' && targetCol.status === 'IN_PROGRESS') {
          wo.releasedAt = new Date();
          wo.status = 'IN_PROGRESS';
        } else {
          if (!canTransitionWorkOrder(wo.status, targetCol.status)) {
            throw new BadRequestException(
              `Cannot move work order from ${wo.status} to ${targetCol.status}`,
            );
          }
          if (targetCol.status === 'RELEASED') {
            wo.status = 'RELEASED';
            wo.releasedAt = new Date();
          } else if (targetCol.status === 'IN_PROGRESS') {
            wo.status = 'IN_PROGRESS';
          }
        }
      }

      wo.parameters = {
        ...(wo.parameters || {}),
        columnId: targetCol.id,
      };
      await manager.getRepository(WorkOrder).save(wo);
      if (wo.status === 'IN_PROGRESS') {
        await this.markOrderInProduction(manager, wo);
      }
      if (wasPlanned && wo.status !== 'PLANNED') {
        await this.shopEvents?.emit('work_order.released', tenantId, wo.id, {
          manager,
        });
      }
    });

    return this.get(tenantId, id, canSeeCost);
  }

  /* ------------------------------------------------------------------ *
   * Lifecycle
   * ------------------------------------------------------------------ */

  async release(
    tenantId: string,
    id: string,
    canSeeCost = false,
  ): Promise<WorkOrderDto> {
    await this.dataSource.transaction(async (manager) => {
      const wo = await this.lock(manager, tenantId, id);
      this.assertTransition(wo, 'RELEASED');
      await this.assertOrderNotCancelled(manager, wo, 'released');
      wo.status = 'RELEASED';
      wo.releasedAt = new Date();
      await manager.getRepository(WorkOrder).save(wo);
      await this.shopEvents?.emit('work_order.released', tenantId, wo.id, {
        manager,
      });
    });
    return this.get(tenantId, id, canSeeCost);
  }

  /**
   * Finishes the job and posts what it cost.
   *
   * Operations nobody touched are marked skipped rather than done-in-zero-
   * minutes; counted as zero they would drag the variance report towards
   * "the estimate was pessimistic" for work that simply was not recorded.
   * A running timer blocks completion, because stopping it on the operator's
   * behalf would guess at when they actually finished.
   *
   * Planned material not yet issued (scaled to the good pieces) blocks
   * completion: the job would move only what was issued to cost of sales,
   * look far cheaper than it was, and leave the material on a shelf it is no
   * longer on. The caller says what to do instead: `backflush` issues the
   * rest from stock now, `acceptShortIssue` completes anyway and records
   * what was missing on the job.
   */
  async complete(
    tenantId: string,
    id: string,
    actorId: string,
    input: {
      qtyCompleted: number | null;
      /** Made and thrown away: their material is charged to the job too. */
      qtyScrapped?: number;
      columnId?: string;
      backflush?: boolean;
      acceptShortIssue?: boolean;
    },
    canSeeCost: boolean,
  ): Promise<WorkOrderDto> {
    let completion: WorkOrderCompletionDto | undefined;
    if (input.columnId) {
      const columns = await this.getBoardColumns(tenantId);
      const target = columns.find((c) => c.id === input.columnId);
      if (!target || target.status !== 'COMPLETE') {
        throw new BadRequestException('Invalid completion column');
      }
    }

    await this.dataSource.transaction(async (manager) => {
      await lockJobCosting(manager, tenantId);
      const wo = await this.lock(manager, tenantId, id);
      this.assertTransition(wo, 'COMPLETE');
      await this.assertOrderNotCancelled(manager, wo, 'completed');
      await this.markOrderInProduction(manager, wo);

      const ops = await manager.getRepository(WorkOrderOperation).find({
        where: { workOrderId: wo.id },
        order: { sequence: 'ASC' },
      });
      const running = ops.find((op) => op.status === 'RUNNING');
      if (running) {
        throw new BadRequestException(
          `"${running.label}" is still running. Stop it first so the time recorded is the time it took.`,
        );
      }
      const qtyCompleted = input.qtyCompleted ?? wo.qty;
      const mats = await manager.getRepository(WorkOrderMaterial).find({
        where: { workOrderId: wo.id },
      });
      const shortfall = materialShortfall(
        mats,
        Number(wo.qty),
        qtyCompleted,
        input.qtyScrapped ?? 0,
      );
      const backflushed: MaterialShortfall[] = [];
      let shortIssue: WorkOrderShortIssue | null = null;
      if (shortfall.length && input.backflush) {
        const outOfStock: string[] = [];
        for (const row of shortfall) {
          const mat = mats.find((m) => m.id === row.id)!;
          try {
            await this.moveMaterial(
              manager,
              tenantId,
              wo,
              mat,
              row.short,
              actorId,
            );
            backflushed.push(row);
          } catch (err) {
            // The stock check throws before anything is written, so the
            // others can still be tried and every shortage named at once.
            if (!(err instanceof BadRequestException)) throw err;
            outOfStock.push(
              `${row.materialName} (${row.short} ${row.uom.toLowerCase()} needed: ${err.message})`,
            );
          }
        }
        if (outOfStock.length) {
          throw new BadRequestException(
            `Not enough stock to issue the rest of the material for ${wo.woNumber}: ${outOfStock.join('; ')}. Book in the stock, or complete without it.`,
          );
        }
      } else if (shortfall.length && input.acceptShortIssue) {
        shortIssue = {
          acceptedById: actorId,
          acceptedAt: new Date().toISOString(),
          materials: shortfall,
        };
      } else if (shortfall.length) {
        throw new BadRequestException(
          `${wo.woNumber} has not had all its material issued for ${qtyCompleted} pieces — ${describeShortfall(shortfall)}. Issue it, issue the rest from stock as you complete, or complete anyway.`,
        );
      }

      const now = new Date();
      const skippedOperations: string[] = [];
      for (const op of ops) {
        if (op.status === 'PENDING') {
          op.status = 'SKIPPED';
          skippedOperations.push(op.label);
        } else if (op.status === 'PAUSED') {
          op.status = 'DONE';
          op.completedAt = now;
        }
      }
      // Whole-row save is safe here: lockJobCosting and the work order row
      // lock are held, and every writer of these operations takes one of them.
      await manager.getRepository(WorkOrderOperation).save(ops);
      completion = {
        skippedOperations,
        backflushed,
        shortIssue: shortIssue?.materials ?? [],
        untimedOperations: untimedOperations(ops),
      };

      const wip = money(
        mats.reduce((sum, m) => sum + Number(m.valueIssued), 0),
      );

      const { cost, split, status } = await this.jobCost.costFor(
        manager,
        tenantId,
        wo,
        ops,
        wip,
        qtyCompleted,
      );
      const patch: QueryDeepPartialEntity<WorkOrder> = {
        actualCost: cost,
        labourStatus: status,
        labourSplit: split,
        status: 'COMPLETE',
        qtyCompleted,
        completedAt: now,
        completedById: actorId,
      };
      if (shortIssue) {
        patch.shortIssue = shortIssue;
      }
      if (input.columnId) {
        patch.parameters = {
          ...(wo.parameters || {}),
          columnId: input.columnId,
        };
      }
      await manager
        .getRepository(WorkOrder)
        .update({ id: wo.id, tenantId }, patch);

      // Material issued and the labour payroll has absorbed so far both
      // leave WIP now. Labour absorbed later (a run approved after this)
      // reaches COGS through that run (J19): directly when today is on or
      // before its period end, otherwise via WIP and its LAB-DONE dated
      // today. Machine time is measured, never posted.
      const labour = await this.absorption.wipLabour(manager, tenantId, wo.id);
      const moved = money(wip + labour.amount);
      if (moved > 0) {
        await this.post(manager, tenantId, {
          entryNumber: `JE-${wo.woNumber}-DONE`,
          workOrderId: wo.id,
          amount: moved,
          lines: [
            {
              role: LEDGER_ROLES.COGS,
              accountName: 'Cost of goods sold',
              debit: moved,
              credit: 0,
              description: `${wo.woNumber} completed`,
            },
            {
              role: LEDGER_ROLES.WIP,
              accountName: 'Work in progress',
              debit: 0,
              credit: moved,
              description: `${wo.woNumber} completed`,
            },
          ],
        });
      }
      await this.absorption.clear(manager, tenantId, labour.ids, 'COGS');

      await this.shopEvents?.emit('work_order.completed', tenantId, wo.id, {
        manager,
        actorUserId: actorId,
      });
      // The order is ready once none of its jobs is still being made.
      if (this.shopEvents && wo.salesOrderId) {
        const unfinished = await manager.getRepository(WorkOrder).count({
          where: {
            tenantId,
            salesOrderId: wo.salesOrderId,
            status: Not(In(['COMPLETE', 'CANCELLED'])),
          },
        });
        if (unfinished === 0) {
          await this.shopEvents.emit(
            'sales_order.ready',
            tenantId,
            wo.salesOrderId,
            { manager, actorUserId: actorId },
          );
        }
      }
    });
    return { ...(await this.get(tenantId, id, canSeeCost)), completion };
  }

  /**
   * Material still on the job has to go back to the shelf, or it stays in WIP
   * with no job to clear it. Labour payroll absorbed into WIP returns to
   * overhead (Dr 6390 / Cr WIP): it was spent, but on nothing that sells.
   */
  async cancel(
    tenantId: string,
    id: string,
    reason: string | null,
    canSeeCost = false,
  ): Promise<WorkOrderDto> {
    await this.dataSource.transaction(async (manager) => {
      await lockJobCosting(manager, tenantId);
      const wo = await this.lock(manager, tenantId, id);
      await this.cancelLocked(manager, tenantId, wo, reason);
    });
    return this.get(tenantId, id, canSeeCost);
  }

  /**
   * Cancels the live jobs of a sales order that is being cancelled, inside
   * the caller's transaction (which holds the order row `FOR UPDATE`).
   *
   * The jobs follow the same rules as cancelling them one by one: a completed
   * job cannot be cancelled, and material still on a job has to go back to
   * the shelf first. Either refuses the whole order cancellation, so the order
   * is never cancelled with work still standing against it.
   */
  async cancelForSalesOrder(
    manager: EntityManager,
    tenantId: string,
    order: Pick<SalesOrder, 'id' | 'orderNumber'>,
    reason: string | null,
  ): Promise<void> {
    await lockJobCosting(manager, tenantId);
    const jobs = await manager.getRepository(WorkOrder).find({
      where: { tenantId, salesOrderId: order.id, status: Not('CANCELLED') },
    });
    if (!jobs.length) return;

    const locked: WorkOrder[] = [];
    for (const job of jobs) {
      locked.push(await this.lock(manager, tenantId, job.id));
    }
    const live = locked.filter((wo) => wo.status !== 'CANCELLED');

    const complete = live.filter((wo) => wo.status === 'COMPLETE');
    if (complete.length) {
      throw new BadRequestException(
        `${order.orderNumber} cannot be cancelled: ${complete
          .map((wo) => wo.woNumber)
          .join(
            ', ',
          )} ${complete.length === 1 ? 'is' : 'are'} already complete.`,
      );
    }
    const mats = live.length
      ? await manager.getRepository(WorkOrderMaterial).find({
          where: { workOrderId: In(live.map((wo) => wo.id)) },
        })
      : [];
    const onJob = mats.filter(
      (m) => Number(m.qtyIssued) - Number(m.qtyReturned) > 0,
    );
    if (onJob.length) {
      const woNumber = new Map(live.map((wo) => [wo.id, wo.woNumber]));
      throw new BadRequestException(
        `${order.orderNumber} cannot be cancelled while material is on its jobs. Return ${onJob
          .map((m) => `${m.materialName} (${woNumber.get(m.workOrderId)})`)
          .join(', ')} to stock first.`,
      );
    }

    const jobReason = `${order.orderNumber} cancelled${reason ? `: ${reason}` : ''}`;
    for (const wo of live) {
      await this.cancelLocked(manager, tenantId, wo, jobReason);
    }
  }

  /** Caller holds `lockJobCosting` and the work order row. */
  private async cancelLocked(
    manager: EntityManager,
    tenantId: string,
    wo: WorkOrder,
    reason: string | null,
  ): Promise<void> {
    this.assertTransition(wo, 'CANCELLED');
    const mats = await manager.getRepository(WorkOrderMaterial).find({
      where: { workOrderId: wo.id },
    });
    const onJob = mats.filter(
      (m) => Number(m.qtyIssued) - Number(m.qtyReturned) > 0,
    );
    if (onJob.length) {
      throw new BadRequestException(
        `Return ${onJob.map((m) => m.materialName).join(', ')} to stock before cancelling ${wo.woNumber}.`,
      );
    }
    const labour = await this.absorption.wipLabour(manager, tenantId, wo.id);
    if (labour.amount > 0) {
      const description = `${wo.woNumber} cancelled: labour back to overhead`;
      await this.post(manager, tenantId, {
        entryNumber: `JE-${wo.woNumber}-LAB-CANCEL`,
        workOrderId: wo.id,
        amount: labour.amount,
        lines: [
          {
            role: LEDGER_ROLES.LABOUR_ABSORBED,
            accountName: 'Labour absorbed',
            debit: labour.amount,
            credit: 0,
            description,
          },
          {
            role: LEDGER_ROLES.WIP,
            accountName: 'Work in progress',
            debit: 0,
            credit: labour.amount,
            description,
          },
        ],
      });
    }
    await this.absorption.clear(manager, tenantId, labour.ids, 'EXPENSE');
    await manager
      .getRepository(WorkOrderOperation)
      .update(
        { workOrderId: wo.id, status: 'RUNNING' },
        { status: 'PAUSED', runningSince: null },
      );
    await manager.getRepository(WorkOrder).update(
      { id: wo.id, tenantId },
      {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelReason: reason,
      },
    );
    await this.shopEvents?.emit('work_order.cancelled', tenantId, wo.id, {
      manager,
    });
  }

  /* ------------------------------------------------------------------ *
   * The shop floor
   * ------------------------------------------------------------------ */

  async startOperation(
    tenantId: string,
    id: string,
    operationId: string,
    actorId: string,
  ): Promise<WorkOrderDto> {
    await this.dataSource.transaction(async (manager) => {
      const wo = await this.lockOnFloor(manager, tenantId, id);
      const op = await this.findOperation(manager, wo, operationId);
      if (op.status === 'RUNNING') return; // a double tap is not an error
      if (op.status === 'DONE' || op.status === 'SKIPPED') {
        throw new BadRequestException(`"${op.label}" is already finished`);
      }
      const now = new Date();
      op.status = 'RUNNING';
      op.runningSince = now;
      op.startedAt = op.startedAt ?? now;
      op.operatorId = actorId;
      await manager.getRepository(WorkOrderOperation).save(op);
      await this.markInProgress(manager, wo);
    });
    return this.get(tenantId, id, false);
  }

  /**
   * Stops the clock. `finish` also marks the operation done.
   *
   * A session longer than twelve hours is capped and the cap is reported, on
   * the assumption that somebody went home without pressing stop.
   */
  async stopOperation(
    tenantId: string,
    id: string,
    operationId: string,
    finish: boolean,
    actorId: string,
  ): Promise<{ workOrder: WorkOrderDto; capped: boolean }> {
    let capped = false;
    await this.dataSource.transaction(async (manager) => {
      await lockJobCosting(manager, tenantId);
      // Stopping a clock records time already spent, so it stays possible
      // on a job whose order was cancelled.
      const wo = await this.lockOnFloor(manager, tenantId, id, {
        orderMayBeCancelled: true,
      });
      const op = await this.findOperation(manager, wo, operationId);
      if (op.status === 'DONE' || op.status === 'SKIPPED') {
        if (finish) return;
        throw new BadRequestException(`"${op.label}" is already finished`);
      }
      const now = new Date();
      let added = 0;
      const sessionStart = op.runningSince;
      if (op.status === 'RUNNING' && op.runningSince) {
        const session = elapsedMinutes(op.runningSince, now);
        capped = session > MAX_SESSION_MINUTES;
        added = Math.min(session, MAX_SESSION_MINUTES);
        op.actualMinutes = Math.round((op.actualMinutes + added) * 100) / 100;
      } else if (!finish) {
        throw new BadRequestException(`"${op.label}" is not running`);
      }
      op.runningSince = null;
      op.status = finish ? 'DONE' : 'PAUSED';
      if (finish) op.completedAt = now;
      op.startedAt = op.startedAt ?? now;
      await manager.getRepository(WorkOrderOperation).save(op);
      if (added > 0 && sessionStart) {
        // J20: the hours are the operator's who started the clock, not
        // whoever pressed stop (a supervisor closing someone's session).
        await this.recordClock(manager, tenantId, {
          userId: op.operatorId ?? actorId,
          workOrderId: wo.id,
          operationId: op.id,
          minutes: added,
          workDate: isoDay(sessionStart),
        });
      }
    });
    return { workOrder: await this.get(tenantId, id, false), capped };
  }

  /** Time recorded after the fact: from a timesheet, or a chat message. */
  async logTime(
    tenantId: string,
    id: string,
    operationId: string,
    actorId: string,
    minutes: number,
  ): Promise<WorkOrderDto> {
    if (!(minutes > 0))
      throw new BadRequestException('Log more than zero minutes');
    await this.dataSource.transaction(async (manager) => {
      await lockJobCosting(manager, tenantId);
      const wo = await this.lockOnFloor(manager, tenantId, id);
      const op = await this.findOperation(manager, wo, operationId);
      if (op.status === 'SKIPPED') {
        throw new BadRequestException(`"${op.label}" was skipped`);
      }
      op.actualMinutes = Math.round((op.actualMinutes + minutes) * 100) / 100;
      op.operatorId = op.operatorId ?? actorId;
      op.startedAt = op.startedAt ?? new Date();
      if (op.status === 'PENDING') op.status = 'PAUSED';
      await manager.getRepository(WorkOrderOperation).save(op);
      await this.markInProgress(manager, wo);
      await this.recordClock(manager, tenantId, {
        userId: actorId,
        workOrderId: wo.id,
        operationId: op.id,
        minutes,
        workDate: isoDay(new Date()),
      });
    });
    return this.get(tenantId, id, false);
  }

  /**
   * Issues material to the job (positive qty) or returns it (negative).
   *
   * Issue: Dr WIP / Cr Inventory at the moving average.
   * Return: Dr Inventory / Cr WIP at the average the job was charged. A full
   * return takes back exactly the value left on the job, so WIP for a
   * cancelled job returns to zero rather than to a rounding residue.
   */
  async issueMaterial(
    tenantId: string,
    id: string,
    actorId: string,
    input: { workOrderMaterialId: string; qty: number; locationId?: string },
    canSeeCost: boolean,
  ): Promise<WorkOrderDto> {
    await this.dataSource.transaction(async (manager) => {
      // A return stays possible on a cancelled order: material has to go back
      // to the shelf before its job can be cancelled.
      const wo = await this.lockOnFloor(manager, tenantId, id, {
        orderMayBeCancelled: input.qty < 0,
      });
      const mat = await manager
        .getRepository(WorkOrderMaterial)
        .createQueryBuilder('m')
        .setLock('pessimistic_write')
        .where('m.id = :mid', { mid: input.workOrderMaterialId })
        .andWhere('m.work_order_id = :wid', { wid: wo.id })
        .getOne();
      if (!mat)
        throw new NotFoundException('That material is not on this work order');

      await this.moveMaterial(
        manager,
        tenantId,
        wo,
        mat,
        input.qty,
        actorId,
        input.locationId,
      );
      if (input.qty > 0) await this.markInProgress(manager, wo);
    });
    return this.get(tenantId, id, canSeeCost);
  }

  /**
   * Moves material between the shelf and the job and posts it: an issue
   * (positive qty) Dr WIP / Cr Inventory at the moving average, a return
   * (negative) the other way at what the job was charged. The caller holds
   * the work order row lock.
   */
  private async moveMaterial(
    manager: EntityManager,
    tenantId: string,
    wo: WorkOrder,
    mat: WorkOrderMaterial,
    signedQty: number,
    actorId: string,
    locationId?: string,
  ): Promise<void> {
    const input = { qty: signedQty, locationId };
    const onJob = round4(Number(mat.qtyIssued) - Number(mat.qtyReturned));
    const isReturn = input.qty < 0;
    const qty = Math.abs(input.qty);
    if (isReturn && qty > onJob + 1e-9) {
      throw new BadRequestException(
        `Only ${onJob} ${mat.uom.toLowerCase()} of ${mat.materialName} is on this job to return`,
      );
    }
    const returnUnitCost = onJob > 0 ? Number(mat.valueIssued) / onJob : 0;

    const { movement, value: stockValue } =
      await this.inventory.moveForWorkOrder(manager, {
        tenantId,
        materialId: mat.materialId,
        locationId: input.locationId,
        qty: input.qty,
        workOrderId: wo.id,
        workOrderNumber: wo.woNumber,
        actorId,
        returnUnitCost,
      });

    const fullReturn = isReturn && Math.abs(qty - onJob) < 1e-9;
    const value = fullReturn ? money(Number(mat.valueIssued)) : stockValue;

    if (isReturn) {
      mat.qtyReturned = round4(Number(mat.qtyReturned) + qty);
      mat.valueIssued = fullReturn
        ? 0
        : round4(Number(mat.valueIssued) - value);
    } else {
      mat.qtyIssued = round4(Number(mat.qtyIssued) + qty);
      mat.valueIssued = round4(Number(mat.valueIssued) + value);
    }
    mat.lastStockMovementId = movement.id;
    await manager.getRepository(WorkOrderMaterial).save(mat);

    if (value > 0) {
      const description = `${wo.woNumber}: ${isReturn ? 'returned' : 'issued'} ${qty} ${mat.materialName}`;
      const wipLine = {
        role: LEDGER_ROLES.WIP,
        accountName: 'Work in progress',
        description,
      };
      const invLine = {
        role: LEDGER_ROLES.INVENTORY,
        accountName: 'Inventory',
        description,
      };
      await this.post(manager, tenantId, {
        entryNumber: `JE-${wo.woNumber}-${isReturn ? 'RET' : 'ISS'}-${movement.id.slice(0, 8)}`,
        workOrderId: wo.id,
        amount: value,
        lines: isReturn
          ? [
              { ...invLine, debit: value, credit: 0 },
              { ...wipLine, debit: 0, credit: value },
            ]
          : [
              { ...wipLine, debit: value, credit: 0 },
              { ...invLine, debit: 0, credit: value },
            ],
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * The report
   * ------------------------------------------------------------------ */

  /**
   * How long finished steps took against their estimate, per work centre and,
   * where there is enough history, per template on it. Steps closed without
   * any recorded time say nothing about pace and are left out.
   */
  async operationPace(tenantId: string, since: Date): Promise<OperationPace[]> {
    return this.workOrders.query(
      `SELECT op."work_center_id" AS "workCenterId",
              CASE WHEN GROUPING(wo."template_name") = 0 THEN wo."template_name" END AS "templateName",
              count(DISTINCT wo."id")::int AS "jobs",
              (sum(op."actual_minutes") / sum(op."estimated_setup_minutes" + op."estimated_run_minutes"))::float AS "ratio"
         FROM "work_order_operations" op
         JOIN "work_orders" wo ON wo."id" = op."work_order_id"
        WHERE wo."tenant_id" = $1 AND wo."status" = 'COMPLETE' AND wo."completed_at" >= $2
          AND op."status" = 'DONE' AND op."actual_minutes" > 0
          AND op."estimated_setup_minutes" + op."estimated_run_minutes" > 0
        GROUP BY GROUPING SETS ((op."work_center_id", wo."template_name"), (op."work_center_id"))
       HAVING GROUPING(wo."template_name") = 1 OR wo."template_name" IS NOT NULL`,
      [tenantId, since],
    );
  }

  /**
   * Estimated against actual minutes for every finished operation on a
   * completed job, ranked by what the error cost.
   *
   * The estimate compared is setup plus run — the engine's time — not the
   * charged minutes, which include a work centre's minimum charge. A minimum
   * charge is a pricing rule, not a prediction of how long anything takes.
   */
  async varianceReport(
    tenantId: string,
    range: { from?: Date; to?: Date } = {},
  ): Promise<{
    rows: VarianceRow[];
    jobs: number;
    from: string | null;
    to: string | null;
  }> {
    const qb = this.operations
      .createQueryBuilder('op')
      .innerJoin(WorkOrder, 'wo', 'wo.id = op.work_order_id')
      .select([
        'op.id AS "operationId"',
        'wo.id AS "workOrderId"',
        'wo.template_key AS "templateKey"',
        'wo.template_name AS "templateName"',
        'wo.template_version AS "templateVersion"',
        'op.work_center_id AS "workCenterId"',
        'op.work_center_name AS "workCenterName"',
        'op.estimated_setup_minutes AS "setup"',
        'op.estimated_run_minutes AS "run"',
        'op.actual_minutes AS "actual"',
        'op.labor_cost_per_hour AS "labor"',
        'op.machine_cost_per_hour AS "machine"',
      ])
      .where('wo.tenant_id = :tenantId', { tenantId })
      .andWhere(`wo.status = 'COMPLETE'`)
      .andWhere(`op.status = 'DONE'`);
    if (range.from)
      qb.andWhere('wo.completed_at >= :from', { from: range.from });
    if (range.to) qb.andWhere('wo.completed_at < :to', { to: range.to });

    const raw = await qb.getRawMany<Record<string, string | number | null>>();
    // Estimates are machine time: a crew's shared hours count once.
    const ran = await machineMinutesByOperation(
      this.dataSource.manager,
      tenantId,
      raw.map((r) => ({
        id: String(r.operationId),
        actualMinutes: Number(r.actual),
      })),
    );
    const rows = rankVariance(
      raw.map((r) => ({
        templateKey: (r.templateKey as string) ?? null,
        templateName: (r.templateName as string) ?? null,
        templateVersion:
          r.templateVersion == null ? null : Number(r.templateVersion),
        workCenterId: r.workCenterId == null ? null : String(r.workCenterId),
        workCenterName: String(r.workCenterName),
        estimatedMinutes: Number(r.setup) + Number(r.run),
        actualMinutes: ran.get(String(r.operationId)) ?? Number(r.actual),
        laborCostPerHour: Number(r.labor),
        machineCostPerHour: Number(r.machine),
      })),
    );
    return {
      rows,
      jobs: new Set(raw.map((r) => r.workOrderId)).size,
      from: range.from?.toISOString() ?? null,
      to: range.to?.toISOString() ?? null,
    };
  }

  /* ------------------------------------------------------------------ *
   * Internals
   * ------------------------------------------------------------------ */

  private async lock(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<WorkOrder> {
    const wo = await manager
      .getRepository(WorkOrder)
      .createQueryBuilder('wo')
      .setLock('pessimistic_write')
      .where('wo.id = :id', { id })
      .andWhere('wo.tenant_id = :tenantId', { tenantId })
      .getOne();
    if (!wo) throw new NotFoundException('Work order not found');
    return wo;
  }

  /**
   * The clock's timesheet entry. The floor is never blocked by accounting:
   * recordClock returns null for every expected skip, and anything it throws
   * is rolled back to a savepoint so the minutes still stand.
   */
  private async recordClock(
    manager: EntityManager,
    tenantId: string,
    a: Parameters<TimesheetsService['recordClock']>[2],
  ): Promise<void> {
    try {
      await manager.transaction((m) =>
        this.timesheets.recordClock(m, tenantId, a),
      );
    } catch (err) {
      // Never block the floor: the minutes stay on the operation, unlinked.
      this.logger.warn(
        `Clock entry skipped (tenant ${tenantId}, work order ${a.workOrderId}, operation ${a.operationId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async lockOnFloor(
    manager: EntityManager,
    tenantId: string,
    id: string,
    opts: { orderMayBeCancelled?: boolean } = {},
  ): Promise<WorkOrder> {
    const wo = await this.lock(manager, tenantId, id);
    if (!isOnTheFloor(wo.status)) {
      throw new BadRequestException(
        wo.status === 'PLANNED'
          ? `${wo.woNumber} has not been released to the floor yet`
          : `${wo.woNumber} is ${wo.status.toLowerCase()}`,
      );
    }
    if (!opts.orderMayBeCancelled) {
      await this.assertOrderNotCancelled(manager, wo, 'worked on');
    }
    return wo;
  }

  /**
   * No new work on a job whose sales order was cancelled. Read after the
   * work order row is locked: `OrdersService.cancel` locks every live job of
   * the order before it commits, so a cancellation is either visible here or
   * waits for this transaction and then sees what it did.
   */
  private async assertOrderNotCancelled(
    manager: EntityManager,
    wo: WorkOrder,
    verb: string,
  ): Promise<void> {
    if (!wo.salesOrderId) return;
    const order = await manager.getRepository(SalesOrder).findOne({
      where: { id: wo.salesOrderId, tenantId: wo.tenantId },
    });
    if (order?.status === 'CANCELLED') {
      throw new BadRequestException(
        `${order.orderNumber} has been cancelled, so ${wo.woNumber} cannot be ${verb}. Cancel the work order instead.`,
      );
    }
  }

  private async findOperation(
    manager: EntityManager,
    wo: WorkOrder,
    operationId: string,
  ): Promise<WorkOrderOperation> {
    const op = await manager.getRepository(WorkOrderOperation).findOne({
      where: { id: operationId, workOrderId: wo.id },
    });
    if (!op)
      throw new NotFoundException('That operation is not on this work order');
    return op;
  }

  private async markInProgress(
    manager: EntityManager,
    wo: WorkOrder,
  ): Promise<void> {
    if (wo.status === 'RELEASED') {
      wo.status = 'IN_PROGRESS';
      await manager.getRepository(WorkOrder).save(wo);
      await this.markOrderInProduction(manager, wo);
    }
  }

  /**
   * Work has begun, so its order is in production, however the job was
   * raised: one planned from the order page and run on the floor used to
   * leave the order "Open" and still asking for the job to be started.
   *
   * `OrdersService.cancel` locks the order and then its jobs; here the job is
   * already locked, so waiting for the order could deadlock. A locked order is
   * skipped, and the job's completion tries again.
   */
  private async markOrderInProduction(
    manager: EntityManager,
    wo: WorkOrder,
  ): Promise<void> {
    if (!wo.salesOrderId) return;
    const orders = manager.getRepository(SalesOrder);
    const order = await orders
      .createQueryBuilder('o')
      .setLock('pessimistic_write')
      .setOnLocked('skip_locked')
      .where('o.id = :id', { id: wo.salesOrderId })
      .andWhere('o.tenantId = :tenantId', { tenantId: wo.tenantId })
      .getOne();
    if (order?.status !== 'OPEN') return;
    await orders.update(
      { id: order.id, tenantId: wo.tenantId },
      { status: 'IN_PRODUCTION' },
    );
    await this.shopEvents?.emit(
      'sales_order.in_production',
      wo.tenantId,
      order.id,
      { manager },
    );
  }

  private assertTransition(wo: WorkOrder, to: WorkOrder['status']): void {
    if (!canTransitionWorkOrder(wo.status, to)) {
      throw new ConflictException(
        `${wo.woNumber} is ${wo.status.toLowerCase().replace('_', ' ')} and cannot be ${
          {
            RELEASED: 'released',
            COMPLETE: 'completed',
            CANCELLED: 'cancelled',
            IN_PROGRESS: 'started',
            PLANNED: 'planned',
          }[to]
        }`,
      );
    }
  }

  private async post(
    manager: EntityManager,
    tenantId: string,
    p: {
      entryNumber: string;
      workOrderId: string;
      amount: number;
      lines: JournalLineInput[];
    },
  ): Promise<void> {
    const repo = manager.getRepository(JournalEntry);
    await repo.save(
      repo.create({
        tenantId,
        entryNumber: p.entryNumber,
        referenceType: 'WORK_ORDER',
        referenceId: p.workOrderId,
        entryDate: new Date(),
        totalAmount: p.amount,
        lines: await this.ledger.resolveLines(tenantId, p.lines, manager),
      }),
    );
  }

  private async toDtos(
    tenantId: string,
    rows: WorkOrder[],
    canSeeCost: boolean,
  ): Promise<WorkOrderDto[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const soIds = [
      ...new Set(
        rows.map((r) => r.salesOrderId).filter((v): v is string => Boolean(v)),
      ),
    ];
    const [ops, mats, orders] = await Promise.all([
      this.operations.find({
        where: { workOrderId: In(ids) },
        order: { sequence: 'ASC' },
      }),
      this.materials.find({
        where: { workOrderId: In(ids) },
        order: { materialName: 'ASC' },
      }),
      soIds.length
        ? this.salesOrders.find({ where: { id: In(soIds), tenantId } })
        : Promise.resolve([] as SalesOrder[]),
    ]);

    const assigneeIds = [
      ...new Set([...rows, ...ops].map((r) => r.assigneeId).filter(Boolean)),
    ];
    const people: WorkOrderAssigneeDto[] = assigneeIds.length
      ? await this.workOrders.query(
          `SELECT "id", trim("firstName" || ' ' || "lastName") AS "name" FROM "users"
            WHERE "tenant_id" = $1 AND "id" = ANY($2::uuid[])`,
          [tenantId, assigneeIds],
        )
      : [];
    const person = (id: string | null) =>
      people.find((p) => p.id === id) ?? null;

    return rows.map((wo) => {
      const order = orders.find((o) => o.id === wo.salesOrderId);
      return {
        id: wo.id,
        woNumber: wo.woNumber,
        status: wo.status,
        parameters: wo.parameters ?? null,
        salesOrderId: wo.salesOrderId,
        salesOrderNumber: order?.orderNumber ?? null,
        salesOrderLineId: wo.salesOrderLineId,
        customerName: order?.customerName ?? null,
        description: wo.description,
        templateId: wo.templateId,
        templateName: wo.templateName,
        templateVersion: wo.templateVersion,
        qty: wo.qty,
        qtyCompleted: wo.qtyCompleted,
        dueDate: wo.dueDate?.toISOString() ?? null,
        assignee: person(wo.assigneeId),
        releasedAt: wo.releasedAt?.toISOString() ?? null,
        completedAt: wo.completedAt?.toISOString() ?? null,
        quotedUnitCost: canSeeCost ? wo.quotedUnitCost : null,
        estimatedCost: canSeeCost ? wo.estimatedCost : null,
        actualCost: canSeeCost ? wo.actualCost : null,
        labour: null,
        operations: ops
          .filter((op) => op.workOrderId === wo.id)
          .map((op) => ({
            id: op.id,
            sequence: op.sequence,
            label: op.label,
            workCenterId: op.workCenterId,
            workCenterName: op.workCenterName,
            status: op.status,
            estimatedSetupMinutes: op.estimatedSetupMinutes,
            estimatedRunMinutes: op.estimatedRunMinutes,
            estimatedChargedMinutes: op.estimatedChargedMinutes,
            actualMinutes: op.actualMinutes,
            runningSince: op.runningSince?.toISOString() ?? null,
            operatorId: op.operatorId,
            assignee: person(op.assigneeId),
            startedAt: op.startedAt?.toISOString() ?? null,
            completedAt: op.completedAt?.toISOString() ?? null,
          })),
        materials: mats
          .filter((m) => m.workOrderId === wo.id)
          .map((m) => ({
            id: m.id,
            materialId: m.materialId,
            materialName: m.materialName,
            uom: m.uom,
            qtyPlanned: m.qtyPlanned,
            qtyIssued: m.qtyIssued,
            qtyReturned: m.qtyReturned,
            valueIssued: canSeeCost ? m.valueIssued : 0,
            estimatedUnitCost: canSeeCost ? m.estimatedUnitCost : 0,
          })),
        shortIssue: wo.shortIssue ?? null,
        createdAt: wo.createdAt
          ? wo.createdAt instanceof Date
            ? wo.createdAt.toISOString()
            : String(wo.createdAt)
          : new Date().toISOString(),
      };
    });
  }
}
