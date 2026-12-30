import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { z } from 'zod';
import { In, Repository } from 'typeorm';
import {
  calculateQuoteTotals,
  convertLineCost,
  convertQuoteLine,
  calculatePriceBreaks,
  costQuickLine,
  hasQuickCostInputs,
  isTradedCosting,
  isTradingTemplate,
  isWholeUnit,
  stockUnitFor,
  tradedGoodsOf,
  priceForMargin,
  QuickCostError,
  quickCostSnapshot,
  quickCostInputSchema,
  type QuickCostBreakdown,
  type QuickCostInput,
  type QuickCostOptionsDto,
  type QuickCostPreviewDto,
  type QuickCostPreviewPayload,
  costTemplate,
  describeTemplateLine,
  CostingError,
  DEFAULT_COSTING_POLICY,
  dielineForQuickCost,
  dielineMaterialSwap,
  estimateWorkingDays,
  evaluateGuardrails,
  ExpressionError,
  missingDielineSwap,
  resolveParameters,
  type CostBreakdown,
  type CostingCatalog,
  type ExprValue,
  type Material as MaterialSpec,
  type MaterialSwap,
  type MaterialUom,
  type PriceBreak,
  type PriceBreaksPayload,
  type ProductTemplate as TemplateSpec,
  type QuoteLineItem,
  type QuoteTotals,
  type CostingPolicy as CostingPolicySpec,
  type OverheadRateBasis,
  type UpdateCostingPolicyPayload,
  type GuardrailViolation,
  hasLineOperations,
  lineOperationsSchema,
  type LineOperations,
  type ResolveLineInput,
  type ResolveLinesPayload,
  type Tooling as ToolingSpec,
  type WorkCenter as WorkCenterSpec,
  costMoved,
  missingPriceMessage,
  ceilToStep,
  UNIT_PRICE_STEP,
} from '@saas/shared';
import { fxRateFor } from '../finance/fx';
import { Dieline } from '../dielines/entities/dieline.entity';
import { CatalogItem } from './entities/catalog-item.entity';
import { CostingPolicy } from './entities/costing-policy.entity';
import { Material } from './entities/material.entity';
import { ProductTemplate } from './entities/product-template.entity';
import { Tooling } from './entities/tooling.entity';
import { WorkCenter } from './entities/work-center.entity';
import { stockItemsForLines } from './traded-goods';

/** Raw stock a quote will consume, ready to become purchase order lines. */
export interface MaterialDemand {
  /** Null for a product nobody keeps in stock yet: it can be listed, not received. */
  materialId: string | null;
  materialName: string;
  uom: MaterialUom;
  /** Whole purchase units, as the engine computed them. */
  purchaseUnits: number;
  /** The engine's standing cost, shown only when no supplier price exists. */
  estimatedUnitCost: number;
  /** The supplier the goods were quoted from, before anybody's preferred one. */
  supplierId?: string | null;
}

export interface ResolvedLines {
  lines: QuoteLineItem[];
  totals: QuoteTotals;
  warnings: string[];
  /** Longest lead time across the resolved lines, in working days. */
  leadTimeDays: number;
  /** Policy breaches, so the editor can warn before the user hits save. */
  violations: GuardrailViolation[];
}

/** Lines re-priced from the catalog, with whatever the client claimed discarded. */
export interface RecostedLines {
  items: QuoteLineItem[];
  totals: QuoteTotals;
  violations: GuardrailViolation[];
  /** Lines whose template or catalog item has since been changed or removed. */
  staleLineIds: string[];
  /**
   * Lines that still cost, but whose cost today differs from the one they
   * were saved with: a material or rate in the catalog has moved since.
   */
  movedLineIds: string[];
  /** For template lines: the unit price the template gives at today's costs. */
  templatePrices: Record<string, number>;
}

export interface TemplatePriceBreaks {
  templateId: string;
  templateVersion: number;
  breaks: PriceBreak[];
  warnings: string[];
  leadTimeDays: number;
  missingPrices?: string[];
}

/**
 * Turns catalog references into fully-priced quote lines.
 *
 * This runs on the server and never trusts a client-supplied price or cost.
 * The browser sends `{ catalogItemId | templateId, quantity, parameters }` and
 * gets back finished lines: pricing policy and the cost base are decided here,
 * because a rep who could post their own `unitCost` could clear any margin
 * floor we add in Phase 2.
 */
@Injectable()
export class CostingService {
  constructor(
    @InjectRepository(Material)
    private readonly materials: Repository<Material>,
    @InjectRepository(WorkCenter)
    private readonly workCenters: Repository<WorkCenter>,
    @InjectRepository(Tooling)
    private readonly tooling: Repository<Tooling>,
    @InjectRepository(CatalogItem)
    private readonly items: Repository<CatalogItem>,
    @InjectRepository(ProductTemplate)
    private readonly templates: Repository<ProductTemplate>,
    @InjectRepository(CostingPolicy)
    private readonly policies: Repository<CostingPolicy>,
    @InjectRepository(Dieline)
    private readonly dielines: Repository<Dieline>,
  ) {}

  /** The tenant's floors and shop rate, falling back to the shared defaults before setup. */
  async getPolicy(tenantId: string): Promise<CostingPolicySpec> {
    const row = await this.policies.findOne({ where: { tenantId } });
    return toPolicySpec(row);
  }

