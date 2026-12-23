import { BadRequestException } from '@nestjs/common';
import { OrdersService } from './orders.service';

const tenantId = '11111111-1111-1111-1111-111111111111';
const actorId = '22222222-2222-2222-2222-222222222222';

/**
 * "Start production" used to be decorative: it flipped the badge on the order
 * to *In production* while the Production page still read "No work orders" —
 * no job existed, nothing was scheduled and no material was committed. An
 * owner reading the order list believed work had started on the floor.
 */
describe('OrdersService.setStatus — starting production', () => {
  const order = {
    id: 'so-1',
    tenantId,
    orderNumber: 'SO-2026-0001',
    status: 'OPEN' as const,
  };

  function build(
    production: Partial<{
      createFromSalesOrder: jest.Mock;
      countLive: jest.Mock;
    }>,
    opts: { casAffected?: number[] } = {},
  ) {
    const log: string[] = [];
    const casResults = [...(opts.casAffected ?? [])];
    /** Chainable enough for the update builders `setStatus` uses. */
    const updateBuilder = () => {
      let target = '';
      let values: Record<string, unknown> = {};
      const qb: any = {
        update: jest.fn((entity: { name: string }) => {
          target = entity.name;
          return qb;
        }),
        set: jest.fn((v: Record<string, unknown>) => {
          values = v;
          return qb;
        }),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        execute: jest.fn(async () => {
          log.push(`update ${target} ${JSON.stringify(Object.keys(values))}`);
          if (target === 'SalesOrder') {
            log.push(`status -> ${String(values.status)}`);
            return { affected: casResults.length ? casResults.shift() : 1 };
          }
          return { affected: 1 };
        }),
      };
      return qb;
    };
    const repo = () => ({ createQueryBuilder: jest.fn(updateBuilder) });
    const manager = {
      getRepository: () => ({
        createQueryBuilder: jest.fn(() => {
          const qb: any = {
            setLock: jest.fn(() => {
              log.push('lock SalesOrder');
              return qb;
            }),
            where: jest.fn(() => qb),
            andWhere: jest.fn(() => qb),
            getOne: jest.fn(async () => ({ ...order })),
          };
          return qb;
        }),
        find: jest.fn().mockResolvedValue([]),
      }),
      createQueryBuilder: jest.fn(updateBuilder),
      query: jest.fn().mockResolvedValue([{ n: '0' }]),
    };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)),
    };

    if (production.createFromSalesOrder) {
      const inner = production.createFromSalesOrder;
      production.createFromSalesOrder = jest.fn(async (...args: unknown[]) => {
        log.push('plan work orders');
        return inner(...args);
      });
    }

    const service = new OrdersService(
      repo() as never,
      repo() as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      production as never,
    );

    // The read either side of the write is not what these tests are about.
    jest.spyOn(service as never, 'findOrder').mockResolvedValue(order as never);
    jest
      .spyOn(service, 'get')
      .mockResolvedValue({ ...order, status: 'IN_PRODUCTION' } as never);

    return Object.assign(service, { log, planner: production });
  }

  it('raises the work orders the status claims exist', async () => {
    const createFromSalesOrder = jest.fn().mockResolvedValue({
      created: [{ id: 'wo-1' }],
      skipped: [],
    });
    const service = build({
      createFromSalesOrder,
      countLive: jest.fn().mockResolvedValue(0),
    });

    await service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId);

    expect(service.planner.createFromSalesOrder).toHaveBeenCalledWith(
      tenantId,
      actorId,
      order.id,
      {
        salesOrderLineIds: null,
        dueDate: null,
      },
    );
  });

  it('refuses the move when nothing can be planned, and says why', async () => {
    const service = build({
      createFromSalesOrder: jest.fn().mockResolvedValue({
        created: [],
        skipped: [
          {
            salesOrderLineId: 'l1',
            description: 'Rigid gift boxes',
            reason:
              'Not priced from a product template, so there is no routing to follow',
          },
        ],
      }),
      countLive: jest.fn().mockResolvedValue(0),
    });

    await expect(
      service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId),
    ).rejects.toThrow(/no routing to follow/);
  });

  // Planning is idempotent and skips lines that already have one, so an order
  // that is genuinely being made must not be blocked by a second attempt.
  it('allows the move when work orders are already running', async () => {
    const service = build({
      createFromSalesOrder: jest.fn().mockResolvedValue({
        created: [],
        skipped: [
          {
            salesOrderLineId: 'l1',
            description: 'x',
            reason: 'Already has a work order',
          },
        ],
      }),
      countLive: jest.fn().mockResolvedValue(2),
    });

    await expect(
      service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId),
    ).resolves.toBeDefined();
  });

  it('leaves other transitions alone', async () => {
    const createFromSalesOrder = jest.fn();
    const service = build({
      createFromSalesOrder,
      countLive: jest.fn().mockResolvedValue(0),
    });
    jest
      .spyOn(service as never, 'countDeliveries')
      .mockResolvedValue(0 as never);

    await service.setStatus(tenantId, order.id, 'FULFILLED', actorId);

    expect(service.planner.createFromSalesOrder).not.toHaveBeenCalled();
  });

  /**
   * Two people pressing "start production" at once used to both plan work
   * orders before either flipped the status. The status is claimed first now,
   * so only the winner plans anything.
   */
  it('claims the status before planning, and plans nothing when the claim loses', async () => {
    const service = build(
      {
        createFromSalesOrder: jest
          .fn()
          .mockResolvedValue({ created: [{ id: 'wo-1' }], skipped: [] }),
        countLive: jest.fn().mockResolvedValue(0),
      },
      { casAffected: [0] },
    );

    await expect(
      service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId),
    ).rejects.toThrow(/changed by someone else/);
    expect(service.planner.createFromSalesOrder).not.toHaveBeenCalled();
  });

  it('puts the status back when nothing could be planned', async () => {
    const service = build({
      createFromSalesOrder: jest.fn().mockResolvedValue({
        created: [],
        skipped: [
          { salesOrderLineId: 'l1', description: 'x', reason: 'No routing' },
        ],
      }),
      countLive: jest.fn().mockResolvedValue(0),
    });

    await expect(
      service.setStatus(tenantId, order.id, 'IN_PRODUCTION', actorId),
    ).rejects.toThrow(/No routing/);
    expect(service.log).toEqual([
      'update SalesOrder ["status"]',
      'status -> IN_PRODUCTION',
      'plan work orders',
      'update SalesOrder ["status"]',
      'status -> OPEN',
    ]);
  });
});

