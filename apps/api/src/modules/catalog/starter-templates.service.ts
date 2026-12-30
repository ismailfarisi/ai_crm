import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, DeepPartial, EntityManager } from 'typeorm';
import {
  createProductTemplateSchema,
  DEFAULT_COSTING_POLICY,
  findStarterTemplate,
  isTradingTemplate,
  previewStarterTemplate,
  STARTER_TEMPLATES,
  type StarterInstallResultDto,
  type StarterTemplatePreviewDto,
} from '@saas/shared';
import { baseCurrencyFor, fxRateFor } from '../finance/fx';
import { CostingPolicy } from './entities/costing-policy.entity';
import { Material } from './entities/material.entity';
import { ProductTemplate } from './entities/product-template.entity';
import { Tooling } from './entities/tooling.entity';
import { WorkCenter } from './entities/work-center.entity';

const normalise = (value: string | null | undefined): string =>
  (value ?? '').trim().toLowerCase();

/** Dirhams to one US dollar: a fixed peg, so it needs no rate typed in. */
const AED_PER_USD = 3.6725;

const round = (value: number, places: number): number =>
  Number(value.toFixed(places));

/**
 * A converted price step, as the nearest 1, 2 or 5 of its size so it stays one
 * people use. Never a fraction of a cent unless the sample's own step is one.
 */
const priceStep = (sample: number, rate: number): number => {
  const value = sample * rate;
  const size = 10 ** Math.floor(Math.log10(value));
  const lead = value / size;
  const step = size * (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10);
  return round(Math.max(step, Math.min(sample, 0.01)), 4);
};

/** An archived row is reused only when no active one matches. */
const preferActive = <T extends { isActive?: boolean }>(
  rows: T[],
): T | undefined => rows.find((row) => row.isActive !== false) ?? rows[0];

/**
 * Installs a starter from the shared library into a tenant's catalog.
 *
 * Materials are matched by SKU, then by name and unit; work centres and tooling have
 * no SKU, so by name. Anything matched is reused untouched (the shop's own
 * rates win over the placeholders), anything missing is created. All of it,
 * and the template, in one transaction: a half-installed starter would leave
 * primitives behind with no template naming them.
 *
 * The library's rates are in AED and a catalog is in the shop's base currency,
 * so every amount is converted on the way in.
 */
@Injectable()
export class StarterTemplatesService {
  constructor(private readonly dataSource: DataSource) {}

  list(): StarterTemplatePreviewDto[] {
    return STARTER_TEMPLATES.map(previewStarterTemplate);
  }