  async updatePolicy(
    tenantId: string,
    patch: UpdateCostingPolicyPayload,
  ): Promise<CostingPolicySpec> {
    const row = await this.policyRow(tenantId);
    const { defaultOverheadPct, overheadSuggestionHidden, ...floors } = patch;
    Object.assign(row, floors);
    if (overheadSuggestionHidden !== undefined) {
      row.overheadSuggestionHidden = overheadSuggestionHidden;
    }
    if (
      defaultOverheadPct !== undefined &&
      defaultOverheadPct !== row.defaultOverheadPct
    ) {
      row.defaultOverheadPct = defaultOverheadPct;
      row.defaultOverheadSource = 'TYPED';
      row.defaultOverheadSetAt = new Date();
      row.defaultOverheadBasis = null;
    }
    return toPolicySpec(await this.policies.save(row));
  }

  /** Sets the shop rate from figures the server worked out from the books. */
  async setOverheadFromBooks(
    tenantId: string,
    pct: number,
    basis: OverheadRateBasis,
  ): Promise<CostingPolicySpec> {
    const row = await this.policyRow(tenantId);
    row.defaultOverheadPct = pct;
    row.defaultOverheadSource = 'BOOKS';
    row.defaultOverheadSetAt = new Date();
    row.defaultOverheadBasis = basis;
    row.overheadSuggestionHidden = false;
    return toPolicySpec(await this.policies.save(row));
  }

  private async policyRow(tenantId: string): Promise<CostingPolicy> {
    return (
      (await this.policies.findOne({ where: { tenantId } })) ??
      this.policies.create({ tenantId, ...DEFAULT_COSTING_POLICY })
    );
  }

  async resolveLines(
    tenantId: string,
    payload: ResolveLinesPayload,
  ): Promise<ResolvedLines> {
    const catalog = await this.loadCostingCatalog(tenantId);
    const factor = await this.quoteFactor(tenantId, payload.currency);
    const drawn = await this.dielinesById(
      tenantId,
      payload.lines.map((l) => (l.kind === 'TEMPLATE' ? l.dielineId : null)),
    );
    const lines: QuoteLineItem[] = [];
    const warnings: string[] = [];
    let leadTimeDays = 0;

    for (const [index, input] of payload.lines.entries()) {
      if (input.kind === 'CATALOG_ITEM') {
        const item = await this.items.findOne({
          where: { id: input.catalogItemId, tenantId },
        });
        if (!item) {
          throw new NotFoundException(
            `Catalog item ${input.catalogItemId} not found`,
          );
        }
        lines.push(
          convertQuoteLine(
            this.lineFromCatalogItem(item, input, index),
            factor,
          ),
        );
        leadTimeDays = Math.max(leadTimeDays, item.leadTimeDays);
        continue;
      }

      const entity = await this.templates.findOne({
        where: { id: input.templateId, tenantId },
      });
      if (!entity) {
        throw new NotFoundException(
          `Product template ${input.templateId} not found`,
        );
      }

      const breakdown = this.runCosting(
        entity,
        catalog,
        input.parameters,
        input.quantity,
        {
          toolingAlreadyOwned: input.toolingAlreadyOwned,
          dielineId: input.dielineId,
          operations: input.operations,
        },
        drawn,
      );

      // A price worked out without the supplier's is a loss waiting to be
      // sent: 500 jars came out at 0.40 each and a 96% margin.
      if (breakdown.missingPrices?.length) {
        throw new BadRequestException(
          `${entity.name}: ${missingPriceMessage(breakdown.missingPrices)}`,
        );
      }

      warnings.push(
        ...breakdown.warnings.map((warning) => `${entity.name}: ${warning}`),
      );
      leadTimeDays = Math.max(
        leadTimeDays,
        estimateWorkingDays(breakdown, catalog),
      );
      lines.push(
        ...this.linesFromBreakdown(entity, breakdown, input, index).map(
          (line) => convertQuoteLine(line, factor),
        ),
      );
    }

    const totals = calculateQuoteTotals(lines);

    return {
      lines,
      totals,
      warnings,
      leadTimeDays,
      violations: evaluateGuardrails(
        lines,
        totals,
        await this.getPolicy(tenantId),
      ),
    };
  }

  /**
   * How much raw stock a set of quote lines actually consumes.
   *
   * The costing engine already works this out — `MaterialCostLine.purchaseUnits`
   * is the whole sheets, boxes and kilos that have to be bought, rounded up
   * where a unit is indivisible — but nothing persists it: a quote line stores
   * aggregate cost, not the material breakdown behind it. So the demand is
   * recomputed from the stored `templateId`, `templateVersion` and parameters,
   * which is also what keeps it honest if the catalog has moved on.
   *
   * Quantities are summed per material across every line, because two lines
   * on one quote using the same board should become one order line.
   */
  async materialDemandForItems(
    tenantId: string,
    items: QuoteLineItem[],
  ): Promise<MaterialDemand[]> {
    const catalog = await this.loadCostingCatalog(tenantId);
    const byMaterial = new Map<string, MaterialDemand>();
    const drawn = await this.dielinesById(
      tenantId,
      (items ?? []).map((item) => item.dielineId),
    );

    for (const item of items ?? []) {
      if (item.type !== 'product' || !item.templateId) continue;

      const entity = await this.templates.findOne({
        where: { id: item.templateId, tenantId },
      });
      if (!entity) continue;

      const breakdown = this.runCosting(
        entity,
        catalog,
        item.parameters ?? {},
        item.quantity ?? 1,
        { dielineId: item.dielineId },
        drawn,
      );

      for (const line of breakdown.materials) {
        // What a supplier is paid for finished goods; the goods are listed below.
        if (line.uom === 'AMOUNT') continue;
        const existing = byMaterial.get(line.materialId);
        if (existing) {
          existing.purchaseUnits += line.purchaseUnits;
          existing.estimatedUnitCost = line.unitCost;
        } else {
          byMaterial.set(line.materialId, {
            materialId: line.materialId,
            materialName: line.materialName,
            uom: line.uom,
            purchaseUnits: line.purchaseUnits,
            estimatedUnitCost: line.unitCost,
          });
        }
      }
    }

    for (const goods of await this.tradedDemand(tenantId, items ?? [])) {
      const key = goods.materialId ?? `item:${goods.materialName}`;
      const existing = byMaterial.get(key);
      if (existing) existing.purchaseUnits += goods.purchaseUnits;
      else byMaterial.set(key, goods);
    }

    return [...byMaterial.values()].map((demand) => ({
      ...demand,
      // Re-round after summing: two lines each needing 1.5 sheets need three,
      // not three point zero after a float add.
      purchaseUnits: Math.round(demand.purchaseUnits * 1000) / 1000,
    }));
  }

