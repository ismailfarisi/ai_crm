import { BadRequestException, NotFoundException } from '@nestjs/common';
import { InventoryService } from './inventory.service';

const tenantId = '11111111-1111-1111-1111-111111111111';
const actorId = 'user-1';
const locationId = 'loc-1';

interface Seed {
  orderStatus?: string;
  orderLines?: any[];
  stock?: any[];
  materials?: any[];
  tolerance?: number;
}

function makeService(seed: Seed = {}) {
  const order: any = {
    id: 'po-1',
    tenantId,
    poNumber: 'PO-2026-0001',
    supplierName: 'Papertree Ltd',
    status: seed.orderStatus ?? 'SENT',
    deletedAt: null,
  };

  const orderLines: any[] = seed.orderLines ?? [
    {
      id: 'pol-1',
      tenantId,
      purchaseOrderId: 'po-1',
      materialId: 'mat-1',
      description: '350gsm board SRA2',
      qtyOrdered: 500,
      qtyReceived: 0,
      uom: 'SHEET',
      unitCost: 0.42,
    },
  ];

  const stock: any[] = seed.stock ?? [];
  const movements: any[] = [];
  let sequenceValue = 0;
  const journals: any[] = [];
  const receipts: any[] = [];
  const locations: any[] = [
    {
      id: locationId,
      tenantId,
      name: 'Main store',
      isDefault: true,
      deletedAt: null,
    },
  ];

  // Every lock taken, in order, so tests can check what was locked and when.
  const lockLog: string[] = [];
  // What a plain (unlocked) read sees: the order and its lines as they were
  // when the test began. Locked reads see the live rows. A service that
  // validates against a plain read is validating against stale data.
  const stale: Record<string, any[]> = {
    PurchaseOrder: [{ ...order }],
    PurchaseOrderLine: orderLines.map((l) => ({ ...l })),
  };

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' ? row[k] == null : row[k] === v,
    );

  const repos = new Map<string, any>();
  const repoFor = (entity: any) => {
    const name = entity?.name ?? entity;
    if (repos.has(name)) return repos.get(name);
    const store =
      {
        PurchaseOrder: [order],
        PurchaseOrderLine: orderLines,
        StockItem: stock,
        Material: seed.materials ?? [],
        StockMovement: movements,
        StockLocation: locations,
        GoodsReceipt: receipts,
        GoodsReceiptLine: [],
        JournalEntry: journals,
        PurchasePolicyEntity:
          seed.tolerance == null
            ? []
            : [{ tenantId, varianceTolerancePct: seed.tolerance }],
      }[name as string] ?? [];
    const plain = () => stale[name as string] ?? store;

    const repo = {
      findOne: jest.fn(
        async ({ where }: any) =>
          plain().find((row) => matches(row, where)) ?? null,
      ),
      find: jest.fn(async ({ where }: any = {}) =>
        where ? plain().filter((row) => matches(row, where)) : plain(),
      ),
      create: jest.fn((dto: any) => ({
        id: `${String(name).toLowerCase()}-${store.length + 1}`,
        ...dto,
      })),
      save: jest.fn(async (row: any) => {
        const arr = store;
        const idx = arr.findIndex((x) => x.id === row.id);
        if (idx >= 0) arr[idx] = Object.assign(arr[idx], row);
        else arr.push(row);
        return row;
      }),
      update: jest.fn(async (where: any, patch: any) => {
        const rows = store.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, patch));
        return { affected: rows.length };
      }),
      // Parameters are named after the entity's properties, which is what
      // lets this filter on them.
      createQueryBuilder: jest.fn(() => {
        const params: Record<string, unknown> = {};
        let locked = false;
        let orderKey: string | null = null;
        const b: any = {
          setLock: () => {
            locked = true;
            return b;
          },
          where: (_c: string, p?: Record<string, unknown>) => {
            Object.assign(params, p ?? {});
            return b;
          },
          andWhere: (_c: string, p?: Record<string, unknown>) => {
            Object.assign(params, p ?? {});
            return b;
          },
          orderBy: (key: string) => {
            orderKey = key.split('.')[1];
            return b;
          },
          getMany: async () => {
            const rows = store.filter((row) => matches(row, params));
            if (orderKey) {
              const k = orderKey;
              rows.sort((a, z) => String(a[k]).localeCompare(String(z[k])));
            }
            if (locked) {
              for (const row of rows) {
                lockLog.push(`${name}:${row.materialId ?? row.id}`);
              }
            }
            return rows;
          },
          getOne: async () => (await b.getMany())[0] ?? null,
        };
        return b;
      }),
    };
    repos.set(name, repo);
    return repo;
  };

  const manager: any = {
    getRepository: jest.fn(repoFor),
    query: jest.fn(async (sql: string, params: any[]) => {
      // The on-order upsert row-locks the stock row it touches.
      if (sql.includes('"qty_on_order" +')) {
        lockLog.push(`OnOrder:${params[1]}`);
      }
      // Emulate the upsert that guarantees a row exists to lock.
      if (sql.includes('INSERT INTO "stock_items"')) {
        const [t, materialId, locId] = params;
        if (
          !stock.some(
            (s) => s.materialId === materialId && s.locationId === locId,
          )
        ) {
          stock.push({
            id: `stock-${stock.length + 1}`,
            tenantId: t,
            materialId,
            locationId: locId,
            qtyOnHand: 0,
            qtyReserved: 0,
            qtyOnOrder: 0,
            avgUnitCost: 0,
            reorderPoint: null,
            reorderQty: null,
          });
        }
      }
      // `allocateNextSequenceValue` expects a row back from its upsert.
      if (sql.includes('tenant_sequences')) {
        sequenceValue += 1;
        return [{ current_value: sequenceValue }];
      }
      return [];
    }),
  };

  const dataSource: any = {
    manager,
    transaction: jest.fn(async (cb: any) => cb(manager)),
  };

  const ledger = {
    provisionChartOfAccounts: jest.fn(async () => []),
    resolveLines: jest.fn(async (_t: string, lines: any[]) =>
      lines.map((l) => ({
        ledgerAccountId: `ledger-${l.role}`,
        ledgerAccountCode:
          {
            INVENTORY: '1200',
            GRNI: '1250',
            COGS: '5000',
            OPENING_BALANCE_EQUITY: '3100',
          }[l.role as string] ?? '6000',
        financeAccountId: null,
        ...l,
      })),
    ),
  };

  const service = new InventoryService(
    repoFor('StockItem') as any,
    repoFor('StockMovement') as any,
    repoFor('StockLocation') as any,
    repoFor('GoodsReceipt') as any,
    repoFor('PurchaseOrder') as any,
    repoFor('PurchasePolicyEntity') as any,
    ledger as any,
    dataSource,
    {
      notifyHolders: jest.fn(async () => 0),
      resolve: jest.fn(async () => undefined),
    } as any,
  );

  return {
    service,
    order,
    orderLines,
    stock,
    movements,
    journals,
    ledger,
    lockLog,
    manager,
  };
}