describe('OrdersService.setStatus — marking fulfilled', () => {
  const order = {
    id: 'so-1',
    tenantId,
    orderNumber: 'SO-2026-0001',
    status: 'OPEN' as const,
  };

  function build(casAffected: number) {
    const log: string[] = [];
    const updateBuilder = () => {
      let target = '';
      const qb: any = {
        update: (entity: { name: string }) => {
          target = entity.name;
          return qb;
        },
        set: () => qb,
        where: () => qb,
        andWhere: () => qb,
        execute: async () => {
          log.push(`update ${target}`);
          return { affected: target === 'SalesOrder' ? casAffected : 3 };
        },
      };
      return qb;
    };
    const manager = {
      getRepository: () => ({
        createQueryBuilder: () => {
          const qb: any = {
            setLock: () => {
              log.push('lock SalesOrder');
              return qb;
            },
            where: () => qb,
            andWhere: () => qb,
            getOne: async () => ({ ...order }),
          };
          return qb;
        },
        find: async () => [],
      }),
      createQueryBuilder: updateBuilder,
      query: async () => [{ n: '0' }],
    };
    const dataSource = {
      transaction: async (cb: (m: unknown) => unknown) => {
        log.push('begin');
        try {
          const result = await cb(manager);
          log.push('commit');
          return result;
        } catch (err) {
          log.push('rollback');
          throw err;
        }
      },
    };
    // Writes outside the transaction would escape its rollback.
    const outside = {
      createQueryBuilder: () => {
        log.push('write outside transaction');
        return updateBuilder();
      },
    };
    const service = new OrdersService(
      outside as never,
      outside as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service as never, 'findOrder').mockResolvedValue(order as never);
    jest
      .spyOn(service, 'get')
      .mockResolvedValue({ ...order, status: 'FULFILLED' } as never);
    return { service, log };
  }

  it('locks the order, moves the status, then fulfils the lines, in one transaction', async () => {
    const { service, log } = build(1);

    await service.setStatus(tenantId, order.id, 'FULFILLED', actorId);

    expect(log).toEqual([
      'begin',
      'lock SalesOrder',
      'update SalesOrder',
      'update SalesOrderLine',
      'commit',
    ]);
  });

  it('touches no line when the status move loses a race', async () => {
    const { service, log } = build(0);

    await expect(
      service.setStatus(tenantId, order.id, 'FULFILLED', actorId),
    ).rejects.toThrow(/changed by someone else/);
    expect(log).not.toContain('update SalesOrderLine');
    expect(log).toContain('rollback');
  });
});

/**
 * Cancel used to guard only against an order that was already cancelled, so a
 * fulfilled or closed order could be cancelled, and the order's work orders
 * kept running on the floor against a cancelled order.
 */
