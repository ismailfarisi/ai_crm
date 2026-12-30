import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getMetadataArgsStorage, Repository } from 'typeorm';
import {
  buildDieline,
  dielineSpecFromCosting,
  findStarterTemplate,
  PERMISSIONS,
  RIGID_BOX_TEMPLATE,
  stockNeeds,
  withLineSubtotals,
  type DielineSpec,
  type QuoteLineItem,
  type ResolveLinesPayload,
} from '@saas/shared';
import { Dieline } from '../dielines/entities/dieline.entity';
import { CostingService } from './costing.service';
import { CatalogItem } from './entities/catalog-item.entity';
import { CostingPolicy } from './entities/costing-policy.entity';
import { Material } from './entities/material.entity';
import { ProductTemplate } from './entities/product-template.entity';
import { Tooling } from './entities/tooling.entity';
import { WorkCenter } from './entities/work-center.entity';

const tenantId = '11111111-1111-1111-1111-111111111111';
const otherTenantId = '99999999-9999-9999-9999-999999999999';
const templateId = '22222222-2222-2222-2222-222222222222';
const itemId = '33333333-3333-3333-3333-333333333333';

/**
 * The sample catalog from `@saas/shared` uses slug ids; the database uses
 * uuids. Map the slugs onto uuids so the template's material/work-centre
 * references still resolve.
 */
const uuidFor = (slug: string): string => {
  const map: Record<string, string> = {
    'greyboard-2mm': '10000000-0000-0000-0000-000000000001',
    'artpaper-157': '10000000-0000-0000-0000-000000000002',
    'glue-pva': '10000000-0000-0000-0000-000000000003',
    'magnet-10mm': '10000000-0000-0000-0000-000000000004',
    'ribbon-25mm': '10000000-0000-0000-0000-000000000005',
    'press-offset': '20000000-0000-0000-0000-000000000001',
    laminator: '20000000-0000-0000-0000-000000000002',
    diecutter: '20000000-0000-0000-0000-000000000003',
    'wrap-bench': '20000000-0000-0000-0000-000000000004',
    assembly: '20000000-0000-0000-0000-000000000005',
    'qc-pack': '20000000-0000-0000-0000-000000000006',
    'cutting-die': '30000000-0000-0000-0000-000000000001',
  };
  return map[slug] ?? slug;
};

const SAMPLE = RIGID_BOX_TEMPLATE;

function materialRows(): Material[] {
  return [
    {
      id: uuidFor('greyboard-2mm'),
      tenantId,
      sku: 'GB-2.0',
      name: 'Greyboard 2.0mm',
      uom: 'SHEET',
      costPerUom: 1.85,
      sheetWidthMm: 1000,
      sheetHeightMm: 700,
      grain: 'NONE',
      wastePct: 0.03,
      isActive: true,
    },
    {
      id: uuidFor('artpaper-157'),
      tenantId,
      sku: 'AP-157',
      name: 'Art paper 157gsm',
      uom: 'SHEET',
      costPerUom: 0.42,
      sheetWidthMm: 720,
      sheetHeightMm: 1020,
      grain: 'LENGTH',
      wastePct: 0.05,
      isActive: true,
    },
    {
      id: uuidFor('glue-pva'),
      tenantId,
      name: 'PVA adhesive',
      uom: 'KG',
      costPerUom: 4.2,
      sheetWidthMm: null,
      sheetHeightMm: null,
      grain: 'NONE',
      wastePct: 0,
      isActive: true,
    },
    {
      id: uuidFor('magnet-10mm'),
      tenantId,
      name: 'Magnet 10mm',
      uom: 'EACH',
      costPerUom: 0.09,
      sheetWidthMm: null,
      sheetHeightMm: null,
      grain: 'NONE',
      wastePct: 0,
      isActive: true,
    },
    {
      id: uuidFor('ribbon-25mm'),
      tenantId,
      name: 'Satin ribbon 25mm',
      uom: 'METRE',
      costPerUom: 0.35,
      sheetWidthMm: null,
      sheetHeightMm: null,
      grain: 'NONE',
      wastePct: 0.08,
      isActive: true,
    },
  ] as Material[];
}

function workCenterRows(): WorkCenter[] {
  return Object.values(SAMPLE_WORK_CENTERS).map(
    (wc) =>
      ({ ...wc, id: uuidFor(wc.id), tenantId, isActive: true }) as WorkCenter,
  );
}

const SAMPLE_WORK_CENTERS = {
  'press-offset': {
    id: 'press-offset',
    name: 'Offset press',
    setupMinutes: 45,
    machineCostPerHour: 85,
    laborCostPerHour: 22,
    scrapPct: 0.02,
    minChargeMinutes: 30,
    dailyCapacityMinutes: 480,
  },
  laminator: {
    id: 'laminator',
    name: 'Laminator',
    setupMinutes: 20,
    machineCostPerHour: 40,
    laborCostPerHour: 18,
    scrapPct: 0,
    minChargeMinutes: 20,
    dailyCapacityMinutes: 480,
  },
  diecutter: {
    id: 'diecutter',
    name: 'Die-cutter',
    setupMinutes: 35,
    machineCostPerHour: 55,
    laborCostPerHour: 20,
    scrapPct: 0.03,
    minChargeMinutes: 30,
    dailyCapacityMinutes: 480,
  },
  'wrap-bench': {
    id: 'wrap-bench',
    name: 'Wrapping bench',
    setupMinutes: 10,
    machineCostPerHour: 0,
    laborCostPerHour: 16,
    scrapPct: 0,
    minChargeMinutes: 0,
    dailyCapacityMinutes: 1920,
  },
  assembly: {
    id: 'assembly',
    name: 'Assembly',
    setupMinutes: 5,
    machineCostPerHour: 0,
    laborCostPerHour: 15,
    scrapPct: 0,
    minChargeMinutes: 0,
    dailyCapacityMinutes: 960,
  },
  'qc-pack': {
    id: 'qc-pack',
    name: 'QC and packing',
    setupMinutes: 5,
    machineCostPerHour: 0,
    laborCostPerHour: 14,
    scrapPct: 0,
    minChargeMinutes: 0,
    dailyCapacityMinutes: 960,
  },
};