  /**
   * The finished goods a quote's lines buy and resell: 10,000 jars, 3 rolls of
   * ribbon. Goods quoted for the first time get their stock item here, so the
   * order raised from this can be received into stock.
   */
  private async tradedDemand(
    tenantId: string,
    items: QuoteLineItem[],
  ): Promise<MaterialDemand[]> {
    const lines = items.filter(
      (item) =>
        item.type === 'product' && (item.catalogItemId || tradedGoodsOf(item)),
    );
    if (!lines.length) return [];
    return this.materials.manager.transaction(async (manager) => {
      const stock = await stockItemsForLines(manager, tenantId, lines);
      const rows = await manager.getRepository(Material).find({
        where: { tenantId, id: In([...stock.values()]) },
      });
      return lines.map((item): MaterialDemand => {
        const material = rows.find((row) => row.id === stock.get(item.id));
        const quantity = Number(item.quantity) || 0;
        const uom = material?.uom ?? stockUnitFor(item.uom);
        return {
          materialId: material?.id ?? null,
          materialName: material?.name ?? item.description,
          uom,
          purchaseUnits: isWholeUnit(uom) ? Math.ceil(quantity) : quantity,
          estimatedUnitCost: material?.costPerUom ?? 0,
          supplierId: tradedGoodsOf(item)?.supplierId ?? null,
        };
      });
    });
  }

  /**
   * The reusable tooling a quote's template lines charge the customer for:
   * each tool that is costed in (not one they already own, not one whose
   * condition left it out) and that the catalog marks reusable. Once the
   * quote is accepted these are the customer's, and a repeat order is
   * costed without them.
   *
   * A line that no longer costs (template removed, bad parameters) is
   * skipped: it cannot say what it charged, and the register must not guess.
   */
  async reusableToolingCharged(
    tenantId: string,
    items: QuoteLineItem[],
  ): Promise<string[]> {
    const templated = (items ?? []).filter(
      (item) => item.type === 'product' && item.templateId,
    );
    if (!templated.length) return [];
    const catalog = await this.loadCostingCatalog(tenantId);
    const charged = new Set<string>();
    for (const item of templated) {
      const entity = await this.templates.findOne({
        where: { id: item.templateId!, tenantId },
      });
      if (!entity) continue;
      try {
        const breakdown = this.runCosting(
          entity,
          catalog,
          item.parameters ?? {},
          Math.max(1, Math.round(Number(item.quantity) || 1)),
          { toolingAlreadyOwned: ownedTooling(item.toolingAlreadyOwned) },
          new Map(),
        );
        for (const line of breakdown.tooling) {
          if (!line.reused && catalog.tooling[line.toolingId]?.reusable) {
            charged.add(line.toolingId);
          }
        }
      } catch {
        continue;
      }
    }
    return [...charged];
  }

  /**
   * The full breakdown for one template version at one quantity: routing,
   * bill of materials and cost, plus the template row it came from.
   *
   * What a work order is planned from. It runs against the version the quote
   * line points at — immutable, so the routing is the one the customer was
   * priced on — and against today's catalog rates, which are the rates the
   * shop will actually be paying while the job runs.
   */
  async breakdownForTemplate(
    tenantId: string,
    templateId: string,
    parameters: Record<string, unknown>,
    quantity: number,
    dielineId?: string | null,
    operations?: LineOperations | null,
  ): Promise<{
    template: ProductTemplate;
    breakdown: CostBreakdown;
    catalog: CostingCatalog;
  }> {
    const template = await this.templates.findOne({
      where: { id: templateId, tenantId },
    });
    if (!template) {
      throw new NotFoundException(`Product template ${templateId} not found`);
    }
    const catalog = await this.loadCostingCatalog(tenantId);
    const breakdown = this.runCosting(
      template,
      catalog,
      parameters,
      quantity,
      { dielineId, operations: this.lineOperations(operations) },
      await this.dielinesById(tenantId, [dielineId]),
    );
    return { template, breakdown, catalog };
  }