describe('InventoryService.receive', () => {
  it('moves stock, values it, and posts Dr Inventory / Cr GRNI', async () => {
    const { service, stock, movements, journals } = makeService();

    const receipt = await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 500 }],
    });

    expect(receipt.receiptNumber).toMatch(/^GRN-\d{4}-\d+$/);
    expect(stock[0].qtyOnHand).toBe(500);
    expect(stock[0].avgUnitCost).toBe(0.42);
    expect(movements[0].type).toBe('RECEIPT');
    expect(movements[0].qtyDelta).toBe(500);

    const entry = journals[0];
    expect(entry.referenceType).toBe('STOCK');
    expect(entry.totalAmount).toBe(210);
    expect(entry.lines.map((l: any) => l.ledgerAccountCode)).toEqual([
      '1200',
      '1250',
    ]);
    expect(entry.lines[0].debit).toBe(210);
    expect(entry.lines[1].credit).toBe(210);
  });

  it('blends the average across two receipts at different prices', async () => {
    const { service, stock } = makeService({
      orderLines: [
        {
          id: 'pol-1',
          tenantId,
          purchaseOrderId: 'po-1',
          materialId: 'mat-1',
          description: 'Board',
          qtyOrdered: 400,
          qtyReceived: 0,
          uom: 'SHEET',
          unitCost: 1,
        },
      ],
    });

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 100 }],
    });
    expect(stock[0].avgUnitCost).toBe(1);

    // Second delivery at a different price on the same line.
    const { service: s2, stock: stock2 } = makeService({
      stock: [
        {
          id: 'stock-1',
          tenantId,
          materialId: 'mat-1',
          locationId,
          qtyOnHand: 100,
          qtyReserved: 0,
          qtyOnOrder: 0,
          avgUnitCost: 1,
          reorderPoint: null,
          reorderQty: null,
        },
      ],
      orderLines: [
        {
          id: 'pol-1',
          tenantId,
          purchaseOrderId: 'po-1',
          materialId: 'mat-1',
          description: 'Board',
          qtyOrdered: 400,
          qtyReceived: 100,
          uom: 'SHEET',
          unitCost: 2,
        },
      ],
    });

    await s2.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 300 }],
    });

    // 100 @ 1.00 + 300 @ 2.00 = 1.75, not the 1.50 midpoint.
    expect(stock2[0].qtyOnHand).toBe(400);
    expect(stock2[0].avgUnitCost).toBe(1.75);
  });

  it('credits GRNI with exactly qty × ordered price, not the rounded stock-value change', async () => {
    // Reproduces staging: 1000 @ 0.30 onto 1050 already on hand at 0.5057.
    // The change in qty × a four-place average came to 299.91, stranding 0.09
    // in GRNI that no bill could ever clear.
    const { service, journals } = makeService({
      stock: [
        {
          id: 'stock-1',
          tenantId,
          materialId: 'mat-1',
          locationId,
          qtyOnHand: 1050,
          qtyReserved: 0,
          qtyOnOrder: 0,
          avgUnitCost: 0.5057,
          reorderPoint: null,
          reorderQty: null,
        },
      ],
      orderLines: [
        {
          id: 'pol-1',
          tenantId,
          purchaseOrderId: 'po-1',
          materialId: 'mat-1',
          description: 'Board',
          qtyOrdered: 1000,
          qtyReceived: 0,
          uom: 'SHEET',
          unitCost: 0.3,
        },
      ],
    });

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 1000 }],
    });

    const grni = journals[0].lines.find((l: any) => l.role === 'GRNI');
    expect(grni.credit).toBe(300);
    expect(journals[0].totalAmount).toBe(300);
  });

  it('moves the order to PARTIALLY_RECEIVED on a short delivery', async () => {
    const { service, order } = makeService();

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 200 }],
    });

    expect(order.status).toBe('PARTIALLY_RECEIVED');
  });

  it('moves the order to RECEIVED when every line is complete', async () => {
    const { service, order } = makeService();

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 500 }],
    });

    expect(order.status).toBe('RECEIVED');
  });

  it('refuses an over-delivery when the tolerance is set to zero', async () => {
    const { service } = makeService({ tolerance: 0 });

    await expect(
      service.receive(tenantId, 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 501 }],
      }),
    ).rejects.toThrow(/exceeds the 500 still outstanding/);
  });

  it('accepts an over-delivery inside the tenant tolerance', async () => {
    // Suppliers routinely send a little over; without a tolerance every one of
    // those would need an order amendment before the goods could be booked in.
    const { service, stock } = makeService({ tolerance: 0.05 });

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 525 }],
    });

    expect(stock[0].qtyOnHand).toBe(525);
  });

  // getPolicy reports DEFAULT_PURCHASE_POLICY (5%) when nothing is
  // configured; receiving used to apply 0% in that case.
  it('applies the default tolerance when no purchase policy is configured', async () => {
    const { service, stock } = makeService();

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 525 }],
    });
    expect(stock[0].qtyOnHand).toBe(525);

    const { service: again } = makeService();
    await expect(
      again.receive(tenantId, 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 526 }],
      }),
    ).rejects.toThrow(/exceeds the 500 still outstanding/);
  });

  // The extra 25 was never on order; taking it off on-order ate into the
  // quantity other purchase orders still have coming for the same material.
  it('takes only what was outstanding off on-order when over-receiving', async () => {
    const { service, manager } = makeService({ tolerance: 0.05 });
    const onOrder = () =>
      (manager.query as jest.Mock).mock.calls
        .filter(([sql]) => String(sql).includes('"qty_on_order" +'))
        .map(([, params]) => params[3]);

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 300 }],
    });
    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 225 }],
    });

    expect(onOrder()).toEqual([-300, -200]);
  });

  it('refuses to receive against a draft order', async () => {
    // Booking in stock nobody authorised buying is how a shop ends up owning
    // something it never agreed to pay for.
    const { service } = makeService({ orderStatus: 'DRAFT' });

    await expect(
      service.receive(tenantId, 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 10 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a line that is not on the order', async () => {
    const { service } = makeService();

    await expect(
      service.receive(tenantId, 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-nope', qtyReceived: 10 }],
      }),
    ).rejects.toThrow(/is not on PO-2026-0001/);
  });

  it('will not touch another tenant’s order', async () => {
    const { service } = makeService();

    await expect(
      service.receive('22222222-2222-2222-2222-222222222222', 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 10 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('records a free-text line without moving stock', async () => {
    // A delivery charge has nothing to put on a shelf, but it is still
    // received and still owed for.
    const { service, stock, journals } = makeService({
      orderLines: [
        {
          id: 'pol-1',
          tenantId,
          purchaseOrderId: 'po-1',
          materialId: null,
          description: 'Delivery charge',
          qtyOrdered: 1,
          qtyReceived: 0,
          uom: 'EACH',
          unitCost: 25,
        },
      ],
    });

    await service.receive(tenantId, 'po-1', actorId, {
      lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 1 }],
    });

    expect(stock).toHaveLength(0);
    expect(journals[0].totalAmount).toBe(25);
  });

  describe('concurrent receipts', () => {
    const twoMaterials = () => [
      {
        id: 'pol-a',
        tenantId,
        purchaseOrderId: 'po-1',
        materialId: 'mat-2',
        description: 'Board',
        qtyOrdered: 100,
        qtyReceived: 0,
        uom: 'SHEET',
        unitCost: 1,
        receivedValueBase: 0,
      },
      {
        id: 'pol-b',
        tenantId,
        purchaseOrderId: 'po-1',
        materialId: 'mat-1',
        description: 'Magnets',
        qtyOrdered: 100,
        qtyReceived: 0,
        uom: 'EACH',
        unitCost: 1,
        receivedValueBase: 0,
      },
    ];

    it('checks tolerance against the locked line, not a stale read', async () => {
      // Another receipt committed 400 of the 500 after this request started:
      // only a locked read sees it. Against the stale 0, a further 200 would
      // pass and the order would be received 600 of 500 - double stock and
      // a double GRNI credit.
      const { service, orderLines, stock } = makeService();
      orderLines[0].qtyReceived = 400;

      await expect(
        service.receive(tenantId, 'po-1', actorId, {
          lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 200 }],
        }),
      ).rejects.toThrow(/exceeds the 100 still outstanding/);
      expect(stock).toHaveLength(0);
    });

    it('adds to the received quantity and value as they stand under the lock', async () => {
      const { service, orderLines } = makeService();
      orderLines[0].qtyReceived = 400;
      orderLines[0].receivedValueBase = 168;

      await service.receive(tenantId, 'po-1', actorId, {
        lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 100 }],
      });

      expect(orderLines[0].qtyReceived).toBe(500);
      expect(orderLines[0].receivedValueBase).toBe(210);
    });

    it('refuses an order cancelled since the request started', async () => {
      const { service, order, stock } = makeService();
      order.status = 'CANCELLED';

      await expect(
        service.receive(tenantId, 'po-1', actorId, {
          lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 10 }],
        }),
      ).rejects.toThrow(/cancelled and cannot receive/);
      expect(stock).toHaveLength(0);
    });

    it('refuses an order already closed', async () => {
      const { service } = makeService({ orderStatus: 'RECEIVED' });

      await expect(
        service.receive(tenantId, 'po-1', actorId, {
          lines: [{ purchaseOrderLineId: 'pol-1', qtyReceived: 10 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('locks the order, then its lines, then stock in material order', async () => {
      // One order everywhere - PO, lines by id, stock by material - is what
      // stops two receipts, or a receipt and an approval, deadlocking.
      const { service, lockLog } = makeService({ orderLines: twoMaterials() });

      await service.receive(tenantId, 'po-1', actorId, {
        lines: [
          { purchaseOrderLineId: 'pol-a', qtyReceived: 10 },
          { purchaseOrderLineId: 'pol-b', qtyReceived: 10 },
        ],
      });

      expect(lockLog).toEqual([
        'PurchaseOrder:po-1',
        'PurchaseOrderLine:mat-2',
        'PurchaseOrderLine:mat-1',
        'StockItem:mat-1',
        'StockItem:mat-2',
        'OnOrder:mat-1',
        'OnOrder:mat-2',
      ]);
    });
  });
});

describe('InventoryService.adjustOnOrder', () => {
  it('touches stock rows in material order whatever order it is given', async () => {
    const { service, lockLog } = makeService();

    await service.adjustOnOrder(tenantId, [
      { materialId: 'mat-3', qty: 1 },
      { materialId: 'mat-1', qty: 1 },
      { materialId: 'mat-2', qty: 1 },
    ]);

    expect(lockLog).toEqual([
      'OnOrder:mat-1',
      'OnOrder:mat-2',
      'OnOrder:mat-3',
    ]);
  });
});

describe('InventoryService.adjust', () => {
  const withStock = () => ({
    stock: [
      {
        id: 'stock-1',
        tenantId,
        materialId: 'mat-1',
        locationId,
        qtyOnHand: 100,
        qtyReserved: 0,
        qtyOnOrder: 0,
        avgUnitCost: 2,
        reorderPoint: null,
        reorderQty: null,
      },
    ],
  });

  it('writes stock off and posts the loss to cost of sales', async () => {
    const { service, stock, journals } = makeService(withStock());

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: -10,
      note: 'Water damage',
    });

    expect(stock[0].qtyOnHand).toBe(90);
    expect(journals[0].lines[0].ledgerAccountCode).toBe('5000');
    expect(journals[0].totalAmount).toBe(20);
  });

  it('requires a reason', async () => {
    const { service } = makeService(withStock());

    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        qtyDelta: -5,
        note: '  ',
      }),
    ).rejects.toThrow(/reason/i);
  });

  it('refuses an adjustment of zero', async () => {
    const { service } = makeService(withStock());

    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        qtyDelta: 0,
        note: 'x',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records the adjustment as a movement, never an edit', async () => {
    const { service, movements } = makeService(withStock());

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: -10,
      note: 'Stock count',
    });

    expect(movements).toHaveLength(1);
    expect(movements[0].type).toBe('ADJUSTMENT');
    expect(movements[0].note).toBe('Stock count');
    expect(movements[0].actorId).toBe(actorId);
  });
});