  async install(
    tenantId: string,
    key: string,
    createdById: string | null,
  ): Promise<StarterInstallResultDto> {
    const starter = findStarterTemplate(key);
    if (!starter) throw new NotFoundException(`No starter template "${key}"`);

    return this.dataSource.transaction(async (manager) => {
      const created = { materials: 0, workCenters: 0, tooling: 0 };
      const reused = { materials: 0, workCenters: 0, tooling: 0 };
      const ids = {
        materials: new Map<string, string>(),
        workCenters: new Map<string, string>(),
        tooling: new Map<string, string>(),
      };

      const from = (starter.template.currency ?? 'AED').toUpperCase();
      const base = await baseCurrencyFor(manager, tenantId);
      const rate = await this.sampleRate(manager, tenantId, from, base);

      const materials = manager.getRepository(Material);
      const existingMaterials = await materials.find({ where: { tenantId } });
      for (const [starterId, spec] of Object.entries(
        starter.catalog.materials,
      )) {
        // A SKU is the shop's own identity for a material (and unique), so
        // it wins outright. A name alone only counts in the same unit: a
        // "PVA adhesive" bought by the litre would be costed per kilo.
        const match =
          (spec.sku &&
            preferActive(
              existingMaterials.filter(
                (row) => normalise(row.sku) === normalise(spec.sku),
              ),
            )) ||
          preferActive(
            existingMaterials.filter(
              (row) =>
                normalise(row.name) === normalise(spec.name) &&
                row.uom === spec.uom,
            ),
          );
        if (match) {
          ids.materials.set(starterId, match.id);
          reused.materials++;
          continue;
        }
        const row = await materials.save(
          materials.create({
            tenantId,
            sku: spec.sku ?? null,
            name: spec.name,
            uom: spec.uom,
            costPerUom: round(spec.costPerUom * rate, 4),
            sheetWidthMm: spec.sheetWidthMm ?? null,
            sheetHeightMm: spec.sheetHeightMm ?? null,
            grain: spec.grain ?? 'NONE',
            wastePct: spec.wastePct ?? 0,
          }),
        );
        existingMaterials.push(row);
        ids.materials.set(starterId, row.id);
        created.materials++;
      }

      const workCenters = manager.getRepository(WorkCenter);
      const existingWorkCenters = await workCenters.find({
        where: { tenantId },
      });
      for (const [starterId, spec] of Object.entries(
        starter.catalog.workCenters,
      )) {
        const match = preferActive(
          existingWorkCenters.filter(
            (row) => normalise(row.name) === normalise(spec.name),
          ),
        );
        if (match) {
          ids.workCenters.set(starterId, match.id);
          reused.workCenters++;
          continue;
        }
        const row = await workCenters.save(
          workCenters.create({
            tenantId,
            name: spec.name,
            setupMinutes: spec.setupMinutes,
            machineCostPerHour: round(spec.machineCostPerHour * rate, 4),
            laborCostPerHour: round(spec.laborCostPerHour * rate, 4),
            scrapPct: spec.scrapPct ?? 0,
            minChargeMinutes: spec.minChargeMinutes ?? 0,
            dailyCapacityMinutes: spec.dailyCapacityMinutes ?? 480,
          }),
        );
        existingWorkCenters.push(row);
        ids.workCenters.set(starterId, row.id);
        created.workCenters++;
      }

      const tooling = manager.getRepository(Tooling);
      const existingTooling = await tooling.find({ where: { tenantId } });
      for (const [starterId, spec] of Object.entries(starter.catalog.tooling)) {
        const match = preferActive(
          existingTooling.filter(
            (row) => normalise(row.name) === normalise(spec.name),
          ),
        );
        if (match) {
          ids.tooling.set(starterId, match.id);
          reused.tooling++;
          continue;
        }
        const row = await tooling.save(
          tooling.create({
            tenantId,
            name: spec.name,
            cost: round(spec.cost * rate, 2),
            amortize: spec.amortize,
            reusable: spec.reusable,
          }),
        );
        existingTooling.push(row);
        ids.tooling.set(starterId, row.id);
        created.tooling++;
      }

      const starterPct = starter.template.pricing.overheadPct ?? 0;
      const shopOverheadPct = isTradingTemplate(starter.key)
        ? await this.tradeOverhead(manager, tenantId, starterPct)
        : await this.shopOverhead(manager, tenantId, starterPct);
      const template = await this.saveTemplate(
        manager,
        tenantId,
        starter.key,
        createdById,
        ids,
        { currency: base, rate },
      );
      return {
        id: template.id,
        templateKey: template.templateKey,
        created,
        reused,
        shopOverheadPct,
      };
    });
  }

  /**
   * What one unit of the library's currency is worth in the shop's. Copying
   * the figures across unconverted made AED 9.35 a box quote at USD 9.35.
   */
  private async sampleRate(
    manager: EntityManager,
    tenantId: string,
    from: string,
    base: string,
  ): Promise<number> {
    if (from === base) return 1;
    try {
      return await fxRateFor(manager, tenantId, from);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      if (from === 'AED' && base === 'USD') return 1 / AED_PER_USD;
      throw new BadRequestException(
        `The sample rates are in ${from} and your prices are in ${base}. Add an exchange rate for ${from} under Finance → Currencies, then install the template again.`,
      );
    }
  }