  /**
   * Recomputes every line's cost from the catalog, ignoring whatever the
   * client sent.
   *
   * This is the load-bearing half of the margin guardrail. Without it a rep
   * could post an inflated `cost.unitCost`, making a thin quote look healthy
   * and clearing the floor on the way through. Nothing the browser says about
   * cost survives this method.
   */
  async recostLines(
    tenantId: string,
    items: QuoteLineItem[],
    currency?: string | null,
  ): Promise<RecostedLines> {
    const catalog = await this.loadCostingCatalog(tenantId);
    // Null when the quote's currency has no rate: its costs are then unknown.
    // Not refused, so a quote can still be saved while the rate is found.
    const factor = await this.quoteFactor(tenantId, currency).catch(
      (error: unknown) => {
        if (error instanceof BadRequestException) return null;
        throw error;
      },
    );
    const drawn = await this.dielinesById(
      tenantId,
      (items ?? []).flatMap((item) => [
        item.dielineId,
        item.quickCost?.dielineId,
      ]),
    );
    const staleLineIds: string[] = [];
    const movedLineIds: string[] = [];
    const templatePrices: Record<string, number> = {};
    const recosted: QuoteLineItem[] = [];
    const noteMove = (item: QuoteLineItem, totalCost: number) => {
      const saved = item.cost?.totalCost;
      if (
        saved != null &&
        factor !== null &&
        costMoved(Number(saved), round2(totalCost * factor))
      ) {
        movedLineIds.push(item.id);
      }
    };
    // Each template line's breakdown, for the tooling line that bills it.
    const breakdowns = new Map<string, CostBreakdown>();
    // Tooling lines are costed after the loop, once their template line has
    // been, wherever the two sit on the quote.
    const toolingSlots: number[] = [];

    for (const sent of items ?? []) {
      const item = { ...sent };
      delete item.missingPrices;
      if (item.type !== 'product') {
        recosted.push(item);
        continue;
      }

      if (item.toolingForLineId && !item.templateId) {
        toolingSlots.push(recosted.length);
        recosted.push(item);
        continue;
      }

      if (item.templateId) {
        const entity = await this.templates.findOne({
          where: { id: item.templateId, tenantId },
        });

        // The version a quote points at is immutable, so this only happens if
        // the row was removed outright or belongs to another tenant.
        if (!entity) {
          staleLineIds.push(item.id);
          recosted.push(this.asManualLine(item));
          continue;
        }

        // Outside the try: a malformed amount is a 400, not an uncosted line.
        const operations = this.lineOperations(
          item.operations,
          item.description,
        );

        try {
          const breakdown = this.runCosting(
            entity,
            catalog,
            item.parameters ?? {},
            Math.max(1, Math.round(Number(item.quantity) || 1)),
            // The context the line was priced with: a die the customer
            // already owns stays uncharged on every later save.
            {
              toolingAlreadyOwned: ownedTooling(item.toolingAlreadyOwned),
              dielineId: item.dielineId,
              operations,
            },
            drawn,
          );
          if (breakdown.missingPrices?.length) {
            // Saved before the check existed, or sent straight to the API.
            recosted.push({
              ...this.asManualLine(item),
              missingPrices: breakdown.missingPrices,
            });
            continue;
          }
          breakdowns.set(item.id, breakdown);
          noteMove(item, breakdown.totalCost);
          templatePrices[item.id] = breakdown.price.unitPrice;
          recosted.push({
            ...item,
            cost: {
              unitCost: breakdown.unitCost,
              totalCost: breakdown.totalCost,
              source: 'COMPUTED',
              materialCost: breakdown.materialCost,
              machineCost: breakdown.machineCost,
              laborCost: breakdown.laborCost,
              toolingCost: breakdown.amortizedToolingCost,
              overheadCost: breakdown.overheadCost,
              ...(breakdown.dieline ? { dieline: breakdown.dieline } : {}),
            },
          });
        } catch {
          // A template whose primitives have since changed can stop costing.
          // Flag the line rather than failing the whole save — the guardrail
          // then treats it as unknown cost, which is the honest answer.
          staleLineIds.push(item.id);
          recosted.push(this.asManualLine(item));
        }
        continue;
      }

      if (item.catalogItemId) {
        const catalogItem = await this.items.findOne({
          where: { id: item.catalogItemId, tenantId },
        });
        if (!catalogItem) {
          staleLineIds.push(item.id);
          recosted.push(this.asManualLine(item));
          continue;
        }

        const quantity = Number(item.quantity) || 0;
        noteMove(item, round2(catalogItem.standardCost * quantity));
        recosted.push({
          ...item,
          cost: {
            unitCost: catalogItem.standardCost,
            totalCost: round2(catalogItem.standardCost * quantity),
            source: 'STANDARD',
          },
        });
        continue;
      }

      if (hasQuickCostInputs(item.quickCost)) {
        // The browser sends ids, amounts and hours, never a rate: parse them
        // so a malformed costing is a clear 400, not a NaN cost.
        const parsed = quickCostInputSchema.safeParse(item.quickCost);
        if (!parsed.success) {
          throw new BadRequestException(
            `The costing on "${item.description || 'a typed line'}" is not valid: ${parsed.error.issues[0]?.message ?? 'check the amounts'}`,
          );
        }
        const quickCost = parsed.data;
        try {
          const breakdown = costQuickLine(
            quickCost,
            catalog,
            Number(item.quantity) || 0,
            this.quickDieline(
              quickCost,
              Number(item.quantity) || 1,
              drawn,
              catalog,
            ),
            await this.supplierRate(tenantId, quickCost),
          );
          noteMove(item, breakdown.totalCost);
          recosted.push({
            ...item,
            quickCost,
            cost: quickCostSnapshot(breakdown),
          });
        } catch (error) {
          if (!(error instanceof QuickCostError)) throw error;
          // A material or machine it named has been removed. Keep what the
          // estimator entered so they can fix it, but no longer claim a cost.
          staleLineIds.push(item.id);
          recosted.push(this.asManualLine(item));
        }
        continue;
      }

      recosted.push(this.asManualLine(item));
    }

    for (const slot of toolingSlots) {
      const item = recosted[slot];
      const breakdown = breakdowns.get(item.toolingForLineId!);
      if (!breakdown || !(breakdown.separateToolingCost > 0)) {
        // Its template line was removed, no longer costs or no longer bills
        // tooling separately: keep the price the customer was shown, but no
        // longer claim a cost for it.
        staleLineIds.push(item.id);
        recosted[slot] = this.asManualLine(item);
        continue;
      }
      const quantity = Math.max(1, Number(item.quantity) || 1);
      const cost = toolingCostSnapshot(breakdown.separateToolingCost, quantity);
      noteMove(item, cost.totalCost);
      templatePrices[item.id] = ceilToStep(
        breakdown.price.separateToolingPrice / quantity,
        UNIT_PRICE_STEP,
      );
      recosted[slot] = { ...item, cost };
    }

    // Every cost above came from the catalog, in base currency.
    const inQuoteCurrency = recosted.map((item) => {
      if (!item.cost || factor === 1) return item;
      if (factor !== null) {
        return { ...item, cost: convertLineCost(item.cost, factor) };
      }
      staleLineIds.push(item.id);
      return this.asManualLine(item);
    });
    for (const id of Object.keys(templatePrices)) {
      if (factor === null) delete templatePrices[id];
      else if (factor !== 1) {
        templatePrices[id] = ceilToStep(
          templatePrices[id] * factor,
          UNIT_PRICE_STEP,
        );
      }
    }

    const totals = calculateQuoteTotals(inQuoteCurrency);

    return {
      items: inQuoteCurrency,
      totals,
      violations: evaluateGuardrails(
        inQuoteCurrency,
        totals,
        await this.getPolicy(tenantId),
      ),
      staleLineIds,
      movedLineIds,
      templatePrices,
    };
  }