describe('InventoryService.adjust: what stock coming back is worth', () => {
  const position = (over: Record<string, unknown> = {}) => ({
    id: 'stock-1',
    tenantId,
    materialId: 'mat-1',
    locationId,
    qtyOnHand: 160,
    qtyReserved: 0,
    qtyOnOrder: 0,
    avgUnitCost: 10.25,
    reorderPoint: null,
    reorderQty: null,
    ...over,
  });
  /** Debit and credit per account code, summed over every journal posted. */
  const byCode = (journals: any[]) => {
    const totals: Record<string, { debit: number; credit: number }> = {};
    for (const line of journals.flatMap((j) => j.lines)) {
      const t = (totals[line.ledgerAccountCode] ??= { debit: 0, credit: 0 });
      t.debit += line.debit;
      t.credit += line.credit;
    }
    return totals;
  };
  const isWholeFils = (n: number) =>
    Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;

  it('values a recount upwards at the standing average, leaving the average alone', async () => {
    const { service, stock, movements, journals } = makeService({
      stock: [position()],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 5,
      note: 'Recount: five more on the top shelf',
    });

    // 165 at 10.25 is 1,691.25: the five came back worth 51.25, not nothing.
    expect(stock[0].qtyOnHand).toBe(165);
    expect(stock[0].avgUnitCost).toBe(10.25);
    expect(movements[0].unitCost).toBe(10.25);
    expect(movements[0].avgUnitCostAfter).toBe(10.25);
    expect(journals).toHaveLength(1);
    expect(journals[0].totalAmount).toBe(51.25);
    expect(byCode(journals)).toEqual({
      '1200': { debit: 51.25, credit: 0 },
      '5000': { debit: 0, credit: 51.25 },
    });
  });

  it('puts back exactly what the same write-off took out', async () => {
    const { service, stock, journals } = makeService({ stock: [position()] });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: -10,
      note: 'Damaged',
    });
    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 10,
      note: 'Found: not damaged after all',
    });

    expect(stock[0].qtyOnHand).toBe(160);
    expect(stock[0].avgUnitCost).toBe(10.25);
    expect(byCode(journals)).toEqual({
      '1200': { debit: 102.5, credit: 102.5 },
      '5000': { debit: 102.5, credit: 102.5 },
    });
  });

  it('refuses a unit cost on a correction rather than guessing it is an opening count', async () => {
    const { service, movements } = makeService({ stock: [position()] });

    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        qtyDelta: 5,
        unitCost: 12,
        note: 'Recount',
      }),
    ).rejects.toThrow(/only given for an opening count/i);
    expect(movements).toHaveLength(0);
  });

  it('with nothing on hand, uses the last average the position held', async () => {
    const { service, stock, movements, journals } = makeService({
      stock: [position({ qtyOnHand: 0, avgUnitCost: 10.25 })],
      materials: [{ id: 'mat-1', tenantId, costPerUom: 99 }],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 4,
      note: 'Found behind the guillotine',
    });

    expect(stock[0].avgUnitCost).toBe(10.25);
    expect(movements[0].unitCost).toBe(10.25);
    expect(journals[0].totalAmount).toBe(41);
  });

  it('with no stock and no average ever, uses the material’s catalog cost', async () => {
    const { service, stock, movements, journals } = makeService({
      materials: [{ id: 'mat-1', tenantId, costPerUom: 3.5 }],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 20,
      note: 'Found on the mezzanine',
    });

    expect(stock[0].qtyOnHand).toBe(20);
    expect(stock[0].avgUnitCost).toBe(3.5);
    expect(movements[0].unitCost).toBe(3.5);
    expect(byCode(journals)).toEqual({
      '1200': { debit: 70, credit: 0 },
      '5000': { debit: 0, credit: 70 },
    });
  });

  it('with no cost on record anywhere, adds the stock at zero and posts nothing', async () => {
    const { service, stock, journals } = makeService({
      materials: [{ id: 'mat-1', tenantId, costPerUom: 0 }],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 20,
      note: 'Found',
    });

    expect(stock[0].qtyOnHand).toBe(20);
    expect(stock[0].avgUnitCost).toBe(0);
    expect(journals).toHaveLength(0);
  });

  it('brings a negative balance back up at the average it went down at', async () => {
    const { service, stock, journals } = makeService({
      stock: [position({ qtyOnHand: -10, avgUnitCost: 10 })],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 15,
      note: 'Recount',
    });

    // From -100 of value to +50: the 15 units are worth 150.
    expect(stock[0].qtyOnHand).toBe(5);
    expect(stock[0].avgUnitCost).toBe(10);
    expect(byCode(journals)).toEqual({
      '1200': { debit: 150, credit: 0 },
      '5000': { debit: 0, credit: 150 },
    });
  });

  it('posts whole fils only, and nothing at all for a value under a fil', async () => {
    const { service, journals } = makeService({
      stock: [position({ qtyOnHand: 7, avgUnitCost: 0.3333 })],
    });

    // 0.01 of a unit at 0.3333 is worth 0.0033: under a fil.
    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: 0.01,
      note: 'Offcut',
    });
    expect(journals).toHaveLength(0);

    // 3 at 0.3333 is 0.9999, which the ledger holds as 1.00.
    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      qtyDelta: -3,
      note: 'Scrapped',
    });
    expect(journals).toHaveLength(1);
    expect(journals[0].totalAmount).toBe(1);
    for (const line of journals[0].lines) {
      expect(isWholeFils(line.debit)).toBe(true);
      expect(isWholeFils(line.credit)).toBe(true);
    }
  });
});

