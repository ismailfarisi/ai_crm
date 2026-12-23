import { BadRequestException } from '@nestjs/common';
import { carryLandedCost } from './landed-cost';

const tenantId = '11111111-1111-1111-1111-111111111111';

/**
 * A purchase order for foil and ribbon from abroad, received at the main
 * store; 1,000 m of foil came in, 600 m has since gone to jobs.
 */
function setup(over: { foilOnHand?: number; noStock?: boolean } = {}) {
  const order = {
    id: 'po-1',
    tenantId,
    poNumber: 'PO-2026-0007',
    deletedAt: null,
    lines: [
      {
        id: 'pol-foil',
        materialId: 'mat-foil',
        qtyReceived: 1000,
        receivedValueBase: 1800, // 1,000 m at 1.80
      },
      {
        id: 'pol-ribbon',
        materialId: 'mat-ribbon',
        qtyReceived: 500,
        receivedValueBase: 600, // 500 m at 1.20
      },
      // A free-text line carries no stock and takes no share.
      {
        id: 'pol-fee',
        materialId: null,
        qtyReceived: 1,
        receivedValueBase: 50,
      },
    ],
  };
  const receipts = [
    {
      id: 'grn-1',
      tenantId,
      purchaseOrderId: 'po-1',
      locationId: 'loc-main',
      lines: [
        {
          purchaseOrderLineId: 'pol-foil',
          qtyReceived: 1000,
          stockMovementId: 'm1',
        },
        {
          purchaseOrderLineId: 'pol-ribbon',
          qtyReceived: 500,
          stockMovementId: 'm2',
        },
      ],
    },
  ];
  const stock: any[] = over.noStock
    ? []
    : [
        {
          id: 's-foil',
          materialId: 'mat-foil',
          locationId: 'loc-main',
          qtyOnHand: over.foilOnHand ?? 400,
          avgUnitCost: 1.8,
        },
        {
          id: 's-ribbon',
          materialId: 'mat-ribbon',
          locationId: 'loc-main',
          qtyOnHand: 500,
          avgUnitCost: 1.2,
        },
      ];
  const movements: any[] = [];
  const locks: string[] = [];

  const manager: any = {
    getRepository: (entity: any) => {
      switch (entity.name) {
        case 'PurchaseOrder':
          return {
            findOne: async ({ where }: any) =>
              where.id === order.id && where.tenantId === tenantId
                ? order
                : null,
          };
        case 'GoodsReceipt':
          return { find: async () => receipts };
        case 'StockLocation':
          return { findOne: async () => ({ id: 'loc-main', isDefault: true }) };
        case 'StockItem':
          return {
            createQueryBuilder: () => {
              const p: Record<string, unknown> = {};
              const b: any = {
                setLock: () => b,
                where: (_: string, v: any) => (Object.assign(p, v), b),
                andWhere: (_: string, v: any) => (Object.assign(p, v), b),
                getOne: async () => {
                  locks.push(String(p.materialId));
                  return (
                    stock.find(
                      (s) =>
                        s.materialId === p.materialId &&
                        s.locationId === p.locationId,
                    ) ?? null
                  );
                },
              };
              return b;
            },
            save: async (row: any) => row,
          };
        case 'StockMovement':
          return {
            create: (row: any) => row,
            save: async (row: any) => (movements.push(row), row),
          };
        default:
          throw new Error(`unexpected repository ${entity.name}`);
      }
    },
  };
  return { manager, stock, movements, locks };
}

const params = {
  tenantId,
  purchaseOrderId: 'po-1',
  billId: 'bill-9',
  billNumber: 'BILL-2026-0009',
  actorId: 'u1',
};

describe('carryLandedCost', () => {
  it('spreads duty by received value and revalues what is still on the shelf', async () => {
    const { manager, stock, movements } = setup();
    // 240 of duty and freight: 180 for the foil (1,800 of 2,400), 60 for the ribbon.
    const result = await carryLandedCost(manager, {
      ...params,
      amountBase: 240,
    });

    // Foil: 400 of 1,000 left, so 72 stays in stock (0.18 a metre) and 108
    // belongs to foil already used. Ribbon: all on hand, 60 over 500 m.
    expect(stock[0].avgUnitCost).toBe(1.98);
    expect(stock[1].avgUnitCost).toBe(1.32);
    expect(result).toEqual({
      poNumber: 'PO-2026-0007',
      toStock: 132,
      toCostOfSales: 108,
    });
    expect(result.toStock + result.toCostOfSales).toBe(240);

    expect(movements).toHaveLength(2);
    expect(movements[0]).toMatchObject({
      type: 'REVALUATION',
      qtyDelta: 0,
      unitCost: 0.18,
      avgUnitCostAfter: 1.98,
      qtyOnHandAfter: 400,
      referenceType: 'SUPPLIER_BILL',
      referenceId: 'bill-9',
    });
    expect(movements[0].note).toBe(
      'Landed cost from BILL-2026-0009 on PO-2026-0007',
    );
  });

  it('locks stock in material order', async () => {
    const { manager, locks } = setup();
    await carryLandedCost(manager, { ...params, amountBase: 240 });
    expect(locks).toEqual(['mat-foil', 'mat-ribbon']);
  });

  it('expenses it all when the goods have all been used', async () => {
    const { manager, stock, movements } = setup({ foilOnHand: 0 });
    const result = await carryLandedCost(manager, {
      ...params,
      amountBase: 180 * (2400 / 1800),
    });
    expect(stock[0].avgUnitCost).toBe(1.8);
    expect(movements.map((m) => m.materialId)).toEqual(['mat-ribbon']);
    expect(result.toStock + result.toCostOfSales).toBe(240);
    expect(result.toCostOfSales).toBe(180);
  });

  it('expenses it when there is no stock row to carry it', async () => {
    const { manager, movements } = setup({ noStock: true });
    const result = await carryLandedCost(manager, {
      ...params,
      amountBase: 100,
    });
    expect(result).toMatchObject({ toStock: 0, toCostOfSales: 100 });
    expect(movements).toHaveLength(0);
  });

  it('refuses an order with nothing received', async () => {
    const { manager } = setup();
    const order = await manager
      .getRepository({ name: 'PurchaseOrder' })
      .findOne({
        where: { id: 'po-1', tenantId },
      });
    order.lines.forEach((l: any) => {
      l.qtyReceived = 0;
      l.receivedValueBase = 0;
    });
    await expect(
      carryLandedCost(manager, { ...params, amountBase: 100 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