  /**
   * How much of `to` one unit of `from` is worth today, through the base
   * currency. Refuses, naming where to add it, when a rate is missing.
   */
  async currencyFactor(
    tenantId: string,
    from: string | null | undefined,
    to: string | null | undefined,
  ): Promise<number> {
    const code = (value?: string | null) => (value ?? '').trim().toUpperCase();
    if (code(from) === code(to)) return 1;
    const manager = this.policies.manager;
    const [fromRate, toRate] = await Promise.all([
      fxRateFor(manager, tenantId, from),
      fxRateFor(manager, tenantId, to),
    ]);
    return fromRate / toRate;
  }

  /** What catalog figures, in base currency, are multiplied by on a quote. */
  private quoteFactor(
    tenantId: string,
    currency: string | null | undefined,
  ): Promise<number> {
    // No currency given means the base currency, which `fxRateFor` treats
    // an empty code as.
    return this.currencyFactor(tenantId, null, currency);
  }

  /** Null when the supplier's currency has no rate, which `costQuickLine` says plainly. */
  private supplierRate(
    tenantId: string,
    quickCost: Pick<QuickCostInput, 'trade'>,
  ): Promise<number | null> {
    if (!quickCost.trade?.currency) return Promise.resolve(1);
    return this.currencyFactor(tenantId, quickCost.trade.currency, null).catch(
      (error: unknown) => {
        if (error instanceof BadRequestException) return null;
        throw error;
      },
    );
  }

  /**
   * A hand-typed line with no quick costing. The cost is dropped rather than
   * kept, because an unverifiable number is worse than an admitted gap —
   * `hasCompleteCost` goes false and the margin stops claiming to be fact.
   */
  private asManualLine(item: QuoteLineItem): QuoteLineItem {
    const { cost: _discarded, ...rest } = item;
    return rest;
  }

  async priceBreaks(
    tenantId: string,
    templateId: string,
    payload: PriceBreaksPayload,
  ): Promise<TemplatePriceBreaks> {
    const entity = await this.templates.findOne({
      where: { id: templateId, tenantId },
    });
    if (!entity)
      throw new NotFoundException(`Product template ${templateId} not found`);

    const catalog = await this.loadCostingCatalog(tenantId);
    const spec = this.costedSpec(entity, catalog);
    const parameters = payload.parameters as Record<string, ExprValue>;

    const drawn = await this.dielinesById(tenantId, [payload.dielineId]);

    const breaks = this.guard(() =>
      calculatePriceBreaks(spec, catalog, parameters, payload.quantities, {
        toolingAlreadyOwned: payload.toolingAlreadyOwned,
        shopOverheadPct: catalog.shopOverheadPct,
        operations: payload.operations,
        swapMaterials: this.swapFor(
          entity,
          catalog,
          payload.parameters,
          payload.dielineId,
          drawn,
        ),
      }),
    );

    // Re-cost the largest run for the warnings and the lead time, since those
    // are the ones a customer actually waits on.
    const largest = Math.max(...payload.quantities);
    const breakdown = this.runCosting(
      entity,
      catalog,
      payload.parameters,
      largest,
      {
        toolingAlreadyOwned: payload.toolingAlreadyOwned,
        dielineId: payload.dielineId,
        operations: payload.operations,
      },
      drawn,
    );

    if (breakdown.missingPrices?.length) {
      return {
        templateId: entity.id,
        templateVersion: entity.version,
        breaks: [],
        warnings: [],
        leadTimeDays: 0,
        missingPrices: breakdown.missingPrices,
      };
    }

    const factor = await this.quoteFactor(tenantId, payload.currency);
    return {
      templateId: entity.id,
      templateVersion: entity.version,
      breaks:
        factor === 1
          ? breaks
          : breaks.map((row) => {
              const unitPrice = ceilToStep(
                row.unitPrice * factor,
                UNIT_PRICE_STEP,
              );
              return {
                ...row,
                unitPrice,
                totalPrice: round2(unitPrice * row.quantity),
                unitCost: row.unitCost * factor,
              };
            }),
      warnings: breakdown.warnings,
      leadTimeDays: estimateWorkingDays(breakdown, catalog),
    };
  }

  /* ---------------- internals ---------------- */