describe('InventoryService.adjust: opening stock', () => {
  it('credits opening balance equity, not cost of sales', async () => {
    const { service, stock, movements, journals, ledger } = makeService();

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      kind: 'OPENING',
      qtyDelta: 20,
      unitCost: 12,
      note: 'Opening stock count',
    });

    expect(stock[0].qtyOnHand).toBe(20);
    expect(stock[0].avgUnitCost).toBe(12);
    expect(movements[0].unitCost).toBe(12);
    expect(ledger.provisionChartOfAccounts).toHaveBeenCalled();
    expect(journals).toHaveLength(1);
    expect(journals[0].entryNumber).toMatch(/^JE-OS-/);
    expect(journals[0].totalAmount).toBe(240);
    expect(
      journals[0].lines.map((l: any) => [
        l.ledgerAccountCode,
        l.debit,
        l.credit,
      ]),
    ).toEqual([
      ['1200', 240, 0],
      ['3100', 0, 240],
    ]);
  });

  it('blends into stock already held, and still credits equity', async () => {
    const { service, stock, journals } = makeService({
      stock: [
        {
          id: 'stock-1',
          tenantId,
          materialId: 'mat-1',
          locationId,
          qtyOnHand: 100,
          qtyReserved: 0,
          qtyOnOrder: 0,
          avgUnitCost: 2,
          reorderPoint: null,
          reorderQty: null,
        },
      ],
    });

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      kind: 'OPENING',
      qtyDelta: 100,
      unitCost: 4,
      note: 'Opening stock count',
    });

    expect(stock[0].qtyOnHand).toBe(200);
    expect(stock[0].avgUnitCost).toBe(3);
    expect(journals[0].lines[1].ledgerAccountCode).toBe('3100');
    expect(journals[0].totalAmount).toBe(400);
  });

  it('needs a unit cost and a quantity above zero', async () => {
    const { service, movements } = makeService();

    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        kind: 'OPENING',
        qtyDelta: 20,
        note: 'Opening stock count',
      }),
    ).rejects.toThrow(/cost of a unit/i);
    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        kind: 'OPENING',
        qtyDelta: -20,
        unitCost: 12,
        note: 'Opening stock count',
      }),
    ).rejects.toThrow(/adds stock/i);
    expect(movements).toHaveLength(0);
  });

  it('is refused on top of a negative balance', async () => {
    const { service, movements, journals } = makeService({
      stock: [
        {
          id: 'stock-1',
          tenantId,
          materialId: 'mat-1',
          locationId,
          qtyOnHand: -10,
          qtyReserved: 0,
          qtyOnOrder: 0,
          avgUnitCost: 10,
          reorderPoint: null,
          reorderQty: null,
        },
      ],
    });

    await expect(
      service.adjust(tenantId, actorId, {
        materialId: 'mat-1',
        kind: 'OPENING',
        qtyDelta: 30,
        unitCost: 12,
        note: 'Opening stock count',
      }),
    ).rejects.toThrow(/correct the count first/i);
    expect(movements).toHaveLength(0);
    expect(journals).toHaveLength(0);
  });

  it('entered at zero cost posts nothing', async () => {
    const { service, stock, journals } = makeService();

    await service.adjust(tenantId, actorId, {
      materialId: 'mat-1',
      kind: 'OPENING',
      qtyDelta: 20,
      unitCost: 0,
      note: 'Free samples held at go-live',
    });

    expect(stock[0].qtyOnHand).toBe(20);
    expect(journals).toHaveLength(0);
  });
});