describe('OrdersService.cancel', () => {
  function build(status: string) {
    const order = {
      id: 'so-1',
      tenantId,
      orderNumber: 'SO-2026-0001',
      status,
    };
    const saved: unknown[] = [];
    const manager = {
      getRepository: () => ({
        createQueryBuilder: () => {
          const qb: any = {
            setLock: () => qb,
            where: () => qb,
            andWhere: () => qb,
            getOne: async () => ({ ...order }),
          };
          return qb;
        },
        count: async () => 0,
        save: async (row: unknown) => (saved.push(row), row),
      }),
      query: async () => [],
    };
    const dataSource = {
      transaction: async (cb: (m: unknown) => unknown) => cb(manager),
    };
    const production = {
      cancelForSalesOrder: jest.fn(async () => undefined),
    };
    const service = new OrdersService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      production as never,
    );
    jest
      .spyOn(service, 'get')
      .mockResolvedValue({ ...order, status: 'CANCELLED' } as never);
    return { service, production, saved, manager };
  }

  it.each(['FULFILLED', 'CLOSED'])(
    'refuses a %s order and leaves its jobs alone',
    async (status) => {
      const { service, production, saved } = build(status);

      await expect(service.cancel(tenantId, 'so-1', null)).rejects.toThrow(
        /cannot be cancelled/,
      );
      expect(production.cancelForSalesOrder).not.toHaveBeenCalled();
      expect(saved).toHaveLength(0);
    },
  );

  it.each(['OPEN', 'IN_PRODUCTION'])(
    'cancels a %s order together with its work orders, in one transaction',
    async (status) => {
      const { service, production, saved, manager } = build(status);

      await service.cancel(tenantId, 'so-1', 'Customer withdrew');

      expect(production.cancelForSalesOrder).toHaveBeenCalledWith(
        manager,
        tenantId,
        expect.objectContaining({ id: 'so-1' }),
        'Customer withdrew',
      );
      expect(saved).toEqual([expect.objectContaining({ status: 'CANCELLED' })]);
    },
  );

  it('stays uncancelled when a work order refuses', async () => {
    const { service, production, saved } = build('IN_PRODUCTION');
    production.cancelForSalesOrder.mockRejectedValueOnce(
      new BadRequestException('WO-0001 is already complete'),
    );

    await expect(service.cancel(tenantId, 'so-1', null)).rejects.toThrow(
      /already complete/,
    );
    expect(saved).toHaveLength(0);
  });
});

/**
 * "Outstanding 0" read as settled while half the order was still to bill
 * (F7); and an order short-shipped and billed for what shipped had no way to
 * close (F15).
 */