  private runCosting(
    entity: ProductTemplate,
    catalog: TenantCostingCatalog,
    parameters: Record<string, unknown>,
    quantity: number,
    context: {
      toolingAlreadyOwned?: string[];
      dielineId?: string | null;
      operations?: LineOperations | null;
    },
    drawn: Map<string, Dieline>,
  ): CostBreakdown {
    return this.guard(() =>
      costTemplate(
        this.costedSpec(entity, catalog),
        catalog,
        parameters as Record<string, ExprValue>,
        quantity,
        {
          toolingAlreadyOwned: context.toolingAlreadyOwned,
          shopOverheadPct: catalog.shopOverheadPct,
          operations: context.operations,
          swapMaterials: this.swapFor(
            entity,
            catalog,
            parameters,
            context.dielineId,
            drawn,
          ),
        },
      ),
    );
  }

  /**
   * A line's typed operations. Line items are JSON, so they are read as
   * strictly as the resolver reads them: a budget of "free" is a clear 400.
   */
  private lineOperations(
    typed: unknown,
    description?: string,
  ): LineOperations | null {
    if (typed == null) return null;
    const parsed = lineOperationsSchema.safeParse(typed);
    if (!parsed.success) {
      throw new BadRequestException(
        `The operations on "${description || 'a line'}" are not valid: ${parsed.error.issues[0]?.message ?? 'check the amounts'}`,
      );
    }
    return parsed.data;
  }