describe('InventoryService.moveForWorkOrder', () => {
  const stocked = () =>
    makeService({
      stock: [
        {
          id: 'stock-1',
          tenantId,
          materialId: 'mat-1',
          locationId,
          qtyOnHand: 100,
          qtyReserved: 0,
          qtyOnOrder: 0,
          avgUnitCost: 0.5,
          reorderPoint: null,
          reorderQty: null,
        },
      ],
    });

  it('takes an issue OUT of stock at the moving average, leaving the average alone', async () => {
    // The case staging caught: an issue was booked as a zero-cost receipt,
    // which raised stock and dragged the average down.
    const { service, stock, movements } = stocked();
    const manager = (service as any).dataSource.manager;

    const { value } = await service.moveForWorkOrder(manager, {
      tenantId,
      materialId: 'mat-1',
      qty: 30,
      workOrderId: 'wo-1',
      workOrderNumber: 'WO-2026-0001',
      actorId,
    });

    expect(stock[0].qtyOnHand).toBe(70);
    expect(stock[0].avgUnitCost).toBe(0.5);
    expect(movements[0]).toEqual(
      expect.objectContaining({
        type: 'ISSUE',
        qtyDelta: -30,
        referenceType: 'WORK_ORDER',
      }),
    );
    expect(value).toBe(15);
  });

  it('puts a return back INTO stock at the price the job was charged', async () => {
    const { service, stock, movements } = stocked();
    const manager = (service as any).dataSource.manager;

    const { value } = await service.moveForWorkOrder(manager, {
      tenantId,
      materialId: 'mat-1',
      qty: -10,
      workOrderId: 'wo-1',
      workOrderNumber: 'WO-2026-0001',
      actorId,
      returnUnitCost: 0.5,
    });

    expect(stock[0].qtyOnHand).toBe(110);
    expect(stock[0].avgUnitCost).toBe(0.5);
    expect(movements[0]).toEqual(
      expect.objectContaining({ type: 'RETURN', qtyDelta: 10 }),
    );
    expect(value).toBe(5);
  });

  // The check used to read on-hand without the row lock: two issues racing
  // for the same shelf could both pass it and drive stock negative.
  it('checks on-hand against the locked position, not an earlier read', async () => {
    const { service, stock } = stocked();
    const manager = (service as any).dataSource.manager;
    // A plain read still sees 100; another issue has since taken 80.
    manager
      .getRepository('StockItem')
      .findOne.mockResolvedValue({ ...stock[0], qtyOnHand: 100 });
    stock[0].qtyOnHand = 20;

    await expect(
      service.moveForWorkOrder(manager, {
        tenantId,
        materialId: 'mat-1',
        qty: 30,
        workOrderId: 'wo-1',
        workOrderNumber: 'WO-2026-0001',
        actorId,
      }),
    ).rejects.toThrow(/Only 20 on hand/);
    expect(stock[0].qtyOnHand).toBe(20);
  });

  it('refuses to issue more than is on hand', async () => {
    const { service, stock } = stocked();
    const manager = (service as any).dataSource.manager;
    await expect(
      service.moveForWorkOrder(manager, {
        tenantId,
        materialId: 'mat-1',
        qty: 101,
        workOrderId: 'wo-1',
        workOrderNumber: 'WO-2026-0001',
        actorId,
      }),
    ).rejects.toThrow(/Only 100 on hand/);
    expect(stock[0].qtyOnHand).toBe(100);
  });
});

