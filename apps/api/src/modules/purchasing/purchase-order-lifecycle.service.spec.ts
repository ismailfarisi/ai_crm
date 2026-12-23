import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PERMISSIONS, type PurchaseOrderStatus } from '@saas/shared';
import { PurchaseOrderLifecycleService } from './purchase-order-lifecycle.service';

const tenantId = '11111111-1111-1111-1111-111111111111';
const raiser = 'user-raiser';
const approver = 'user-approver';

const ALL = [
  PERMISSIONS.PURCHASE_ORDER_CREATE,
  PERMISSIONS.PURCHASE_ORDER_UPDATE,
  PERMISSIONS.PURCHASE_ORDER_APPROVE,
  PERMISSIONS.PURCHASE_ORDER_APPROVE_ABOVE_THRESHOLD,
];
const APPROVER_ONLY = [PERMISSIONS.PURCHASE_ORDER_APPROVE];

function makeService(
  seed: {
    order?: Partial<{
      status: PurchaseOrderStatus;
      totalAmount: number;
      submittedById: string | null;
      currency: string;
    }>;
    policy?: any;
    preferred?: any[];
    /** Exchange rates on file, as (currency, rate_date, rate). */
    fxRates?: { currency: string; rateDate: string; rate: number }[];
  } = {},
) {
  const order: any = {
    id: 'po-1',
    tenantId,
    poNumber: 'PO-2026-0042',
    supplierId: 'sup-1',
    status: 'DRAFT' as PurchaseOrderStatus,
    totalAmount: 210,
    submittedById: null,
    deletedAt: null,
    lines: [
      {
        id: 'line-1',
        description: '350gsm board SRA2',
        qtyOrdered: 500,
        unitCost: 0.42,
        lineTotal: 210,
        materialId: 'mat-1',
      },
    ],
    ...seed.order,
  };

  // A plain read sees the order as it was when the test began; a locked read
  // sees the live row. Transitions decided on a plain read are decided on
  // stale data.
  const staleOrder: any = { ...order, lines: order.lines };
  const lockLog: string[] = [];

  const lockingBuilder = (name: string, rows: () => any[]) => {
    const params: Record<string, unknown> = {};
    let locked = false;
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
      orderBy: () => b,
      getMany: async () => {
        const found = rows().filter((r) =>
          Object.entries(params).every(([k, v]) => r[k] === v),
        );
        if (locked) found.forEach((r) => lockLog.push(`${name}:${r.id}`));
        return found;
      },
      getOne: async () => (await b.getMany())[0] ?? null,
    };
    return b;
  };

  const txOrders = {
    createQueryBuilder: jest.fn(() =>
      lockingBuilder('PurchaseOrder', () => [order]),
    ),
    save: jest.fn(async (o: any) => o),
    update: jest.fn(async (where: any, patch: any) => {
      const hit = Object.entries(where).every(([k, v]) => order[k] === v);
      if (hit) Object.assign(order, patch);
      return { affected: hit ? 1 : 0 };
    }),
  };
  const txLines = {
    createQueryBuilder: jest.fn(() =>
      lockingBuilder('PurchaseOrderLine', () =>
        (order.lines ?? []).map((l: any) => ({
          ...l,
          tenantId,
          purchaseOrderId: order.id,
          qtyOrdered: l.qtyOrdered ?? 0,
          qtyReceived: l.qtyReceived ?? 0,
        })),
      ),
    ),
  };
  // The tenant reports in dirhams; rates are looked up the way receipts do.
  const txOrganizations = {
    findOne: jest.fn(async () => ({ id: tenantId, baseCurrency: 'AED' })),
  };
  const txFxRates = {
    createQueryBuilder: jest.fn(() => {
      const params: Record<string, any> = {};
      const b: any = {
        where: (_c: string, p?: Record<string, unknown>) => {
          Object.assign(params, p ?? {});
          return b;
        },
        andWhere: (_c: string, p?: Record<string, unknown>) => {
          Object.assign(params, p ?? {});
          return b;
        },
        orderBy: () => b,
        getOne: async () =>
          (seed.fxRates ?? [])
            .filter(
              (r) => r.currency === params.code && r.rateDate <= params.day,
            )
            .sort((a, z) => z.rateDate.localeCompare(a.rateDate))[0] ?? null,
      };
      return b;
    }),
  };
  const txManager: any = {
    getRepository: jest.fn((entity: any) =>
      entity?.name === 'PurchaseOrder'
        ? txOrders
        : entity?.name === 'Organization'
          ? txOrganizations
          : entity?.name === 'FxRate'
            ? txFxRates
            : txLines,
    ),
  };

  const orders = {
    findOne: jest.fn(async ({ where }: any) =>
      where.id === order.id && where.tenantId === tenantId ? staleOrder : null,
    ),
    save: jest.fn(async (o: any) => o),
    manager: {
      transaction: jest.fn(async (cb: any) => cb(txManager)),
    },
  };
  const policies = {
    findOne: jest.fn(async () => seed.policy ?? null),
    create: jest.fn((dto: any) => dto),
    save: jest.fn(async (p: any) => p),
  };
  const supplierMaterials = { find: jest.fn(async () => seed.preferred ?? []) };
  const orderLines = {
    find: jest.fn(async () =>
      (order.lines ?? []).map((l: any) => ({
        ...l,
        qtyOrdered: l.qtyOrdered ?? 0,
        qtyReceived: l.qtyReceived ?? 0,
      })),
    ),
  };
  // Stock is another module's concern; here we only care that the lifecycle
  // tells it the right thing at the right moment.
  const inventory = { adjustOnOrder: jest.fn(async () => undefined) };

  const service = new PurchaseOrderLifecycleService(
    orders as any,
    policies as any,
    supplierMaterials as any,
    orderLines as any,
    inventory as any,
  );
  return {
    service,
    order,
    orders,
    policies,
    inventory,
    txManager,
    txOrders,
    lockLog,
  };
}