describe('OrdersService — unbilled amount and closing', () => {
  const baseOrder = {
    id: 'so-9',
    tenantId,
    orderNumber: 'SO-2026-0009',
    quoteId: 'q-9',
    quoteNumber: 'QT-2026-0009',
    customerId: null,
    customerName: 'Example Trading',
    currency: 'AED',
    subtotalAmount: 1000,
    discountAmount: 0,
    taxAmount: 50,
    totalAmount: 1050,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  };
  const stage = (over: Record<string, unknown>) => ({
    salesOrderId: 'so-9',
    kind: 'FINAL',
    percent: 50,
    totalAmount: 525,
    invoicedAt: null,
    ...over,
  });
  const invoice = (over: Record<string, unknown>) => ({
    salesOrderId: 'so-9',
    status: 'PAID',
    amount: 525,
    paidAmount: 525,
    creditedAmount: 0,
    refundedAmount: 0,
    ...over,
  });

  function build(opts: {
    status: string;
    stages: any[];
    invoices: any[];
    dispatched?: number;
    uninvoicedDeliveries?: number;
    live?: number;
  }) {
    const order = { ...baseOrder, status: opts.status };
    const query = jest.fn(async (sql: string) => [
      {
        n: String(
          sql.includes('NOT EXISTS')
            ? (opts.uninvoicedDeliveries ?? 0)
            : (opts.dispatched ?? 0),
        ),
      },
    ]);
    const lockQb: any = {
      setLock: () => lockQb,
      where: () => lockQb,
      andWhere: () => lockQb,
      getOne: async () => ({ ...order }),
    };
    const updates: unknown[] = [];
    const updateQb: any = {
      update: () => updateQb,
      set: (v: unknown) => (updates.push(v), updateQb),
      where: () => updateQb,
      andWhere: () => updateQb,
      execute: async () => ({ affected: 1 }),
    };
    const manager = {
      getRepository: () => ({
        createQueryBuilder: () => lockQb,
        find: async () => opts.stages,
      }),
      createQueryBuilder: () => updateQb,
      query,
    };
    const service = new OrdersService(
      { findOne: async () => order } as never,
      {
        find: async () => [
          { id: 'sol-1', qtyOrdered: 500, qtyFulfilled: 0 },
          { id: 'sol-2', qtyOrdered: 1, qtyFulfilled: 0 },
        ],
      } as never,
      { find: async () => opts.stages } as never,
      { find: async () => opts.invoices } as never,
      { findOne: async () => null } as never,
      {} as never,
      { query, transaction: async (cb: any) => cb(manager) } as never,
      {} as never,
      {
        countLive: jest.fn(async () => opts.live ?? 0),
        goodPieces: jest.fn(async () => new Map([['sol-1', 490]])),
      } as never,
    );
    return { service, updates };
  }

  it('reports what is still to bill alongside what is owed', async () => {
    const { service } = build({
      status: 'IN_PRODUCTION',
      stages: [
        stage({
          id: 's1',
          sequence: 1,
          kind: 'DEPOSIT',
          trigger: 'ON_APPROVAL',
          invoiceId: 'i1',
        }),
        stage({ id: 's2', sequence: 2, trigger: 'MANUAL', invoiceId: null }),
      ],
      invoices: [invoice({ id: 'i1', dueDate: new Date('2027-01-20') })],
    });
    const dto = await service.get(tenantId, 'so-9');
    expect(dto.outstandingAmount).toBe(0);
    expect(dto.unbilledAmount).toBe(525);
    expect(dto.canClose).toBe(false);
    // What there is to ship, and when what is billed falls due.
    expect(dto.lines.map((l) => l.qtyMade)).toEqual([490, null]);
    expect(dto.billingSchedule.map((s) => s.invoiceDueDate)).toEqual([
      '2027-01-20T00:00:00.000Z',
      null,
    ]);
  });

  it('offers closing a short-shipped order once its balance is billed for what shipped and paid', async () => {
    const opts = {
      status: 'IN_PRODUCTION',
      stages: [
        stage({
          id: 's1',
          sequence: 1,
          kind: 'DEPOSIT',
          trigger: 'ON_APPROVAL',
          invoiceId: 'i1',
        }),
        stage({ id: 's2', sequence: 2, trigger: 'MANUAL', invoiceId: 'i2' }),
      ],
      invoices: [
        invoice({ id: 'i1' }),
        invoice({ id: 'i2', amount: 498.75, paidAmount: 498.75 }),
      ],
      dispatched: 1,
    };
    const { service, updates } = build(opts);
    const dto = await service.get(tenantId, 'so-9');
    expect(dto.unbilledAmount).toBe(26.25);
    expect(dto.canClose).toBe(true);

    await service.setStatus(tenantId, 'so-9', 'CLOSED', actorId);
    expect(updates).toContainEqual({ status: 'CLOSED' });
  });

  it('will not close an order that has shipped nothing, or still has jobs on the floor', async () => {
    const stages = [
      stage({
        id: 's1',
        sequence: 1,
        trigger: 'ON_APPROVAL',
        invoiceId: 'i1',
        percent: 100,
      }),
    ];
    const invoices = [invoice({ id: 'i1', amount: 1050, paidAmount: 1050 })];
    const none = build({ status: 'OPEN', stages, invoices, dispatched: 0 });
    expect((await none.service.get(tenantId, 'so-9')).canClose).toBe(false);
    await expect(
      none.service.setStatus(tenantId, 'so-9', 'CLOSED', actorId),
    ).rejects.toThrow(/Nothing has shipped/);

    const busy = build({
      status: 'IN_PRODUCTION',
      stages,
      invoices,
      dispatched: 1,
      live: 1,
    });
    expect((await busy.service.get(tenantId, 'so-9')).canClose).toBe(false);
    await expect(
      busy.service.setStatus(tenantId, 'so-9', 'CLOSED', actorId),
    ).rejects.toThrow(/still has work orders/);
  });

  it('closes a short-shipped per-delivery order once every delivery that went out is invoiced', async () => {
    const stages = [
      stage({
        id: 's1',
        sequence: 1,
        trigger: 'ON_DELIVERY',
        invoiceId: null,
        percent: 100,
      }),
    ];
    const invoices = [invoice({ id: 'i1', amount: 1000, paidAmount: 1000 })];
    const { service } = build({
      status: 'IN_PRODUCTION',
      stages,
      invoices,
      dispatched: 2,
    });
    expect((await service.get(tenantId, 'so-9')).canClose).toBe(true);
    const unbilled = build({
      status: 'IN_PRODUCTION',
      stages,
      invoices,
      dispatched: 2,
      uninvoicedDeliveries: 1,
    });
    expect((await unbilled.service.get(tenantId, 'so-9')).canClose).toBe(false);
  });
});