  /** The die lines a set of lines names, that this tenant still has. */
  private async dielinesById(
    tenantId: string,
    ids: (string | null | undefined)[],
  ): Promise<Map<string, Dieline>> {
    // Line items are JSON, so an id is only as good as whoever wrote it.
    const wanted = [...new Set(ids)].filter(
      (id): id is string => z.guid().safeParse(id).success,
    );
    if (!wanted.length) return new Map();
    const rows = await this.dielines.find({
      where: { tenantId, id: In(wanted) },
    });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** Puts a die line's measured material in place of the template's estimate. */
  private swapFor(
    entity: ProductTemplate,
    catalog: TenantCostingCatalog,
    parameters: Record<string, unknown>,
    dielineId: string | null | undefined,
    drawn: Map<string, Dieline>,
  ): MaterialSwap | undefined {
    if (!dielineId) return undefined;
    const dieline = drawn.get(dielineId);
    if (!dieline) return missingDielineSwap(dielineId, catalog.materials);
    return this.guard(() =>
      dielineMaterialSwap(
        dieline,
        entity.templateKey,
        // With the defaults filled in, as the template itself is costed.
        resolveParameters(
          this.toSpec(entity),
          parameters as Record<string, ExprValue>,
        ),
        catalog.materials,
      ),
    );
  }

  private quickDieline(
    quickCost: { dielineId?: string | null },
    quantity: number,
    drawn: Map<string, Dieline>,
    catalog: TenantCostingCatalog,
  ) {
    const dieline = quickCost.dielineId
      ? drawn.get(quickCost.dielineId)
      : undefined;
    return dieline
      ? dielineForQuickCost(dieline, quantity, catalog.materials)
      : undefined;
  }

  /** The overhead a new quick costing starts with: the shop-wide rate. */
  async quickCostDefaultOverheadPct(tenantId: string): Promise<number> {
    return (await this.getPolicy(tenantId)).defaultOverheadPct ?? 0;
  }

  /** The materials and machines a quick costing can name, at their rates. */
  async quickCostOptions(tenantId: string): Promise<QuickCostOptionsDto> {
    const [materials, workCenters, policy, defaultOverheadPct] =
      await Promise.all([
        this.materials.find({
          where: { tenantId, isActive: true },
          order: { name: 'ASC' },
        }),
        this.workCenters.find({
          where: { tenantId, isActive: true },
          order: { name: 'ASC' },
        }),
        this.getPolicy(tenantId),
        this.quickCostDefaultOverheadPct(tenantId),
      ]);
    return {
      materials: materials.map((row) => ({
        id: row.id,
        sku: row.sku,
        name: row.name,
        uom: row.uom,
        costPerUom: row.costPerUom,
        wastePct: row.wastePct,
      })),
      workCenters: workCenters.map((row) => ({
        id: row.id,
        name: row.name,
        ratePerHour: round2(row.machineCostPerHour + row.laborCostPerHour),
        minChargeMinutes: row.minChargeMinutes,
        usualCost: row.usualCost ?? null,
        usualCostPer: row.usualCostPer ?? null,
      })),
      defaultOverheadPct,
      tradeOverheadPct: policy.tradeOverheadPct ?? defaultOverheadPct,
      tradeMarginPct: policy.tradeMarginPct ?? null,
      targetMarginPct: policy.minMarginPct,
      floorEnforced: policy.enforce,
    };
  }

  /**
   * Costs a quick costing without saving it, for the editor to show the cost,
   * the margin at the line's price and the price that keeps the shop's margin
   * floor. The same figures are recomputed from scratch when the quote saves.
   */
  async previewQuickCost(
    tenantId: string,
    dto: QuickCostPreviewPayload,
  ): Promise<QuickCostPreviewDto> {
    const [catalog, policy, factor] = await Promise.all([
      this.loadCostingCatalog(tenantId),
      this.getPolicy(tenantId),
      this.quoteFactor(tenantId, dto.currency),
    ]);
    const drawn = await this.dielinesById(tenantId, [dto.quickCost.dielineId]);
    const targetMarginPct = isTradedCosting(dto.quickCost)
      ? (policy.tradeMarginPct ?? policy.minMarginPct)
      : policy.minMarginPct;
    let breakdown: QuickCostBreakdown;
    try {
      breakdown = costQuickLine(
        dto.quickCost,
        catalog,
        dto.quantity,
        this.quickDieline(dto.quickCost, dto.quantity, drawn, catalog),
        await this.supplierRate(tenantId, dto.quickCost),
      );
    } catch (error) {
      if (error instanceof QuickCostError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const subtotal = round2(
      dto.unitPrice * dto.quantity * (1 - dto.discount / 100),
    );
    const marginAmount =
      subtotal > 0 ? round2(subtotal - breakdown.totalCost * factor) : null;
    return {
      breakdown,
      currencyFactor: factor,
      subtotal,
      marginAmount,
      marginPct:
        marginAmount === null
          ? null
          : Math.round((marginAmount / subtotal) * 10000) / 10000,
      targetMarginPct,
      suggestedUnitPrice: priceForMargin(
        breakdown.unitCost * factor,
        targetMarginPct,
        dto.discount,
      ),
    };
  }

  /**
   * A bad dimension or a formula typo is the caller's problem, not a 500.
   * `CostingError` already carries a message written for a human ("Blank for
   * Greyboard — base (1408×1408mm) does not fit on…"), so pass it through.
   */
  private guard<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (error instanceof CostingError || error instanceof ExpressionError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private lineFromCatalogItem(
    item: CatalogItem,
    input: Extract<ResolveLineInput, { kind: 'CATALOG_ITEM' }>,
    index: number,
  ): QuoteLineItem {
    const gross = item.listPrice * input.quantity;
    const subtotal = gross - gross * (input.discount / 100);
    const totalCost = item.standardCost * input.quantity;

    return {
      id: `line_${Date.now()}_${index}`,
      type: 'product',
      description: item.name,
      descriptionAr: item.descriptionAr || undefined,
      quantity: input.quantity,
      uom: item.uom,
      unitPrice: item.listPrice,
      discount: input.discount,
      taxRate: item.taxRate,
      subtotal: round2(subtotal),
      catalogItemId: item.id,
      sku: item.sku,
      leadTimeDays: item.leadTimeDays,
      cost: {
        unitCost: item.standardCost,
        totalCost: round2(totalCost),
        source: 'STANDARD',
      },
    };
  }

  /**
   * The template line, and after it a line for any tooling billed in full
   * rather than spread over the run: without it a die marked "whole cost on
   * first order" was priced out of the unit price and then never charged.
   */
  private linesFromBreakdown(
    entity: ProductTemplate,
    breakdown: CostBreakdown,
    input: Extract<ResolveLineInput, { kind: 'TEMPLATE' }>,
    index: number,
  ): QuoteLineItem[] {
    const line = this.lineFromBreakdown(entity, breakdown, input, index);
    const tooling = this.toolingLine(entity, breakdown, line);
    return tooling ? [line, tooling] : [line];
  }

  /**
   * The line that bills a template line's separately-charged tooling, at
   * cost, or null when there is none. Linked to its template line by
   * `toolingForLineId`, which is how a re-cost finds and updates it.
   */
  private toolingLine(
    entity: ProductTemplate,
    breakdown: CostBreakdown,
    parent: QuoteLineItem,
  ): QuoteLineItem | null {
    const price = breakdown.price.separateToolingPrice;
    if (!(price > 0)) return null;
    const labels = breakdown.tooling
      .filter((tool) => !tool.amortized && tool.cost > 0)
      .map((tool) => tool.label);
    return {
      id: `${parent.id}_tooling`,
      type: 'product',
      description: `Tooling for ${entity.name}${labels.length ? ` (${labels.join(', ')})` : ''}`,
      quantity: 1,
      uom: 'Lot',
      unitPrice: price,
      discount: 0,
      taxRate: 0,
      subtotal: round2(price),
      toolingForLineId: parent.id,
      cost: toolingCostSnapshot(breakdown.separateToolingCost, 1),
    };
  }

  private lineFromBreakdown(
    entity: ProductTemplate,
    breakdown: CostBreakdown,
    input: Extract<ResolveLineInput, { kind: 'TEMPLATE' }>,
    index: number,
  ): QuoteLineItem {
    const gross = breakdown.price.unitPrice * input.quantity;
    const subtotal = gross - gross * (input.discount / 100);

    return {
      id: `line_${Date.now()}_${index}`,
      type: 'product',
      description:
        (isTradingTemplate(entity.templateKey) && input.name) ||
        this.describe(entity, breakdown),
      quantity: input.quantity,
      uom: 'Units',
      unitPrice: breakdown.price.unitPrice,
      discount: input.discount,
      taxRate: 0,
      subtotal: round2(subtotal),
      templateId: entity.id,
      templateVersion: entity.version,
      sku: entity.templateKey,
      // Retained so the line can be reopened, re-costed and explained later.
      parameters: breakdown.parameters,
      toolingAlreadyOwned: input.toolingAlreadyOwned?.length
        ? [...input.toolingAlreadyOwned]
        : null,
      ...(input.dielineId ? { dielineId: input.dielineId } : {}),
      ...(hasLineOperations(input.operations)
        ? { operations: input.operations }
        : {}),
      effortMinutes: breakdown.totalMinutes,
      cost: {
        unitCost: breakdown.unitCost,
        totalCost: breakdown.totalCost,
        source: 'COMPUTED',
        materialCost: breakdown.materialCost,
        machineCost: breakdown.machineCost,
        laborCost: breakdown.laborCost,
        toolingCost: breakdown.amortizedToolingCost,
        overheadCost: breakdown.overheadCost,
        ...(breakdown.dieline ? { dieline: breakdown.dieline } : {}),
      },
    };
  }

  /** "Rigid gift box — base and lid (200 × 150 × 80mm, matt)". */
  private describe(entity: ProductTemplate, breakdown: CostBreakdown): string {
    return describeTemplateLine(entity, breakdown.parameters);
  }

  /** The template as it is costed: goods resold as bought take the shop's rates for those. */
  private costedSpec(
    entity: ProductTemplate,
    rates: Pick<TenantCostingCatalog, 'tradeMarginPct' | 'tradeOverheadPct'>,
  ): TemplateSpec {
    const spec = this.toSpec(entity);
    if (!isTradingTemplate(entity.templateKey)) return spec;
    return {
      ...spec,
      pricing: {
        ...spec.pricing,
        ...(rates.tradeMarginPct != null
          ? { method: 'MARGIN', rate: rates.tradeMarginPct }
          : {}),
        overheadPct: spec.pricing.overheadPct ?? rates.tradeOverheadPct,
      },
    };
  }

  private toSpec(entity: ProductTemplate): TemplateSpec {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      version: entity.version,
      name: entity.name,
      description: entity.description ?? undefined,
      currency: entity.currency,
      blankPreview: entity.blankPreview,
      parameters: entity.parameters,
      derived: entity.derived,
      materials: entity.materials,
      operations: entity.operations,
      tooling: entity.tooling,
      pricing: entity.pricing,
    };
  }

  /**
   * Loads the whole tenant cost base into the shape the engine wants.
   *
   * Deliberately loads everything rather than only the ids a template names:
   * a template is a handful of rows, a shop's catalog is hundreds at most, and
   * one query beats N round trips inside a costing loop that also runs for
   * every quantity in a price break table.
   */
  async loadCostingCatalog(tenantId: string): Promise<TenantCostingCatalog> {
    const [materials, workCenters, tools, policy] = await Promise.all([
      this.materials.find({ where: { tenantId } }),
      this.workCenters.find({ where: { tenantId } }),
      this.tooling.find({ where: { tenantId } }),
      this.policies.findOne({ where: { tenantId } }),
    ]);

    return {
      shopOverheadPct: policy?.defaultOverheadPct ?? 0,
      tradeMarginPct: policy?.tradeMarginPct ?? null,
      tradeOverheadPct: policy?.tradeOverheadPct ?? null,
      materials: Object.fromEntries(
        materials.map((row): [string, MaterialSpec] => [
          row.id,
          {
            id: row.id,
            sku: row.sku ?? undefined,
            name: row.name,
            uom: row.uom,
            costPerUom: row.costPerUom,
            sheetWidthMm: row.sheetWidthMm ?? undefined,
            sheetHeightMm: row.sheetHeightMm ?? undefined,
            grain: row.grain,
            wastePct: row.wastePct,
            costConfirmedAt: row.costConfirmedAt?.toISOString() ?? null,
          },
        ]),
      ),
      workCenters: Object.fromEntries(
        workCenters.map((row): [string, WorkCenterSpec] => [
          row.id,
          {
            id: row.id,
            name: row.name,
            setupMinutes: row.setupMinutes,
            machineCostPerHour: row.machineCostPerHour,
            laborCostPerHour: row.laborCostPerHour,
            scrapPct: row.scrapPct,
            minChargeMinutes: row.minChargeMinutes,
            dailyCapacityMinutes: row.dailyCapacityMinutes,
          },
        ]),
      ),
      tooling: Object.fromEntries(
        tools.map((row): [string, ToolingSpec] => [
          row.id,
          {
            id: row.id,
            name: row.name,
            cost: row.cost,
            amortize: row.amortize,
            reusable: row.reusable,
          },
        ]),
      ),
    };
  }

  /** Bulk lookup used when re-costing the lines already on a quote. */
  async findTemplatesByIds(
    tenantId: string,
    ids: string[],
  ): Promise<ProductTemplate[]> {
    if (!ids.length) return [];
    return this.templates.find({ where: { tenantId, id: In(ids) } });
  }
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** A tooling line's cost: the tooling billed in full, at cost. */
function toolingCostSnapshot(
  totalCost: number,
  quantity: number,
): NonNullable<QuoteLineItem['cost']> {
  return {
    unitCost: Math.round((totalCost / quantity) * 10_000) / 10_000,
    totalCost: round2(totalCost),
    source: 'COMPUTED',
    toolingCost: round2(totalCost),
  };
}

/** The owned-tooling ids stored on a line, read defensively: it is JSON. */
function ownedTooling(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string').slice(0, 50)
    : [];
}

/** The catalog plus the shop-wide rates templates fall back to. */
export type TenantCostingCatalog = CostingCatalog & {
  shopOverheadPct: number;
  tradeMarginPct: number | null;
  tradeOverheadPct: number | null;
};

function toPolicySpec(row: CostingPolicy | null): CostingPolicySpec {
  if (!row) {
    return {
      ...DEFAULT_COSTING_POLICY,
      defaultOverhead: {
        source: null,
        setAt: null,
        basis: null,
        suggestionHidden: false,
      },
    };
  }
  return {
    minMarginPct: row.minMarginPct,
    maxDiscountPct: row.maxDiscountPct,
    requireKnownCost: row.requireKnownCost,
    enforce: row.enforce,
    overBudgetAlertPct: row.overBudgetAlertPct,
    defaultOverheadPct: row.defaultOverheadPct,
    tradeMarginPct: row.tradeMarginPct ?? null,
    tradeOverheadPct: row.tradeOverheadPct ?? null,
    defaultBillingPreset: row.defaultBillingPreset ?? 'full',
    defaultOverhead: {
      source: row.defaultOverheadSource,
      setAt: row.defaultOverheadSetAt?.toISOString() ?? null,
      basis: row.defaultOverheadBasis,
      suggestionHidden: row.overheadSuggestionHidden,
    },
  };
}