const enforcedPolicy = {
  approvalThreshold: 500,
  requirePreferredSupplier: false,
  varianceTolerancePct: 0.05,
  enforce: true,
};

describe('PurchaseOrderLifecycleService', () => {
  describe('getPolicy', () => {
    it('falls back to an unenforced default when no row exists', async () => {
      const { service } = makeService();
      const policy = await service.getPolicy(tenantId);

      // Absence means "not configured", which must not mean "blocked".
      expect(policy.enforce).toBe(false);
      expect(policy.approvalThreshold).toBe(500);
    });
  });

  describe('submit', () => {
    it('moves a draft to awaiting approval', async () => {
      const { service, order } = makeService();

      const saved = await service.submit(tenantId, 'po-1', {
        userId: raiser,
        permissions: ALL,
      });

      expect(saved.status).toBe('AWAITING_APPROVAL');
      expect(saved.submittedById).toBe(raiser);
      expect(order.submittedAt).toBeInstanceOf(Date);
    });

    it('lets an over-threshold order through to approval', async () => {
      // The threshold is a question for the approver, not a reason to stop
      // the person raising it.
      const { service } = makeService({
        order: { totalAmount: 900 },
        policy: enforcedPolicy,
      });

      const saved = await service.submit(tenantId, 'po-1', {
        userId: raiser,
        permissions: ALL,
      });
      expect(saved.status).toBe('AWAITING_APPROVAL');
    });

    it('refuses an order with no lines, enforced or not', async () => {
      const { service, order } = makeService();
      order.lines = [];
      order.totalAmount = 0;

      // NO_LINES is not overridable: an order with nothing on it cannot be
      // sent to anybody, whatever permissions the sender holds.
      await expect(
        service.submit(tenantId, 'po-1', { userId: raiser, permissions: ALL }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a zero-value order', async () => {
      const { service, order } = makeService();
      order.totalAmount = 0;
      order.lines = [{ ...order.lines[0], lineTotal: 0, unitCost: 0 }];

      await expect(
        service.submit(tenantId, 'po-1', { userId: raiser, permissions: ALL }),
      ).rejects.toThrow(/totals zero/);
    });

    it('will not submit an order that is already approved', async () => {
      const { service } = makeService({ order: { status: 'APPROVED' } });

      await expect(
        service.submit(tenantId, 'po-1', { userId: raiser, permissions: ALL }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('will not touch another tenant’s order', async () => {
      const { service } = makeService();
      await expect(
        service.submit('22222222-2222-2222-2222-222222222222', 'po-1', {
          userId: raiser,
          permissions: ALL,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('approve', () => {
    const awaiting = {
      status: 'AWAITING_APPROVAL' as PurchaseOrderStatus,
      submittedById: raiser,
    };

    it('approves an order under the threshold with only the base permission', async () => {
      const { service } = makeService({
        order: awaiting,
        policy: enforcedPolicy,
      });

      const saved = await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: APPROVER_ONLY,
      });

      expect(saved.status).toBe('APPROVED');
      expect(saved.approvedById).toBe(approver);
    });

    it('refuses above the threshold without the escalated permission', async () => {
      const { service } = makeService({
        order: { ...awaiting, totalAmount: 900 },
        policy: enforcedPolicy,
      });

      await expect(
        service.approve(tenantId, 'po-1', {
          userId: approver,
          permissions: APPROVER_ONLY,
        }),
      ).rejects.toThrow(/900.00.*500.00/);
    });

    it('allows it with the escalated permission', async () => {
      const { service } = makeService({
        order: { ...awaiting, totalAmount: 900 },
        policy: enforcedPolicy,
      });

      const saved = await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: ALL,
      });
      expect(saved.status).toBe('APPROVED');
    });

    it('ignores the threshold entirely while the policy is unenforced', async () => {
      const { service } = makeService({
        order: { ...awaiting, totalAmount: 9999 },
      });

      const saved = await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: APPROVER_ONLY,
      });
      expect(saved.status).toBe('APPROVED');
    });

    it('refuses without the approve permission at all', async () => {
      const { service } = makeService({ order: awaiting });

      await expect(
        service.approve(tenantId, 'po-1', {
          userId: approver,
          permissions: [PERMISSIONS.PURCHASE_ORDER_UPDATE],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('stops someone approving their own over-threshold order', async () => {
      // Separation of duties is the entire point of a threshold.
      const { service } = makeService({
        order: { ...awaiting, submittedById: approver, totalAmount: 900 },
        policy: enforcedPolicy,
      });

      await expect(
        service.approve(tenantId, 'po-1', {
          userId: approver,
          permissions: APPROVER_ONLY,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets someone approve their own order below the threshold', async () => {
      const { service } = makeService({
        order: { ...awaiting, submittedById: approver, totalAmount: 100 },
        policy: enforcedPolicy,
      });

      const saved = await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: APPROVER_ONLY,
      });
      expect(saved.status).toBe('APPROVED');
    });

    it('will not approve a draft that was never submitted', async () => {
      const { service } = makeService({ order: { status: 'DRAFT' } });

      await expect(
        service.approve(tenantId, 'po-1', {
          userId: approver,
          permissions: ALL,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('cancel', () => {
    it('cancels an order that has not been received', async () => {
      const { service } = makeService({ order: { status: 'SENT' } });

      const saved = await service.cancel(
        tenantId,
        'po-1',
        { userId: approver, permissions: ALL },
        'Supplier out of stock',
      );

      expect(saved.status).toBe('CANCELLED');
      expect(saved.cancelReason).toBe('Supplier out of stock');
    });

    it('refuses once goods have arrived', async () => {
      // Cancelling would strand stock that was already received.
      const { service } = makeService({
        order: { status: 'PARTIALLY_RECEIVED' },
      });

      await expect(
        service.cancel(
          tenantId,
          'po-1',
          { userId: approver, permissions: ALL },
          null,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('markSent', () => {
    it('only sends an approved order', async () => {
      const { service } = makeService({
        order: { status: 'AWAITING_APPROVAL' },
      });
      await expect(service.markSent(tenantId, 'po-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('stamps sentAt on an approved order', async () => {
      const { service } = makeService({ order: { status: 'APPROVED' } });
      const saved = await service.markSent(tenantId, 'po-1');

      expect(saved.status).toBe('SENT');
      expect(saved.sentAt).toBeInstanceOf(Date);
    });
  });

  describe('stock on order', () => {
    const awaiting = {
      status: 'AWAITING_APPROVAL' as PurchaseOrderStatus,
      submittedById: raiser,
    };

    it('commits the outstanding quantity when the order is approved', async () => {
      // From approval the shortage has been dealt with, so the reorder check
      // must stop suggesting it.
      const { service, inventory, txManager } = makeService({
        order: awaiting,
      });

      await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: ALL,
      });

      expect(inventory.adjustOnOrder).toHaveBeenCalledWith(
        tenantId,
        [{ materialId: 'mat-1', qty: 500 }],
        txManager,
      );
    });

    it('only counts what has not already arrived', async () => {
      const { service, inventory, order, txManager } = makeService({
        order: awaiting,
      });
      order.lines[0].qtyReceived = 200;

      await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: ALL,
      });

      expect(inventory.adjustOnOrder).toHaveBeenCalledWith(
        tenantId,
        [{ materialId: 'mat-1', qty: 300 }],
        txManager,
      );
    });

    it('releases the outstanding quantity when a committed order is cancelled', async () => {
      const { service, inventory, txManager } = makeService({
        order: { status: 'SENT' },
      });

      await service.cancel(
        tenantId,
        'po-1',
        { userId: approver, permissions: ALL },
        null,
      );

      expect(inventory.adjustOnOrder).toHaveBeenCalledWith(
        tenantId,
        [{ materialId: 'mat-1', qty: -500 }],
        txManager,
      );
    });

    it('closes a partially-received order short and releases the balance', async () => {
      // Without this the order has no exit: it cannot be cancelled (goods have
      // arrived) and cannot complete (the rest is not coming), so its
      // outstanding quantity would count as on order forever.
      const { service, inventory, order, txManager } = makeService({
        order: { status: 'PARTIALLY_RECEIVED' },
      });
      order.lines[0].qtyReceived = 150;

      const saved = await service.closeShort(
        tenantId,
        'po-1',
        { userId: approver, permissions: ALL },
        'Supplier discontinued the line',
      );

      expect(saved.status).toBe('RECEIVED');
      expect(saved.notes).toContain(
        'Closed short: Supplier discontinued the line',
      );
      expect(inventory.adjustOnOrder).toHaveBeenCalledWith(
        tenantId,
        [{ materialId: 'mat-1', qty: -350 }],
        txManager,
      );
    });

    it('will not close a draft short', async () => {
      const { service } = makeService({ order: { status: 'DRAFT' } });

      await expect(
        service.closeShort(
          tenantId,
          'po-1',
          { userId: approver, permissions: ALL },
          null,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('releases nothing when a draft is cancelled', async () => {
      // A draft never counted as on order; subtracting would push the figure
      // negative.
      const { service, inventory } = makeService({
        order: { status: 'DRAFT' },
      });

      await service.cancel(
        tenantId,
        'po-1',
        { userId: approver, permissions: ALL },
        null,
      );

      expect(inventory.adjustOnOrder).not.toHaveBeenCalled();
    });
  });

  describe('concurrent transitions', () => {
    const awaiting = {
      status: 'AWAITING_APPROVAL' as PurchaseOrderStatus,
      submittedById: raiser,
    };

    it('decides an approval on the locked row, so a second approval cannot count stock on order twice', async () => {
      // Another approver committed first. A plain read still says
      // AWAITING_APPROVAL; only the locked row says APPROVED.
      const { service, order, inventory } = makeService({ order: awaiting });
      order.status = 'APPROVED';

      await expect(
        service.approve(tenantId, 'po-1', {
          userId: approver,
          permissions: ALL,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(inventory.adjustOnOrder).not.toHaveBeenCalled();
    });

    it('decides a cancellation on the locked row', async () => {
      const { service, order, inventory } = makeService({
        order: { status: 'SENT' },
      });
      order.status = 'CANCELLED';

      await expect(
        service.cancel(
          tenantId,
          'po-1',
          { userId: approver, permissions: ALL },
          null,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(inventory.adjustOnOrder).not.toHaveBeenCalled();
    });

    it('decides closing short on the locked row', async () => {
      const { service, order, inventory } = makeService({
        order: { status: 'PARTIALLY_RECEIVED' },
      });
      order.status = 'RECEIVED';

      await expect(
        service.closeShort(
          tenantId,
          'po-1',
          { userId: approver, permissions: ALL },
          null,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(inventory.adjustOnOrder).not.toHaveBeenCalled();
    });

    it('will not mark an order sent twice', async () => {
      const { service, order } = makeService({ order: { status: 'APPROVED' } });
      order.status = 'SENT';

      await expect(service.markSent(tenantId, 'po-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('decides a submission on the locked row', async () => {
      const { service, order } = makeService();
      order.status = 'AWAITING_APPROVAL';

      await expect(
        service.submit(tenantId, 'po-1', { userId: raiser, permissions: ALL }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('saves the status and adjusts stock in one transaction, locking the order first', async () => {
      const { service, orders, txOrders, lockLog } = makeService({
        order: awaiting,
      });

      await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: ALL,
      });

      expect(orders.manager.transaction).toHaveBeenCalledTimes(1);
      expect(orders.save).not.toHaveBeenCalled();
      expect(txOrders.save).toHaveBeenCalled();
      expect(lockLog).toEqual([
        'PurchaseOrder:po-1',
        'PurchaseOrderLine:line-1',
      ]);
    });
  });

  describe('revertSent', () => {
    it('puts an order back to approved when the claim it made still stands', async () => {
      const sentAt = new Date('2026-10-01T10:00:00Z');
      const { service, order } = makeService({ order: { status: 'APPROVED' } });
      order.status = 'SENT';
      order.sentAt = sentAt;

      await service.revertSent(tenantId, 'po-1', sentAt);

      expect(order.status).toBe('APPROVED');
      expect(order.sentAt).toBeNull();
    });

    it('leaves an order alone once something else has moved it on', async () => {
      const sentAt = new Date('2026-10-01T10:00:00Z');
      const { service, order } = makeService({ order: { status: 'APPROVED' } });
      order.status = 'PARTIALLY_RECEIVED';
      order.sentAt = sentAt;

      await service.revertSent(tenantId, 'po-1', sentAt);

      expect(order.status).toBe('PARTIALLY_RECEIVED');
      expect(order.sentAt).toBe(sentAt);
    });
  });

  describe('exchange rate for a foreign-currency order', () => {
    const today = new Date().toISOString().slice(0, 10);

    it('refuses to submit, approve or send a USD order with no USD rate', async () => {
      for (const [status, act] of [
        [
          'DRAFT',
          (svc: PurchaseOrderLifecycleService) =>
            svc.submit(tenantId, 'po-1', { userId: raiser, permissions: ALL }),
        ],
        [
          'AWAITING_APPROVAL',
          (svc: PurchaseOrderLifecycleService) =>
            svc.approve(tenantId, 'po-1', {
              userId: approver,
              permissions: ALL,
            }),
        ],
        [
          'APPROVED',
          (svc: PurchaseOrderLifecycleService) =>
            svc.markSent(tenantId, 'po-1'),
        ],
      ] as const) {
        const { service, order, inventory } = makeService({
          order: { status, currency: 'USD' },
        });
        const attempt = act(service);
        await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
        await expect(attempt).rejects.toThrow(
          /PO-2026-0042 is in USD.*no USD → AED exchange rate/,
        );
        // Nothing moved: the order stays where it was.
        expect(order.status).toBe(status);
        expect(inventory.adjustOnOrder).not.toHaveBeenCalled();
      }
    });

    it('lets it through once a rate dated today or earlier exists', async () => {
      const { service } = makeService({
        order: { status: 'AWAITING_APPROVAL', currency: 'USD' },
        fxRates: [{ currency: 'USD', rateDate: '2026-01-01', rate: 3.6725 }],
      });
      const saved = await service.approve(tenantId, 'po-1', {
        userId: approver,
        permissions: ALL,
      });
      expect(saved.status).toBe('APPROVED');
    });

    it('does not count a rate dated after today', async () => {
      const { service } = makeService({
        order: { status: 'APPROVED', currency: 'USD' },
        fxRates: [{ currency: 'USD', rateDate: '2999-01-01', rate: 3.6725 }],
      });
      expect(today < '2999-01-01').toBe(true);
      await expect(service.markSent(tenantId, 'po-1')).rejects.toThrow(
        /exchange rate/,
      );
    });

    it('needs no rate for an order in the base currency', async () => {
      const { service } = makeService({
        order: { status: 'APPROVED', currency: 'AED' },
      });
      const saved = await service.markSent(tenantId, 'po-1');
      expect(saved.status).toBe('SENT');
    });
  });
});