function templateRow(): ProductTemplate {
  return {
    id: templateId,
    tenantId,
    templateKey: SAMPLE.id,
    version: 3,
    isCurrent: true,
    name: SAMPLE.name,
    description: SAMPLE.description ?? null,
    currency: 'USD',
    parameters: SAMPLE.parameters,
    derived: SAMPLE.derived ?? [],
    materials: SAMPLE.materials.map((line) => ({
      ...line,
      materialId: uuidFor(line.materialId),
    })),
    operations: SAMPLE.operations.map((line) => ({
      ...line,
      workCenterId: uuidFor(line.workCenterId),
    })),
    tooling: (SAMPLE.tooling ?? []).map((line) => ({
      ...line,
      toolingId: uuidFor(line.toolingId),
    })),
    pricing: SAMPLE.pricing,
    createdById: null,
  } as ProductTemplate;
}

const BOX_PARAMS = {
  length_mm: 200,
  width_mm: 150,
  height_mm: 80,
  finish: 'matt',
};

describe('CostingService', () => {
  let service: CostingService;
  let materials: jest.Mocked<Partial<Repository<Material>>>;
  let workCenters: jest.Mocked<Partial<Repository<WorkCenter>>>;
  let tooling: jest.Mocked<Partial<Repository<Tooling>>>;
  let items: jest.Mocked<Partial<Repository<CatalogItem>>>;
  let templates: jest.Mocked<Partial<Repository<ProductTemplate>>>;
  let policies: jest.Mocked<Partial<Repository<CostingPolicy>>>;
  let dielines: jest.Mocked<Partial<Repository<Dieline>>>;

  beforeEach(() => {
    materials = { find: jest.fn().mockResolvedValue(materialRows()) };
    workCenters = { find: jest.fn().mockResolvedValue(workCenterRows()) };
    tooling = {
      find: jest.fn().mockResolvedValue([
        {
          id: uuidFor('cutting-die'),
          tenantId,
          name: 'Cutting die',
          cost: 180,
          amortize: true,
          reusable: true,
          isActive: true,
        } as Tooling,
      ]),
    };
    items = { findOne: jest.fn().mockResolvedValue(null) };
    templates = {
      findOne: jest.fn().mockResolvedValue(templateRow()),
      find: jest.fn().mockResolvedValue([]),
    };
    // No row means the shared defaults, which have enforcement off.
    policies = { findOne: jest.fn().mockResolvedValue(null) };

    dielines = { find: jest.fn().mockResolvedValue([]) };

    service = new CostingService(
      materials as Repository<Material>,
      workCenters as Repository<WorkCenter>,
      tooling as Repository<Tooling>,
      items as Repository<CatalogItem>,
      templates as Repository<ProductTemplate>,
      policies as Repository<CostingPolicy>,
      dielines as Repository<Dieline>,
    );
  });

  const resolve = (payload: ResolveLinesPayload) =>
    service.resolveLines(tenantId, payload);

  /** The catalog is in the base currency; a quote can be in the customer's. */
  describe('a quote in another currency', () => {
    const catalogItem = {
      id: uuidFor('ribbon'),
      tenantId,
      name: 'Ribbon',
      sku: 'RIB',
      uom: 'EACH',
      listPrice: 9.35,
      standardCost: 6.05,
      taxRate: 0,
      leadTimeDays: 0,
    } as CatalogItem;
    /** 1 USD = 3.6725 AED, or no rate at all. */
    const withRate = (rate: number | null) => {
      const qb: any = {
        where: () => qb,
        andWhere: () => qb,
        orderBy: () => qb,
        getOne: async () => (rate === null ? null : { rate }),
      };
      (policies as any).manager = {
        getRepository: () => ({
          findOne: async () => ({ id: tenantId, baseCurrency: 'AED' }),
          createQueryBuilder: () => qb,
        }),
      };
      items.findOne = jest.fn().mockResolvedValue(catalogItem);
    };
    const add = (currency?: string) =>
      resolve({
        currency,
        lines: [
          {
            kind: 'CATALOG_ITEM',
            catalogItemId: catalogItem.id,
            quantity: 500,
            discount: 0,
          },
        ],
      });

    it('converts the price and the cost, so the margin stays true', async () => {
      withRate(3.6725);
      const { lines, totals } = await add('USD');
      expect(lines[0]).toMatchObject({ unitPrice: 2.546, subtotal: 1273 });
      expect(lines[0].cost).toMatchObject({ totalCost: 823.69 });
      expect(totals.costAmount).toBe(823.69);
      const base = await add('AED');
      expect(base.lines[0].unitPrice).toBe(9.35);
      expect(totals.marginPct).toBeCloseTo(base.totals.marginPct, 3);
    });

    it('refuses to add a line when there is no rate, rather than relabel it', async () => {
      withRate(null);
      await expect(add('USD')).rejects.toThrow(
        /no USD → AED exchange rate.*Finance → Currencies/,
      );
    });

    it('re-costs saved lines in the quote currency and leaves the typed price alone', async () => {
      withRate(3.6725);
      const saved = [
        {
          id: 'l1',
          type: 'product' as const,
          description: 'Ribbon',
          catalogItemId: catalogItem.id,
          quantity: 500,
          unitPrice: 3,
          cost: {
            unitCost: 1.6474,
            totalCost: 823.69,
            source: 'STANDARD' as const,
          },
        },
      ];
      const { items: recosted, movedLineIds } = await service.recostLines(
        tenantId,
        saved,
        'USD',
      );
      expect(recosted[0].unitPrice).toBe(3);
      expect(recosted[0].cost).toMatchObject({ totalCost: 823.69 });
      // Same cost as saved: the comparison is in one currency.
      expect(movedLineIds).toEqual([]);
    });

    it('claims no cost on a saved line it has no rate for', async () => {
      withRate(null);
      const {
        items: recosted,
        staleLineIds,
        totals,
      } = await service.recostLines(
        tenantId,
        [
          {
            id: 'l1',
            type: 'product',
            description: 'Ribbon',
            catalogItemId: catalogItem.id,
            quantity: 500,
            unitPrice: 3,
          },
        ],
        'USD',
      );
      expect(recosted[0].cost).toBeUndefined();
      expect(staleLineIds).toEqual(['l1']);
      expect(totals.hasCompleteCost).toBe(false);
    });

    it('says what one unit of a currency is worth in another', async () => {
      withRate(3.6725);
      await expect(
        service.currencyFactor(tenantId, 'AED', 'USD'),
      ).resolves.toBeCloseTo(1 / 3.6725, 8);
      await expect(
        service.currencyFactor(tenantId, 'USD', 'AED'),
      ).resolves.toBeCloseTo(3.6725, 8);
      await expect(
        service.currencyFactor(tenantId, 'USD', 'USD'),
      ).resolves.toBe(1);
    });
  });

  describe('template lines', () => {
    it('produces a priced line with a full cost breakdown', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      expect(result.lines).toHaveLength(1);
      const [line] = result.lines;

      expect(line.type).toBe('product');
      expect(line.quantity).toBe(500);
      expect(line.unitPrice).toBeGreaterThan(2);
      expect(line.unitPrice).toBeLessThan(8);
      expect(line.cost?.source).toBe('COMPUTED');
      expect(line.cost?.materialCost).toBeGreaterThan(0);
      expect(line.cost?.laborCost).toBeGreaterThan(0);
      expect(line.cost?.toolingCost).toBe(180);
    });

    it('pins the template version onto the line so it can be re-costed later', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      const [line] = result.lines;
      expect(line.templateId).toBe(templateId);
      expect(line.templateVersion).toBe(3);
      expect(line.parameters).toMatchObject(BOX_PARAMS);
      // Defaults are resolved and snapshotted too, not just what was sent.
      expect(line.parameters?.board_thickness_mm).toBe(2);
    });

    it('writes a readable description from the parameters', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      expect(result.lines[0].description).toContain('200 × 150 × 80mm');
      expect(result.lines[0].description).toContain('matt');
    });

    it('does not charge for a die the customer already owns', async () => {
      const line = {
        kind: 'TEMPLATE' as const,
        templateId,
        quantity: 500,
        parameters: BOX_PARAMS,
        discount: 0,
      };

      const first = await resolve({
        lines: [{ ...line, toolingAlreadyOwned: [] }],
      });
      const repeat = await resolve({
        lines: [{ ...line, toolingAlreadyOwned: [uuidFor('cutting-die')] }],
      });

      expect(repeat.lines[0].cost?.toolingCost).toBe(0);
      expect(repeat.lines[0].unitPrice).toBeLessThan(first.lines[0].unitPrice!);
    });

    it('applies a line discount to the subtotal but not to the cost', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 10,
          },
        ],
      });

      const [line] = result.lines;
      const gross = line.unitPrice! * 500;
      expect(line.subtotal).toBeCloseTo(gross * 0.9, 1);
      // Discounting the customer does not make the job cheaper to produce.
      expect(line.cost!.totalCost).toBeGreaterThan(0);
      expect(result.totals.marginPct).toBeLessThan(0.35);
    });

    it('reports the lead time in working days', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 2500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      expect(result.leadTimeDays).toBeGreaterThan(1);
    });
  });

  // What becomes the customer's when the quote is accepted (F28).
  describe('a line costed from a die line', () => {
    const dielineId = '44444444-4444-4444-8444-444444444444';
    const spec = dielineSpecFromCosting(
      'rigid-box',
      { ...BOX_PARAMS, board_thickness_mm: 2 },
      'Box',
    ) as DielineSpec;
    const liner = stockNeeds(buildDieline(spec)).find((n) =>
      n.key.includes('lining'),
    )!.key;
    const row = () =>
      ({
        id: dielineId,
        tenantId,
        number: 'DL-1',
        spec,
        // Board and wrap fall back to the sheets the template buys.
        costSetup: {
          stock: { [liner]: { materialId: uuidFor('artpaper-157') } },
        },
      }) as unknown as Dieline;
    const templateLine = (extra: object = {}) => ({
      kind: 'TEMPLATE' as const,
      templateId,
      quantity: 500,
      parameters: BOX_PARAMS,
      toolingAlreadyOwned: [],
      discount: 0,
      ...extra,
    });
    const saved = (extra: object = {}) => ({
      id: 'l1',
      type: 'product' as const,
      description: 'Box',
      templateId,
      quantity: 500,
      unitPrice: 9,
      parameters: BOX_PARAMS,
      dielineId,
      ...extra,
    });

    beforeEach(() => {
      templates.findOne = jest
        .fn()
        .mockResolvedValue({ ...templateRow(), templateKey: 'rigid-box' });
      dielines.find = jest.fn().mockResolvedValue([row()]);
    });

    it('takes the material from the die line and nothing else', async () => {
      const plain = (await resolve({ lines: [templateLine()] })).lines[0];
      const line = (await resolve({ lines: [templateLine({ dielineId })] }))
        .lines[0];
      expect(line.dielineId).toBe(dielineId);
      expect(line.cost?.dieline).toMatchObject({ used: true, number: 'DL-1' });
      expect(line.cost?.materialCost).not.toBe(plain.cost?.materialCost);
      for (const same of ['machineCost', 'laborCost', 'toolingCost'] as const) {
        expect(line.cost?.[same]).toBe(plain.cost?.[same]);
      }
      expect(plain).not.toHaveProperty('dielineId');
      expect(dielines.find).toHaveBeenCalledWith({
        where: expect.objectContaining({ tenantId }),
      });
    });

    it('costs the same on save, and again when the size or quantity changes', async () => {
      const added = (await resolve({ lines: [templateLine({ dielineId })] }))
        .lines[0];
      const cost = async (extra: object) =>
        (await service.recostLines(tenantId, [saved(extra)])).items[0].cost!;
      const same = await cost({});
      expect(same).toEqual(added.cost);
      const bigger = await cost({
        parameters: { ...BOX_PARAMS, length_mm: 260 },
      });
      expect(bigger.materialCost).toBeGreaterThan(same.materialCost!);
      expect(bigger.dieline?.redrawnAt).toContain('270');
      const fewer = await cost({ quantity: 50 });
      expect(fewer.unitCost).toBeGreaterThan(same.unitCost);
    });

    it('plans and buys the sheets the die line needs', async () => {
      const { breakdown } = await service.breakdownForTemplate(
        tenantId,
        templateId,
        BOX_PARAMS,
        500,
        dielineId,
      );
      const demand = await service.materialDemandForItems(tenantId, [saved()]);
      const board = uuidFor('greyboard-2mm');
      const planned = breakdown.materials
        .filter((m) => m.materialId === board)
        .reduce((sum, m) => sum + m.purchaseUnits, 0);
      expect(planned).toBeGreaterThan(0);
      expect(demand.find((d) => d.materialId === board)?.purchaseUnits).toBe(
        planned,
      );
    });

    it('prices every quantity from the die line', async () => {
      const priced = await service.priceBreaks(tenantId, templateId, {
        parameters: BOX_PARAMS,
        quantities: [50, 500],
        toolingAlreadyOwned: [],
        dielineId,
      });
      const at500 = (await resolve({ lines: [templateLine({ dielineId })] }))
        .lines[0];
      expect(priced.breaks[1].unitCost).toBe(at500.cost?.unitCost);
    });

    it('keeps the template estimate and says so when the die line is gone', async () => {
      dielines.find = jest.fn().mockResolvedValue([]);
      const plain = (await resolve({ lines: [templateLine()] })).lines[0];
      const line = (await service.recostLines(tenantId, [saved()])).items[0];
      expect(line.cost?.totalCost).toBe(plain.cost?.totalCost);
      expect(line.cost?.dieline).toMatchObject({
        used: false,
        problem: 'Its die line has been deleted.',
      });
      // An id that is not one never reaches the database.
      const junk = await service.recostLines(tenantId, [
        saved({ dielineId: "x' OR 1=1" }),
      ]);
      expect(junk.items[0].cost?.dieline?.used).toBe(false);
      expect(dielines.find).toHaveBeenCalledTimes(1);
    });

    it('feeds a typed line, and claims no cost for one it cannot measure', async () => {
      const quickCost = {
        materials: [],
        hours: [],
        boughtIn: [{ description: 'Making', amount: 100 }],
        dielineId,
        overheadPct: 0,
        costedForQuantity: 500,
      };
      const typed = {
        id: 'l1',
        type: 'product' as const,
        description: 'Box',
        quantity: 500,
        unitPrice: 9,
        quickCost,
      };
      const half = await service.recostLines(tenantId, [typed]);
      // No board or wrap chosen, and a typed line has no template to ask.
      expect(half.items[0].cost).toBeUndefined();
      expect(half.staleLineIds).toEqual(['l1']);
      await expect(
        service.previewQuickCost(tenantId, {
          quickCost,
          quantity: 500,
          unitPrice: 9,
          discount: 0,
        }),
      ).rejects.toThrow(/DL-1 has no cost yet/);

      const stock = Object.fromEntries(
        stockNeeds(buildDieline(spec)).map((n) => [
          n.key,
          {
            materialId: uuidFor(
              n.group === 'board' ? 'greyboard-2mm' : 'artpaper-157',
            ),
          },
        ]),
      );
      const parts = [
        {
          key: 'glue',
          label: 'Glue',
          perBox: 0,
          materialId: uuidFor('glue-pva'),
        },
      ];
      dielines.find = jest
        .fn()
        .mockResolvedValue([{ ...row(), costSetup: { stock, parts } }]);
      const full = await service.recostLines(tenantId, [typed]);
      expect(full.items[0].cost).toMatchObject({
        source: 'QUICK',
        boughtInCost: 100,
        dieline: { used: true, number: 'DL-1' },
      });
      expect(full.items[0].cost!.materialCost).toBeGreaterThan(0);
    });
  });

  describe('reusableToolingCharged', () => {
    const quoteLine = (toolingAlreadyOwned: string[] = []) => ({
      id: 'l1',
      type: 'product' as const,
      description: 'Rigid box',
      quantity: 500,
      unitPrice: 5,
      templateId,
      parameters: BOX_PARAMS,
      toolingAlreadyOwned,
    });

    it('names the reusable die a first order charges', async () => {
      await expect(
        service.reusableToolingCharged(tenantId, [quoteLine()]),
      ).resolves.toEqual([uuidFor('cutting-die')]);
    });

    it('names nothing when the customer already owned it', async () => {
      await expect(
        service.reusableToolingCharged(tenantId, [
          quoteLine([uuidFor('cutting-die')]),
        ]),
      ).resolves.toEqual([]);
    });

    it('leaves out tooling the catalog does not mark reusable', async () => {
      (tooling.find as jest.Mock).mockResolvedValue([
        {
          id: uuidFor('cutting-die'),
          tenantId,
          name: 'Cutting die',
          cost: 180,
          amortize: true,
          reusable: false,
          isActive: true,
        },
      ]);
      await expect(
        service.reusableToolingCharged(tenantId, [quoteLine()]),
      ).resolves.toEqual([]);
    });
  });

  describe('template line totals', () => {
    const templateLine = (
      quantity: number,
      toolingAlreadyOwned: string[] = [],
    ) => ({
      kind: 'TEMPLATE' as const,
      templateId,
      quantity,
      parameters: BOX_PARAMS,
      toolingAlreadyOwned,
      discount: 0,
    });

    it('prices the quote line at the engine total when the unit price is finer than a cent', async () => {
      // Priced to the tenth of a fil, as labels are.
      templates.findOne = jest.fn().mockResolvedValue({
        ...templateRow(),
        pricing: { ...SAMPLE.pricing, roundUnitPriceTo: 0.001 },
      });
      for (const quantity of [10_000, 50_000]) {
        const { lines } = await resolve({ lines: [templateLine(quantity)] });
        const { breakdown } = await service.breakdownForTemplate(
          tenantId,
          templateId,
          BOX_PARAMS,
          quantity,
        );
        const [stored] = withLineSubtotals(lines);
        expect(stored.subtotal).toBe(breakdown.price.totalPrice);
      }
    });

    it('keeps an owned die uncharged when the quote is saved again', async () => {
      const owned = [uuidFor('cutting-die')];
      const { lines } = await resolve({ lines: [templateLine(500, owned)] });
      expect(lines[0].toolingAlreadyOwned).toEqual(owned);

      const { items: recosted, templatePrices } = await service.recostLines(
        tenantId,
        lines,
      );
      expect(recosted[0].cost?.toolingCost).toBe(0);
      expect(recosted[0].cost?.totalCost).toBe(lines[0].cost?.totalCost);
      // Re-pricing ("costs and prices") must not put the die back either.
      expect(templatePrices[lines[0].id]).toBe(lines[0].unitPrice);
    });

    describe('tooling billed in full on the first order', () => {
      beforeEach(() => {
        tooling.find = jest.fn().mockResolvedValue([
          {
            id: uuidFor('cutting-die'),
            tenantId,
            name: 'Cutting die',
            cost: 180,
            amortize: false,
            reusable: true,
            isActive: true,
          } as Tooling,
        ]);
      });

      it('adds a line for the die, at cost', async () => {
        const { lines, totals } = await resolve({
          lines: [templateLine(500)],
        });
        expect(lines).toHaveLength(2);
        const [product, die] = lines;
        expect(product.cost?.toolingCost).toBe(0);
        expect(die).toMatchObject({
          type: 'product',
          quantity: 1,
          unitPrice: 180,
          subtotal: 180,
          toolingForLineId: product.id,
          cost: { totalCost: 180, toolingCost: 180, source: 'COMPUTED' },
        });
        expect(die.templateId).toBeUndefined();
        expect(totals.subtotalAmount).toBeCloseTo(
          product.unitPrice! * 500 + 180,
          2,
        );
        expect(totals.costAmount).toBeCloseTo(product.cost!.totalCost + 180, 2);
      });

      it('adds no die line when the customer already owns it', async () => {
        const { lines } = await resolve({
          lines: [templateLine(500, [uuidFor('cutting-die')])],
        });
        expect(lines).toHaveLength(1);
      });

      it('re-costs the die line on save without adding another', async () => {
        const { lines } = await resolve({ lines: [templateLine(500)] });
        const first = await service.recostLines(tenantId, lines);
        const second = await service.recostLines(tenantId, first.items);
        expect(second.items).toHaveLength(2);
        expect(second.items[1].cost?.totalCost).toBe(180);
        expect(second.templatePrices[lines[1].id]).toBe(180);
        expect(second.staleLineIds).toEqual([]);
      });

      it('stops claiming a cost for the die line once its product line is gone', async () => {
        const { lines } = await resolve({ lines: [templateLine(500)] });
        const { items: recosted, staleLineIds } = await service.recostLines(
          tenantId,
          [lines[1]],
        );
        expect(recosted[0].cost).toBeUndefined();
        expect(recosted[0].unitPrice).toBe(180);
        expect(staleLineIds).toEqual([lines[1].id]);
      });

      it('does not hold the die line, billed at cost, against the margin floor', async () => {
        policies.findOne = jest.fn().mockResolvedValue({
          tenantId,
          minMarginPct: 0.3,
          maxDiscountPct: 20,
          requireKnownCost: true,
          enforce: true,
        });
        // The rigid box prices at 35% margin; a die at cost would pull the
        // blended figure under 30% on a short run.
        const { lines, violations, totals } = await resolve({
          lines: [templateLine(100)],
        });
        expect(totals.marginPct).toBeLessThan(0.3);
        expect(violations).toEqual([]);
        expect(lines).toHaveLength(2);
      });
    });
  });

  describe('catalog item lines', () => {
    beforeEach(() => {
      items.findOne = jest.fn().mockResolvedValue({
        id: itemId,
        tenantId,
        sku: 'BOX-MAILER-S',
        name: 'Small mailer box',
        description: null,
        uom: 'Units',
        listPrice: 1.4,
        standardCost: 0.82,
        taxRate: 5,
        leadTimeDays: 7,
        isActive: true,
      });
    });

    it('snapshots the standing price and cost', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'CATALOG_ITEM',
            catalogItemId: itemId,
            quantity: 1000,
            discount: 0,
          },
        ],
      });

      const [line] = result.lines;
      expect(line.sku).toBe('BOX-MAILER-S');
      expect(line.unitPrice).toBe(1.4);
      expect(line.taxRate).toBe(5);
      expect(line.leadTimeDays).toBe(7);
      expect(line.cost).toEqual({
        unitCost: 0.82,
        totalCost: 820,
        source: 'STANDARD',
      });
    });

    it('rolls several lines into one set of totals', async () => {
      const result = await resolve({
        lines: [
          {
            kind: 'CATALOG_ITEM',
            catalogItemId: itemId,
            quantity: 1000,
            discount: 0,
          },
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      expect(result.lines).toHaveLength(2);
      expect(result.totals.hasCompleteCost).toBe(true);
      expect(result.totals.costAmount).toBeGreaterThan(0);
      expect(result.totals.marginAmount).toBe(
        Number(
          (result.totals.subtotalAmount - result.totals.costAmount).toFixed(2),
        ),
      );
    });
  });

  describe('failures reach the caller as 400s, not 500s', () => {
    it('rejects a blank too large for any sheet with the engine message', async () => {
      await expect(
        resolve({
          lines: [
            {
              kind: 'TEMPLATE',
              templateId,
              quantity: 500,
              parameters: {
                ...BOX_PARAMS,
                length_mm: 600,
                width_mm: 600,
                height_mm: 400,
              },
              toolingAlreadyOwned: [],
              discount: 0,
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        resolve({
          lines: [
            {
              kind: 'TEMPLATE',
              templateId,
              quantity: 500,
              parameters: {
                ...BOX_PARAMS,
                length_mm: 600,
                width_mm: 600,
                height_mm: 400,
              },
              toolingAlreadyOwned: [],
              discount: 0,
            },
          ],
        }),
      ).rejects.toThrow(/does not fit on/);
    });

    it('rejects an out-of-range parameter', async () => {
      await expect(
        resolve({
          lines: [
            {
              kind: 'TEMPLATE',
              templateId,
              quantity: 500,
              parameters: { ...BOX_PARAMS, height_mm: 900 },
              toolingAlreadyOwned: [],
              discount: 0,
            },
          ],
        }),
      ).rejects.toThrow(/above the maximum/);
    });

    it('404s on a template that belongs to nobody', async () => {
      templates.findOne = jest.fn().mockResolvedValue(null);
      await expect(
        resolve({
          lines: [
            {
              kind: 'TEMPLATE',
              templateId,
              quantity: 500,
              parameters: BOX_PARAMS,
              toolingAlreadyOwned: [],
              discount: 0,
            },
          ],
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('quick-costed typed lines', () => {
    // Quick costings are parsed, and the parser wants real (v4) uuids.
    const greyboard = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const assembly = '8f14e45f-ceea-467f-a0e6-7d5b4f8c9a11';
    beforeEach(() => {
      const swap = <T extends { id: string }>(
        rows: T[],
        from: string,
        to: string,
      ) => rows.map((row) => (row.id === from ? { ...row, id: to } : row));
      materials.find = jest
        .fn()
        .mockResolvedValue(
          swap(materialRows(), uuidFor('greyboard-2mm'), greyboard),
        );
      workCenters.find = jest
        .fn()
        .mockResolvedValue(
          swap(workCenterRows(), uuidFor('assembly'), assembly),
        );
    });
    const quickCost = {
      materials: [{ materialId: greyboard, quantity: 10 }],
      hours: [{ workCenterId: assembly, hours: 2, per: 'job' as const }],
      boughtIn: [{ description: 'Magnets', amount: 50, per: 'job' as const }],
      overheadPct: 0.2,
      costedForQuantity: 4,
    };
    const typedLine = (extra: Partial<QuoteLineItem> = {}): QuoteLineItem => ({
      id: 'line-1',
      type: 'product',
      description: 'Display box, one-off',
      quantity: 4,
      unitPrice: 40,
      discount: 0,
      taxRate: 5,
      subtotal: 160,
      ...extra,
    });

    it('keeps the cost on save, worked out again at catalog rates', async () => {
      const {
        items: [line],
        totals,
      } = await service.recostLines(tenantId, [
        typedLine({
          quickCost,
          // Whatever the browser claims is replaced.
          cost: { unitCost: 1, totalCost: 4, source: 'QUICK' },
        }),
      ]);

      // 10 sheets + 3% waste, bought whole: 11 × 1.85. 2h × 15. Magnets 50.
      expect(line.cost).toEqual({
        unitCost: 30.105,
        totalCost: 120.42,
        source: 'QUICK',
        materialCost: 20.35,
        machineCost: 0,
        laborCost: 30,
        boughtInCost: 50,
        overheadCost: 20.07,
      });
      expect(line.quickCost).toEqual(quickCost);
      expect(totals.hasCompleteCost).toBe(true);
    });

    it('flags a quick costing whose catalog rates have moved since it was saved', async () => {
      const saved = {
        unitCost: 30.105,
        totalCost: 120.42,
        source: 'QUICK' as const,
      };
      const same = await service.recostLines(tenantId, [
        typedLine({ quickCost, cost: saved }),
      ]);
      expect(same.movedLineIds).toEqual([]);

      const moved = await service.recostLines(tenantId, [
        typedLine({ quickCost, cost: { ...saved, totalCost: 100 } }),
      ]);
      expect(moved.movedLineIds).toEqual(['line-1']);
    });

    it('still drops a cost the browser typed with no costing behind it', async () => {
      const {
        items: [line],
      } = await service.recostLines(tenantId, [
        typedLine({ cost: { unitCost: 1, totalCost: 4, source: 'MANUAL' } }),
      ]);
      expect(line.cost).toBeUndefined();
    });

    it('marks the line uncosted, keeping the inputs, once a material is removed', async () => {
      materials.find = jest.fn().mockResolvedValue([]);
      const {
        items: [line],
        staleLineIds,
      } = await service.recostLines(tenantId, [typedLine({ quickCost })]);
      expect(line.cost).toBeUndefined();
      expect(line.quickCost).toEqual(quickCost);
      expect(staleLineIds).toEqual(['line-1']);
    });

    it('rejects a malformed costing as a 400', async () => {
      await expect(
        service.recostLines(tenantId, [
          typedLine({
            quickCost: {
              ...quickCost,
              hours: [{ workCenterId: assembly, hours: -3 }],
            },
          }),
        ]),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('keeps the margin floor meaningful for a quick-costed line', async () => {
      policies.findOne = jest.fn().mockResolvedValue({
        tenantId,
        minMarginPct: 0.3,
        maxDiscountPct: 20,
        requireKnownCost: true,
        enforce: true,
      });
      const { violations } = await service.recostLines(tenantId, [
        typedLine({ quickCost }),
      ]);
      expect(violations.map((v) => v.code)).toEqual(['MARGIN_BELOW_FLOOR']);
    });

    it('previews the cost, the margin and the price that keeps the floor', async () => {
      const preview = await service.previewQuickCost(tenantId, {
        quickCost,
        quantity: 4,
        unitPrice: 40,
        discount: 0,
      });
      expect(preview.breakdown.totalCost).toBe(120.42);
      expect(preview.marginAmount).toBe(39.58);
      expect(preview.marginPct).toBe(0.2474);
      expect(preview.targetMarginPct).toBe(0.2);
      expect(preview.suggestedUnitPrice).toBe(37.64);
    });

    it('turns a costing that adds up to nothing into a 400', async () => {
      await expect(
        service.previewQuickCost(tenantId, {
          quickCost: { ...quickCost, materials: [], hours: [], boughtIn: [] },
          quantity: 1,
          unitPrice: 10,
          discount: 0,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('offers active materials and machines with their hourly rate', async () => {
      const options = await service.quickCostOptions(tenantId);
      expect(materials.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId, isActive: true } }),
      );
      expect(
        options.workCenters.find((w) => w.id === assembly)?.ratePerHour,
      ).toBe(15);
      expect(options.defaultOverheadPct).toBe(0);
      expect(options.targetMarginPct).toBe(0.2);
    });
  });

  describe('goods bought and resold', () => {
    const trade = (currency: string | null) => ({
      materials: [],
      hours: [],
      boughtIn: [],
      trade: { currency, unitPrice: 3.2, freight: 150 },
      overheadPct: 0.05,
      costedForQuantity: 500,
    });
    const preview = (currency: string | null) =>
      service.previewQuickCost(tenantId, {
        quickCost: trade(currency),
        quantity: 500,
        unitPrice: 0,
        discount: 0,
      });

    it('aims for the margin set for them, and the lowest margin until there is one', async () => {
      const policy = { tenantId, minMarginPct: 0.2, tradeMarginPct: null };
      policies.findOne = jest.fn().mockResolvedValue(policy);
      expect(await preview(null)).toMatchObject({
        targetMarginPct: 0.2,
        suggestedUnitPrice: 4.6,
      });
      policies.findOne = jest
        .fn()
        .mockResolvedValue({ ...policy, tradeMarginPct: 0.25 });
      expect(await preview(null)).toMatchObject({
        targetMarginPct: 0.25,
        suggestedUnitPrice: 4.9,
      });
    });

    it('reads a margin nobody has set as not set, never as 0%', () => {
      const columns = getMetadataArgsStorage().filterColumns(CostingPolicy);
      for (const name of ['tradeMarginPct', 'tradeOverheadPct']) {
        const column = columns.find((c) => c.propertyName === name)!;
        const { from } = column.options.transformer as {
          from: (v: unknown) => unknown;
        };
        expect(from(null)).toBeNull();
        expect(from('0.2500')).toBe(0.25);
      }
    });
  });

  describe('tenant scoping', () => {
    it('scopes every catalog read to the caller tenant', async () => {
      await service.loadCostingCatalog(tenantId);

      expect(materials.find).toHaveBeenCalledWith({ where: { tenantId } });
      expect(workCenters.find).toHaveBeenCalledWith({ where: { tenantId } });
      expect(tooling.find).toHaveBeenCalledWith({ where: { tenantId } });
    });

    it('scopes the template lookup to the caller tenant', async () => {
      await resolve({
        lines: [
          {
            kind: 'TEMPLATE',
            templateId,
            quantity: 500,
            parameters: BOX_PARAMS,
            toolingAlreadyOwned: [],
            discount: 0,
          },
        ],
      });

      expect(templates.findOne).toHaveBeenCalledWith({
        where: { id: templateId, tenantId },
      });
      expect(templates.findOne).not.toHaveBeenCalledWith({
        where: { id: templateId, tenantId: otherTenantId },
      });
    });
  });

  describe('price breaks', () => {
    it('falls with quantity, because setup and tooling amortise', async () => {
      const result = await service.priceBreaks(tenantId, templateId, {
        parameters: BOX_PARAMS,
        quantities: [100, 500, 2500],
        toolingAlreadyOwned: [],
      });

      expect(result.templateVersion).toBe(3);
      expect(result.breaks.map((row) => row.quantity)).toEqual([
        100, 500, 2500,
      ]);
      expect(result.breaks[0].unitPrice).toBeGreaterThan(
        result.breaks[2].unitPrice,
      );
      expect(result.leadTimeDays).toBeGreaterThanOrEqual(1);
    });
  });

  it('exposes the cost permission the controller gates on', () => {
    // Guards the constant against a rename that would silently open cost up.
    expect(PERMISSIONS.QUOTE_VIEW_COST).toBe('quote:view_cost');
  });
  describe('shop-wide overhead rate', () => {
    const policyRow = (overrides: Partial<CostingPolicy> = {}) =>
      ({
        tenantId,
        minMarginPct: 0.2,
        maxDiscountPct: 20,
        requireKnownCost: false,
        enforce: false,
        defaultOverheadPct: 0.25,
        defaultOverheadSource: 'BOOKS',
        defaultOverheadSetAt: new Date('2026-11-01T00:00:00Z'),
        defaultOverheadBasis: null,
        overheadSuggestionHidden: false,
        ...overrides,
      }) as CostingPolicy;

    const withOverhead = (overheadPct: number | null) => {
      const row = templateRow();
      templates.findOne = jest.fn().mockResolvedValue({
        ...row,
        pricing: { ...row.pricing, overheadPct },
      });
    };

    it('costs a template with no rate of its own at the shop rate', async () => {
      policies.findOne = jest.fn().mockResolvedValue(policyRow());
      withOverhead(null);
      const { breakdown } = await service.breakdownForTemplate(
        tenantId,
        templateId,
        BOX_PARAMS,
        500,
      );
      expect(breakdown.overheadFrom).toBe('SHOP');
      expect(breakdown.overheadPct).toBe(0.25);
      expect(breakdown.overheadCost).toBeCloseTo(
        breakdown.directCost * 0.25,
        1,
      );
    });

    it('leaves a template with its own rate alone', async () => {
      policies.findOne = jest.fn().mockResolvedValue(policyRow());
      withOverhead(0.12);
      const { breakdown } = await service.breakdownForTemplate(
        tenantId,
        templateId,
        BOX_PARAMS,
        500,
      );
      expect(breakdown.overheadFrom).toBe('TEMPLATE');
      expect(breakdown.overheadPct).toBe(0.12);
    });

    it('adds no overhead before the shop rate is set', async () => {
      withOverhead(null);
      const { breakdown } = await service.breakdownForTemplate(
        tenantId,
        templateId,
        BOX_PARAMS,
        500,
      );
      expect(breakdown.overheadCost).toBe(0);
    });

    it('reports where the shop rate came from', async () => {
      policies.findOne = jest.fn().mockResolvedValue(policyRow());
      const policy = await service.getPolicy(tenantId);
      expect(policy.defaultOverheadPct).toBe(0.25);
      expect(policy.defaultOverhead).toMatchObject({
        source: 'BOOKS',
        setAt: '2026-11-01T00:00:00.000Z',
        suggestionHidden: false,
      });
    });

    it('marks a typed rate as typed and drops the old basis', async () => {
      const row = policyRow({
        defaultOverheadBasis: {
          from: '2026-05-01',
          to: '2026-10-31',
          months: [],
          overheadTotal: 1,
          directTotal: 4,
          excludedAccountCodes: [],
          currency: 'AED',
        },
      });
      policies.findOne = jest.fn().mockResolvedValue(row);
      policies.save = jest
        .fn()
        .mockImplementation(async (r) => r as CostingPolicy);
      const policy = await service.updatePolicy(tenantId, {
        defaultOverheadPct: 0.3,
      });
      expect(policy.defaultOverheadPct).toBe(0.3);
      expect(policy.defaultOverhead).toMatchObject({
        source: 'TYPED',
        basis: null,
      });
    });

    it('does not touch the rate when only the floors change', async () => {
      policies.findOne = jest.fn().mockResolvedValue(policyRow());
      policies.save = jest
        .fn()
        .mockImplementation(async (r) => r as CostingPolicy);
      const policy = await service.updatePolicy(tenantId, {
        minMarginPct: 0.3,
      });
      expect(policy.defaultOverhead?.source).toBe('BOOKS');
      expect(policy.minMarginPct).toBe(0.3);
    });
  });

  describe('operations typed on a line', () => {
    const uv = { name: 'UV printing', amount: 1.5, per: 'piece' as const };
    const resolveWith = async (operations?: unknown) =>
      (
        await service.resolveLines(tenantId, {
          lines: [
            {
              kind: 'TEMPLATE' as const,
              templateId,
              quantity: 100,
              parameters: BOX_PARAMS,
              toolingAlreadyOwned: [],
              discountPct: 0,
              ...(operations ? { operations } : {}),
            },
          ],
        } as never)
      ).lines[0];

    it('costs a line on the budget and what was added, and keeps both on it', async () => {
      const plain = await resolveWith();
      expect(plain).not.toHaveProperty('operations');
      const operations = {
        budget: { amount: 2, per: 'piece' as const },
        added: [uv],
      };
      const line = await resolveWith(operations);
      expect(line.operations).toEqual(operations);
      expect(line.cost!.machineCost + line.cost!.laborCost).toBeCloseTo(350, 2);
      expect(line.cost!.materialCost).toBe(plain.cost!.materialCost);
    });

    it('re-costs a saved line with them at another quantity', async () => {
      const line = await resolveWith({
        budget: { amount: 90, per: 'job' },
        added: [uv],
      });
      const {
        items: [again],
      } = await service.recostLines(tenantId, [{ ...line, quantity: 200 }]);
      // 90 for the job whatever the quantity, and 1.50 on each of 200.
      expect(again.cost!.machineCost + again.cost!.laborCost).toBeCloseTo(
        390,
        2,
      );
    });

    it('refuses a saved line whose operation has no name or no cost', async () => {
      const line = await resolveWith();
      const operations = { added: [{ name: ' ', amount: 0, per: 'piece' }] };
      await expect(
        service.recostLines(tenantId, [{ ...line, operations } as never]),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('a bought-in line with no supplier price', () => {
    const starter = findStarterTemplate('bought-in-item')!;
    const boughtId = '55555555-5555-4555-8555-555555555555';

    beforeEach(() => {
      materials.find = jest.fn().mockResolvedValue(
        Object.values(starter.catalog.materials).map((m) => ({
          ...m,
          tenantId,
        })),
      );
      workCenters.find = jest.fn().mockResolvedValue(
        Object.values(starter.catalog.workCenters).map((w) => ({
          ...w,
          tenantId,
        })),
      );
      templates.findOne = jest.fn().mockResolvedValue({
        ...starter.template,
        id: boughtId,
        tenantId,
        templateKey: 'bought-in-item',
      });
    });

    const line = (supplier_unit_price: number): QuoteLineItem => ({
      id: 'jars',
      type: 'product',
      description: 'Glass jars',
      templateId: boughtId,
      quantity: 500,
      unitPrice: 0.4,
      parameters: { supplier_unit_price, freight_per_order: 150 },
      cost: { unitCost: 0.02, totalCost: 8.12, source: 'COMPUTED' },
    });

    it('is called what the customer calls it, at the shop’s rates for traded goods', async () => {
      const add = () =>
        service.resolveLines(tenantId, {
          lines: [
            {
              kind: 'TEMPLATE',
              templateId: boughtId,
              name: 'Glass jar, 250 ml',
              quantity: 500,
              parameters: { supplier_unit_price: 3.2 },
              discount: 0,
              toolingAlreadyOwned: [],
            },
          ],
        });
      const [own] = (await add()).lines;
      expect(own.description).toBe('Glass jar, 250 ml');
      const margin = (l: QuoteLineItem) =>
        1 - l.cost!.totalCost / Number(l.subtotal);
      expect(margin(own)).toBeCloseTo(0.25, 2);

      policies.findOne = jest.fn().mockResolvedValue({
        tenantId,
        defaultOverheadPct: 0.12,
        tradeMarginPct: 0.2,
        tradeOverheadPct: 0.05,
      });
      templates.findOne = jest.fn().mockResolvedValue({
        ...starter.template,
        id: boughtId,
        tenantId,
        templateKey: 'bought-in-item',
        pricing: { ...starter.template.pricing, overheadPct: null },
      });
      const [shop] = (await add()).lines;
      expect(margin(shop)).toBeCloseTo(0.2, 2);
      // 5%, not the 12% on goods the shop makes.
      expect(shop.cost!.overheadCost).toBeCloseTo(own.cost!.overheadCost!, 2);
    });

    it('is not added to a quote, and says what is missing', async () => {
      const add = (supplier_unit_price: number) =>
        service.resolveLines(tenantId, {
          lines: [
            {
              kind: 'TEMPLATE',
              templateId: boughtId,
              quantity: 500,
              parameters: { supplier_unit_price, freight_per_order: 150 },
              discount: 0,
              toolingAlreadyOwned: [],
            },
          ],
        });
      await expect(add(0)).rejects.toThrow(
        'Enter the supplier unit price first',
      );
      const { lines } = await add(3.2);
      expect(lines[0].unitPrice).toBeGreaterThan(3.5);
    });

    it('gives no price breaks to pick from', async () => {
      const prices = (supplier_unit_price: number) =>
        service.priceBreaks(tenantId, boughtId, {
          quantities: [100, 500],
          parameters: { supplier_unit_price },
          toolingAlreadyOwned: [],
        });
      expect(await prices(0)).toMatchObject({
        breaks: [],
        missingPrices: ['Supplier unit price'],
      });
      expect((await prices(3.2)).breaks).toHaveLength(2);
    });

    it('stops a quote saved before the check, and clears once it is priced', async () => {
      const before = await service.recostLines(tenantId, [line(0)]);
      expect(before.items[0].cost).toBeUndefined();
      expect(before.violations).toEqual([
        expect.objectContaining({
          code: 'SUPPLIER_PRICE_MISSING',
          lineId: 'jars',
          blocking: true,
        }),
      ]);

      const after = await service.recostLines(tenantId, [
        { ...line(3.2), unitPrice: 5.25, missingPrices: ['sent by a client'] },
      ]);
      expect(after.items[0]).not.toHaveProperty('missingPrices');
      expect(after.violations).toEqual([]);
    });
  });
});