  /**
   * The shop-wide overhead rate the installed template will use. A shop that
   * never had one gets the starter's own percentage as its first rate, so it
   * neither quotes with no overhead nor with a figure that ignores the rate it
   * sets later. One that somebody set, 0% included, is left alone.
   */
  private async shopOverhead(
    manager: EntityManager,
    tenantId: string,
    starterPct: number,
  ): Promise<number> {
    const repo = manager.getRepository(CostingPolicy);
    const policy =
      (await repo.findOne({ where: { tenantId } })) ??
      repo.create({ tenantId, ...DEFAULT_COSTING_POLICY });
    if (policy.defaultOverheadSource || Number(policy.defaultOverheadPct) > 0) {
      return Number(policy.defaultOverheadPct);
    }
    if (!(starterPct > 0)) return 0;
    policy.defaultOverheadPct = starterPct;
    policy.defaultOverheadSource = 'STARTER';
    policy.defaultOverheadSetAt = new Date();
    policy.defaultOverheadBasis = null;
    await repo.save(policy);
    return starterPct;
  }

  /**
   * Goods resold as bought carry far less of the shop's running costs than
   * goods it makes, so the trading starter's own rate becomes the shop's rate
   * for those, unless one is already set. The rate for made goods is left for
   * a starter that makes something.
   */
  private async tradeOverhead(
    manager: EntityManager,
    tenantId: string,
    starterPct: number,
  ): Promise<number> {
    const repo = manager.getRepository(CostingPolicy);
    const policy =
      (await repo.findOne({ where: { tenantId } })) ??
      repo.create({ tenantId, ...DEFAULT_COSTING_POLICY });
    if (policy.tradeOverheadPct != null) return Number(policy.tradeOverheadPct);
    policy.tradeOverheadPct = starterPct;
    await repo.save(policy);
    return starterPct;
  }

  private async saveTemplate(
    manager: EntityManager,
    tenantId: string,
    key: string,
    createdById: string | null,
    ids: Record<'materials' | 'workCenters' | 'tooling', Map<string, string>>,
    { currency, rate }: { currency: string; rate: number },
  ): Promise<ProductTemplate> {
    const { template } = findStarterTemplate(key)!;
    const repo = manager.getRepository(ProductTemplate);

    // Installing the same starter twice gives a second, independent template
    // rather than a new version of one the shop may already have edited.
    const taken = new Set(
      (await repo.find({ where: { tenantId }, withDeleted: true })).map(
        (row) => row.templateKey,
      ),
    );
    let templateKey = key;
    let copy = 1;
    while (taken.has(templateKey)) templateKey = `${key}-${++copy}`;

    const payload = createProductTemplateSchema.parse({
      templateKey,
      name: copy > 1 ? `${template.name} (${copy})` : template.name,
      description: template.description ?? null,
      currency,
      blankPreview: template.blankPreview ?? null,
      parameters: template.parameters,
      derived: template.derived ?? [],
      materials: template.materials.map((line) => ({
        ...line,
        materialId: ids.materials.get(line.materialId),
      })),
      operations: template.operations.map((line) => ({
        ...line,
        workCenterId: ids.workCenters.get(line.workCenterId),
      })),
      tooling: (template.tooling ?? []).map((line) => ({
        ...line,
        toolingId: ids.tooling.get(line.toolingId),
      })),
      // Follows the shop rate: see `shopOverhead`.
      pricing: {
        ...template.pricing,
        overheadPct: null,
        ...(template.pricing.minCharge
          ? { minCharge: round(template.pricing.minCharge * rate, 2) }
          : {}),
        ...(template.pricing.roundUnitPriceTo && rate !== 1
          ? {
              roundUnitPriceTo: priceStep(
                template.pricing.roundUnitPriceTo,
                rate,
              ),
            }
          : {}),
      },
    });

    const draft: DeepPartial<ProductTemplate> = {
      ...payload,
      blankPreview: payload.blankPreview ?? null,
      tenantId,
      version: 1,
      isCurrent: true,
      createdById,
    };
    return repo.save(repo.create(draft));
  }
}
