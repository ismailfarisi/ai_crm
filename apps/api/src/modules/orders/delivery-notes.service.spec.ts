import { DeliveryNotesService } from './delivery-notes.service';
import { raiseStageInvoiceInTransaction } from './order-provisioning';

jest.mock('./order-provisioning', () => ({
  ...jest.requireActual('./order-provisioning'),
  raiseStageInvoiceInTransaction: jest.fn(async () => ({
    invoice: { id: 'inv-2', invoiceNumber: 'INV-2026-0002' },
    isNew: true,
  })),
}));

const tenantId = '11111111-1111-1111-1111-111111111111';

/**
 * Dispatching the delivery that completes an order brings its balance due
 * (F6, F15): a final stage raised on the last delivery is invoiced there and
 * then; one left to raise by hand is announced instead.
 */
function makeWorld(
  finalTrigger: string,
  opts: { depositBilled?: boolean } = {},
) {
  const tables: Record<string, any[]> = {
    DeliveryNote: [
      {
        id: 'dn1',
        tenantId,
        salesOrderId: 'so1',
        deliveryNoteNumber: 'DN-2026-0001',
        status: 'DRAFT',
        createdAt: new Date(),
      },
    ],
    DeliveryNoteLine: [
      {
        id: 'dl1',
        deliveryNoteId: 'dn1',
        salesOrderLineId: 'sol1',
        qty: 2000,
        stockMaterialId: null,
      },
    ],
    SalesOrder: [
      {
        id: 'so1',
        tenantId,
        orderNumber: 'SO-2026-0001',
        status: 'IN_PRODUCTION',
      },
    ],
    SalesOrderLine: [
      {
        id: 'sol1',
        salesOrderId: 'so1',
        description: 'Rigid box',
        qtyOrdered: 2000,
        qtyFulfilled: 0,
      },
    ],
    BillingScheduleLine: [
      {
        id: 'st1',
        salesOrderId: 'so1',
        sequence: 1,
        kind: 'DEPOSIT',
        label: '50% deposit',
        trigger: 'ON_APPROVAL',
        invoiceId: opts.depositBilled === false ? null : 'inv-1',
      },
      {
        id: 'st2',
        salesOrderId: 'so1',
        sequence: 2,
        kind: 'FINAL',
        label: 'Balance',
        trigger: finalTrigger,
        invoiceId: null,
      },
    ],
    Invoice: [],
    WorkOrder: [],
    CatalogItem: [],
  };
  const matches = (row: any, where: Record<string, unknown> = {}) =>
    Object.entries(where).every(
      ([k, v]) => typeof v === 'object' || row[k] === v,
    );
  const repo = (name: string) => ({
    find: async ({ where }: any = {}) =>
      tables[name].filter((r) => matches(r, where)),
    findOne: async ({ where }: any) =>
      tables[name].find((r) => matches(r, where)) ?? null,
    create: (dto: any) => ({ ...dto }),
    save: async (rows: any) => {
      if (name === 'DeliveryNote' && !rows.id) {
        rows.id = 'dn-new';
        rows.createdAt = new Date();
        tables.DeliveryNote.push(rows);
      }
      return rows;
    },
    createQueryBuilder: () => {
      const params: any = {};
      const qb: any = {
        setLock: () => qb,
        where: (_: string, p: any = {}) => (Object.assign(params, p), qb),
        andWhere: (_: string, p: any = {}) => (Object.assign(params, p), qb),
        getOne: async () =>
          tables[name].find((r) => r.id === params.id) ?? null,
        getMany: async () =>
          tables[name].filter((r) => r.salesOrderId === params.orderId),
      };
      return qb;
    },
  });
  const manager: any = {
    getRepository: (e: { name: string }) => repo(e.name),
    query: async () => [{ current_value: 7 }],
  };
  const dataSource: any = { transaction: (cb: any) => cb(manager) };
  const notifications = { notifyHolders: jest.fn(async () => 1) };
  const service = new DeliveryNotesService(
    repo('DeliveryNote') as any,
    repo('DeliveryNoteLine') as any,
    repo('SalesOrder') as any,
    repo('Invoice') as any,
    {} as any,
    { resolveLines: jest.fn() } as any,
    dataSource,
    undefined,
    notifications as any,
  );
  return { service, tables, notifications };
}