describe('InventoryService.reorderSuggestions', () => {
  const view = (over: any) => ({
    id: 'stock-1',
    materialId: 'mat-foil',
    materialName: 'Gold foil',
    materialSku: null,
    uom: 'M',
    locationId,
    locationName: 'Main store',
    qtyOnHand: 3,
    qtyReserved: 0,
    qtyOnOrder: 0,
    avgUnitCost: 0.5,
    reorderPoint: 25,
    reorderQty: null,
    ...over,
  });

  it('raises a suggestion to the preferred supplier minimum and says so', async () => {
    const { service, manager } = makeService();
    jest.spyOn(service, 'listStockView').mockResolvedValue([
      view({}),
      view({
        id: 'stock-2',
        materialId: 'mat-board',
        uom: 'SHEET',
        reorderQty: 500,
      }),
    ] as any);
    manager.getRepository({ name: 'SupplierMaterial' }).find = jest.fn(
      async () => [
        {
          tenantId,
          supplierId: 'sup-foil',
          materialId: 'mat-foil',
          isPreferred: true,
          minOrderQty: 1000,
        },
        {
          tenantId,
          supplierId: 'sup-foil',
          materialId: 'mat-board',
          isPreferred: true,
          minOrderQty: 100,
        },
      ],
    );
    manager.getRepository({ name: 'Supplier' }).find = jest.fn(async () => [
      { id: 'sup-foil', tenantId, companyName: 'Foil Works' },
    ]);

    const [foil, board] = await service.reorderSuggestions(tenantId);
    expect(foil).toMatchObject({
      shortfall: 22,
      qtyNeeded: 22,
      suggestedQty: 1000,
      roundedUpToMoq: true,
      surplusQty: 978,
    });
    expect(foil.note).toContain("Foil Works's minimum order of 1,000 m");
    expect(board).toMatchObject({ suggestedQty: 500, roundedUpToMoq: false });
    expect(board.note).toBeUndefined();
  });
});
