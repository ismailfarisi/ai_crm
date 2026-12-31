import type { EntityManager } from 'typeorm';
import type { QuoteLineItem } from '@saas/shared';
import { stockItemFor, stockItemsForLines } from './traded-goods';

const tenantId = '11111111-1111-4111-8111-111111111111';
const GLASS = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';

function world(
  over: { materials?: any[]; prices?: any[]; items?: any[] } = {},
) {
  const rows: Record<string, any[]> = {
    Material: over.materials ?? [],
    SupplierMaterial: over.prices ?? [],
    CatalogItem: over.items ?? [],
    Supplier: [{ id: GLASS, currency: 'USD' }],
    Organization: [{ baseCurrency: 'AED' }],
    FxRate: [{ rate: 3.6725 }],
  };
  const repo = (name: string) => {
    let wanted: Record<string, any> = {};
    const qb: any = {
      getOne: async () =>
        name === 'Material'
          ? (rows.Material.find(
              (m) =>
                m.name.toLowerCase() === wanted.name.toLowerCase() &&
                m.uom === wanted.uom,
            ) ?? null)
          : (rows[name][0] ?? null),
    };
    for (const step of ['where', 'andWhere', 'orderBy', 'addOrderBy']) {
      qb[step] = (_sql: string, params?: object) => {
        if (params && typeof params === 'object')
          wanted = { ...wanted, ...params };
        return qb;
      };
    }
    return {
      createQueryBuilder: () => qb,
      create: (row: any) => row,
      save: async (row: any) => {
        row.id ??= `${name}-${rows[name].length + 1}`;
        rows[name].push(row);
        return row;
      },
      find: async () => rows[name],
      findOne: async () => rows[name][0] ?? null,
    };
  };
  const manager = {
    query: jest.fn(),
    getRepository: (entity: { name: string }) => repo(entity.name),
  } as unknown as EntityManager;
  return { manager, rows };
}

const jars = (over: Partial<QuoteLineItem> = {}): QuoteLineItem => ({
  id: 'jars',
  type: 'product',
  description: 'Glass jar 250 ml',
  quantity: 10000,
  uom: 'Pieces',
  leadTimeDays: 30,
  quickCost: {
    materials: [],
    hours: [],
    boughtIn: [],
    overheadPct: 0,
    costedForQuantity: 1,
    trade: {
      supplierId: GLASS,
      currency: 'USD',
      unitPrice: 0.42,
      minimumOrder: 5000,
    },
  },
  ...over,
});

describe('stock items for goods bought and resold', () => {
  it('makes the stock item in the books’ currency and keeps the supplier’s own price', async () => {
    const { manager, rows } = world();
    const stock = await stockItemsForLines(manager, tenantId, [jars()]);
    expect(rows.Material).toEqual([
      expect.objectContaining({
        name: 'Glass jar 250 ml',
        uom: 'EACH',
        costPerUom: 1.5424,
      }),
    ]);
    expect(stock.get('jars')).toBe('Material-1');
    expect(rows.SupplierMaterial).toEqual([
      expect.objectContaining({
        supplierId: GLASS,
        unitCost: 0.42,
        minOrderQty: 5000,
        leadTimeDays: 30,
        isPreferred: true,
      }),
    ]);
  });

  it('uses the one it has the next time, whatever the capitals, and leaves its prices alone', async () => {
    const { manager, rows } = world({
      materials: [{ id: 'jar', name: 'GLASS JAR 250 ml', uom: 'EACH' }],
      prices: [{ supplierId: GLASS, unitCost: 0.4, isPreferred: true }],
    });
    const stock = await stockItemsForLines(manager, tenantId, [jars()]);
    expect(stock.get('jars')).toBe('jar');
    expect(rows.Material).toHaveLength(1);
    expect(rows.SupplierMaterial).toHaveLength(1);
  });

  it('takes a product from the list only when it is kept in stock', async () => {
    const item = { ...jars(), quickCost: null, catalogItemId: ITEM };
    const kept = world({ items: [{ id: ITEM, stockMaterialId: 'shelf' }] });
    expect(
      (await stockItemsForLines(kept.manager, tenantId, [item])).get('jars'),
    ).toBe('shelf');
    const not = world({ items: [{ id: ITEM, stockMaterialId: null }] });
    expect((await stockItemsForLines(not.manager, tenantId, [item])).size).toBe(
      0,
    );
  });

  it('gives a line the shop makes no stock item', async () => {
    const { manager, rows } = world();
    const made = jars({ quickCost: null, templateId: 't', sku: 'paper-bag' });
    expect((await stockItemsForLines(manager, tenantId, [made])).size).toBe(0);
    expect(rows.Material).toHaveLength(0);
  });

  it('keeps two long names apart that differ only at the end', async () => {
    const { manager } = world();
    const long = 'Paper carrier bag, '.repeat(12);
    const make = (end: string) =>
      stockItemFor(manager, tenantId, {
        name: long + end,
        uom: 'EACH',
        unitCost: 1,
      });
    const [a, b] = [await make('red'), await make('blue')];
    expect(a.name).not.toBe(b.name);
    expect(Math.max(a.name.length, b.name.length)).toBeLessThanOrEqual(160);
    expect((await make('red')).id).toBe(a.id);
  });
});