describe('DeliveryNotesService.dispatch: the balance on the last delivery', () => {
  beforeEach(() => jest.clearAllMocks());

  it('raises a final stage set to the last delivery when the order is complete', async () => {
    const w = makeWorld('ON_FINAL_DELIVERY');
    const dto = await w.service.dispatch(tenantId, 'dn1', 'u1');

    expect(raiseStageInvoiceInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      tenantId,
      'st2',
    );
    expect(dto.billing).toEqual({
      balanceInvoiceId: 'inv-2',
      balanceInvoiceNumber: 'INV-2026-0002',
      message: expect.stringContaining('INV-2026-0002 raised for "Balance"'),
    });
    expect(w.tables.SalesOrder[0].status).toBe('FULFILLED');
    expect(w.notifications.notifyHolders).not.toHaveBeenCalled();
  });

  it('tells the people who invoice when the balance is left to raise by hand', async () => {
    const w = makeWorld('MANUAL');
    const dto = await w.service.dispatch(tenantId, 'dn1', 'u1');

    expect(raiseStageInvoiceInTransaction).not.toHaveBeenCalled();
    expect(dto.billing?.message).toBe(
      'SO-2026-0001 is fully delivered: "Balance" is ready to invoice.',
    );
    expect(w.notifications.notifyHolders).toHaveBeenCalledWith(
      tenantId,
      'sales_order:invoice',
      expect.objectContaining({
        type: 'BALANCE_READY',
        link: '/orders/so1',
        entityId: 'so1',
      }),
      expect.objectContaining({ refresh: true }),
    );
  });

  it('waits for an earlier stage that is still unbilled, and says so', async () => {
    const w = makeWorld('ON_FINAL_DELIVERY', { depositBilled: false });
    const dto = await w.service.dispatch(tenantId, 'dn1', 'u1');
    expect(raiseStageInvoiceInTransaction).not.toHaveBeenCalled();
    expect(dto.billing?.message).toMatch(
      /Invoice "50% deposit", then "Balance"/,
    );
  });

  it('does nothing to billing on a part delivery', async () => {
    const w = makeWorld('ON_FINAL_DELIVERY');
    w.tables.DeliveryNoteLine[0].qty = 1950;
    const dto = await w.service.dispatch(tenantId, 'dn1', 'u1');
    expect(dto.billing).toBeNull();
    expect(raiseStageInvoiceInTransaction).not.toHaveBeenCalled();
  });
});

describe('DeliveryNotesService.create: what the finished jobs made', () => {
  /** A finished job of 490 good pieces from an order for 500, nothing shipped yet. */
  const world = (over: Record<string, unknown> = {}) => {
    const w = makeWorld('MANUAL');
    w.tables.DeliveryNote.length = 0;
    w.tables.DeliveryNoteLine.length = 0;
    Object.assign(w.tables.SalesOrderLine[0], {
      tenantId,
      qtyOrdered: 500,
      catalogItemId: null,
    });
    w.tables.WorkOrder.push({
      tenantId,
      salesOrderId: 'so1',
      salesOrderLineId: 'sol1',
      status: 'COMPLETE',
      qtyCompleted: 490,
      ...over,
    });
    (w.service as any).draftQuantities = async () => new Map();
    const ship = (qty: number, allowMoreThanMade = false) =>
      w.service.create(tenantId, 'u1', 'so1', {
        lines: [{ salesOrderLineId: 'sol1', qty }],
        shipTo: null,
        carrier: null,
        trackingReference: null,
        notes: null,
        allowMoreThanMade,
      });
    return { ...w, ship };
  };

  it('refuses to ship more than was made, and says how many there are', async () => {
    const w = world();
    await expect(w.ship(500)).rejects.toThrow(
      'Only 490 of "Rigid box" were made and are left to ship. Ship 490, or confirm that the rest came from somewhere else.',
    );
    expect(w.tables.DeliveryNote).toHaveLength(0);
    await expect(w.ship(490)).resolves.toMatchObject({ status: 'DRAFT' });
  });

  it('counts what has already gone out', async () => {
    const w = world();
    w.tables.SalesOrderLine[0].qtyFulfilled = 400;
    await expect(w.ship(100)).rejects.toThrow(/Only 90 of/);
  });

  it('ships more when someone says the rest came from elsewhere', async () => {
    await expect(world().ship(500, true)).resolves.toMatchObject({
      status: 'DRAFT',
    });
  });

  it('does not judge a job that is still running', async () => {
    const w = world({ status: 'IN_PROGRESS', qtyCompleted: null });
    await expect(w.ship(500)).resolves.toMatchObject({ status: 'DRAFT' });
  });
});
