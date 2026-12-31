import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PurchasingService } from './purchasing.service';
import { purchaseOrderQuerySchema, supplierQuerySchema } from '@saas/shared';

const tenantId = '11111111-1111-1111-1111-111111111111';
const otherTenant = '22222222-2222-2222-2222-222222222222';

function makeService(seed: { suppliers?: any[]; orders?: any[] } = {}) {
  const suppliers: any[] = seed.suppliers ?? [];
  const orders: any[] = seed.orders ?? [];

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) => {
      // IsNull() and friends arrive as objects; the only one used here is the
      // deletedAt null check.
      if (v && typeof v === 'object') return row[k] == null;
      return row[k] === v;
    });

  const supplierRepo = {
    findOne: jest.fn(
      async ({ where }: any) =>
        suppliers.find((s) => matches(s, where)) ?? null,
    ),
    create: jest.fn((dto: any) => ({
      id: `sup-${suppliers.length + 1}`,
      ...dto,
    })),
    save: jest.fn(async (s: any) => {
      const idx = suppliers.findIndex((x) => x.id === s.id);
      if (idx >= 0) suppliers[idx] = s;
      else suppliers.push(s);
      return s;
    }),
    softDelete: jest.fn(async (criteria: any) => {
      const row = suppliers.find(
        (s) => s.id === criteria.id && s.tenantId === criteria.tenantId,
      );
      if (row) row.deletedAt = new Date();
      return { affected: row ? 1 : 0 };
    }),
    createQueryBuilder: jest.fn(),
    // A supplier saved without a currency takes the organisation's own.
    manager: {
      getRepository: () => ({
        findOne: jest.fn(async () => ({ id: 'tenant-a', baseCurrency: 'AED' })),
      }),
    },
  };

  const orderRepo = {
    count: jest.fn(async ({ where }: any) => {
      const clauses = Array.isArray(where) ? where : [where];
      return orders.filter((o) => clauses.some((w) => matches(o, w))).length;
    }),
  };

  const service = new PurchasingService(
    supplierRepo as any,
    { find: jest.fn(), findOne: jest.fn(), manager: {} } as any,
    orderRepo as any,
    { findOne: jest.fn() } as any,
  );

  return { service, suppliers, supplierRepo };
}

const acme = {
  id: 'sup-1',
  tenantId,
  companyName: 'Papertree Ltd',
  deletedAt: null,
  isActive: true,
};

describe('PurchasingService — suppliers', () => {
  describe('findSupplierById', () => {
    it('will not return another tenant’s supplier', async () => {
      const { service } = makeService({
        suppliers: [{ ...acme, tenantId: otherTenant }],
      });

      await expect(
        service.findSupplierById(tenantId, 'sup-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('will not return a soft-deleted supplier', async () => {
      const { service } = makeService({
        suppliers: [{ ...acme, deletedAt: new Date() }],
      });

      await expect(
        service.findSupplierById(tenantId, 'sup-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('createSupplier', () => {
    it('refuses a duplicate company name within the tenant', async () => {
      const { service } = makeService({ suppliers: [acme] });

      await expect(
        service.createSupplier(tenantId, {
          companyName: 'Papertree Ltd',
        } as any),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows the same name in a different tenant', async () => {
      const { service, suppliers } = makeService({
        suppliers: [{ ...acme, tenantId: otherTenant }],
      });

      await service.createSupplier(tenantId, {
        companyName: 'Papertree Ltd',
      } as any);
      expect(suppliers).toHaveLength(2);
    });
  });

  describe('updateSupplier', () => {
    it('refuses a rename onto an existing name', async () => {
      const { service } = makeService({
        suppliers: [
          acme,
          { ...acme, id: 'sup-2', companyName: 'Fixings Direct' },
        ],
      });

      await expect(
        service.updateSupplier(tenantId, 'sup-2', {
          companyName: 'Papertree Ltd',
        } as any),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('allows saving a supplier without changing its own name', async () => {
      const { service } = makeService({ suppliers: [acme] });

      const saved = await service.updateSupplier(tenantId, 'sup-1', {
        companyName: 'Papertree Ltd',
        leadTimeDays: 5,
      });

      expect(saved.leadTimeDays).toBe(5);
    });
  });

  describe('VAT status', () => {
    it('stores REGISTERED on create for a UAE supplier with a TRN', async () => {
      const { service } = makeService({ suppliers: [] });
      const saved = await service.createSupplier(tenantId, {
        companyName: 'Gulf Paper',
        country: 'AE',
        taxId: '100123456789012',
      } as any);
      expect(saved.vatStatus).toBe('REGISTERED');
    });

    it('keeps the status on an unrelated update, even with a null status in the patch', async () => {
      const { service } = makeService({
        suppliers: [
          {
            ...acme,
            country: 'AE',
            taxId: '100123456789012',
            vatStatus: 'REGISTERED',
          },
        ],
      });
      const saved = await service.updateSupplier(tenantId, 'sup-1', {
        leadTimeDays: 3,
        vatStatus: null,
      } as any);
      expect(saved.vatStatus).toBe('REGISTERED');
    });

    it('saves an unrelated edit on a legacy UAE supplier with a free-text tax ID', async () => {
      const { service } = makeService({
        suppliers: [
          {
            ...acme,
            country: 'AE',
            taxId: 'TRN pending',
            vatStatus: 'NOT_REGISTERED',
          },
        ],
      });
      const saved = await service.updateSupplier(tenantId, 'sup-1', {
        leadTimeDays: 4,
      } as any);
      expect(saved.leadTimeDays).toBe(4);
      expect(saved.taxId).toBe('TRN pending');
    });

    it('validates the TRN against the stored UAE country and normalises it', async () => {
      const { service } = makeService({
        suppliers: [
          { ...acme, country: 'AE', taxId: null, vatStatus: 'NOT_REGISTERED' },
        ],
      });
      await expect(
        service.updateSupplier(tenantId, 'sup-1', { taxId: '12345' } as any),
      ).rejects.toThrow('A UAE TRN is 15 digits');
      const saved = await service.updateSupplier(tenantId, 'sup-1', {
        taxId: '100 1234 5678 9012',
      } as any);
      expect(saved.taxId).toBe('100123456789012');
      expect(saved.vatStatus).toBe('REGISTERED');
    });
  });

  describe('deleteSupplier', () => {
    it('refuses while the supplier has an open order', async () => {
      const { service } = makeService({
        suppliers: [acme],
        orders: [
          { tenantId, supplierId: 'sup-1', status: 'SENT', deletedAt: null },
        ],
      });

      // A purchase order whose supplier has vanished is worse than a supplier
      // row nobody uses.
      await expect(
        service.deleteSupplier(tenantId, 'sup-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('soft-deletes when only closed orders remain', async () => {
      const { service, suppliers } = makeService({
        suppliers: [acme],
        orders: [
          {
            tenantId,
            supplierId: 'sup-1',
            status: 'RECEIVED',
            deletedAt: null,
          },
        ],
      });

      await service.deleteSupplier(tenantId, 'sup-1');
      expect(suppliers[0].deletedAt).toBeInstanceOf(Date);
    });
  });
});

describe('PurchasingService — sendToSupplier', () => {
  const sentAt = new Date('2026-10-01T10:00:00Z');

  function makeSendService(
    opts: { claim?: 'won' | 'lost'; mail?: 'ok' | 'fail' } = {},
  ) {
    const calls: string[] = [];
    const order = {
      id: 'po-1',
      tenantId,
      poNumber: 'PO-2026-0001',
      supplierId: acme.id,
      status: 'APPROVED',
      totalAmount: 210,
      currency: 'GBP',
      deletedAt: null,
    };
    const supplierRepo = {
      findOne: jest.fn(async () => ({
        ...acme,
        email: 'orders@papertree.test',
        contactName: 'Pat',
      })),
    };
    const orderRepo = { findOne: jest.fn(async () => order) };
    const organizations = { findOne: jest.fn(async () => ({ name: 'Acme' })) };
    const mail = {
      sendMail: jest.fn(async () => {
        calls.push('mail');
        if (opts.mail === 'fail') throw new Error('SMTP down');
      }),
    };
    const pdf = { generate: jest.fn(async () => Buffer.from('%PDF')) };
    const lifecycle = {
      markSent: jest.fn(async () => {
        calls.push('claim');
        if (opts.claim === 'lost') {
          throw new BadRequestException(
            'PO-2026-0001 is sent and cannot be sent.',
          );
        }
        return { ...order, status: 'SENT', sentAt };
      }),
      revertSent: jest.fn(async () => {
        calls.push('revert');
      }),
    };

    const service = new PurchasingService(
      supplierRepo as any,
      {} as any,
      orderRepo as any,
      {} as any,
      organizations as any,
      mail as any,
      pdf as any,
      lifecycle as any,
    );
    return { service, calls, mail, lifecycle };
  }

  it('claims the order as sent before emailing it', async () => {
    const { service, calls } = makeSendService();

    const saved = await service.sendToSupplier(tenantId, 'po-1');

    expect(saved.status).toBe('SENT');
    expect(calls).toEqual(['claim', 'mail']);
  });

  it('does not email when another request already claimed the send', async () => {
    // Two clicks on "send" would otherwise both pass the APPROVED check and
    // both email the supplier.
    const { service, mail } = makeSendService({ claim: 'lost' });

    await expect(
      service.sendToSupplier(tenantId, 'po-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('puts the order back to approved when the email fails', async () => {
    const { service, calls, lifecycle } = makeSendService({ mail: 'fail' });

    await expect(service.sendToSupplier(tenantId, 'po-1')).rejects.toThrow(
      'SMTP down',
    );
    expect(calls).toEqual(['claim', 'mail', 'revert']);
    expect(lifecycle.revertSent).toHaveBeenCalledWith(tenantId, 'po-1', sentAt);
  });
});

/**
 * Both lists sorted by a column many rows share (or leave null) and then
 * paged by offset. Postgres does not promise an order among ties, so a row
 * could appear on two pages and another on none.
 */
describe('PurchasingService — paging is stable when sort keys tie', () => {
  function recordingRepo() {
    const orderBys: [string, string | undefined][] = [];
    const qb: any = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'getManyAndCount') return async () => [[], 0];
          if (prop === 'orderBy' || prop === 'addOrderBy') {
            return (col: string, dir?: string) => {
              if (prop === 'orderBy') orderBys.length = 0;
              orderBys.push([col, dir]);
              return qb;
            };
          }
          return () => qb;
        },
      },
    );
    return { repo: { createQueryBuilder: () => qb }, orderBys };
  }

  it('breaks ties on the supplier id', async () => {
    const { repo, orderBys } = recordingRepo();
    const service = new PurchasingService(
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.listSuppliers(tenantId, {
      page: 2,
      limit: 20,
      sortBy: 'country',
      sortOrder: 'ASC',
    } as any);
    expect(orderBys).toEqual([
      ['s.country', 'ASC'],
      ['s.id', 'ASC'],
    ]);
  });

  it('breaks ties on the purchase order id', async () => {
    const { repo, orderBys } = recordingRepo();
    const service = new PurchasingService(
      {} as any,
      {} as any,
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.listPurchaseOrders(tenantId, {
      page: 2,
      limit: 20,
      sortBy: 'expectedDate',
      sortOrder: 'DESC',
    } as any);
    expect(orderBys).toEqual([
      ['po.expected_date', 'DESC'],
      ['po.id', 'ASC'],
    ]);
  });
});

/*
 * The web lists sort on the server now: each column they let you sort must be
 * a sort the API takes, mapped to a real column, with blanks last.
 */
describe('PurchasingService — sorting the columns the lists show', () => {
  function recordingRepo() {
    const orderBys: unknown[][] = [];
    const qb: any = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'getManyAndCount') return async () => [[], 0];
          if (prop === 'orderBy' || prop === 'addOrderBy') {
            return (...args: unknown[]) => {
              if (prop === 'orderBy') orderBys.length = 0;
              orderBys.push(args);
              return qb;
            };
          }
          return () => qb;
        },
      },
    );
    return { repo: { createQueryBuilder: () => qb }, orderBys };
  }
  const none = {} as any;

  it.each([
    ['contactName', 's.contact_name'],
    ['leadTimeDays', 's.lead_time_days'],
    ['currency', 's.currency'],
  ])('sorts suppliers by %s', async (sortBy, column) => {
    const { repo, orderBys } = recordingRepo();
    const service = new PurchasingService(
      repo as any,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
    );
    await service.listSuppliers(
      tenantId,
      supplierQuerySchema.parse({ sortBy, sortOrder: 'DESC' }),
    );
    expect(orderBys).toEqual([
      [column, 'DESC', 'NULLS LAST'],
      ['s.id', 'ASC'],
    ]);
  });

  it.each([
    ['poNumber', 'po.po_number'],
    ['supplierName', 'po.supplier_name'],
    ['status', 'po.status'],
  ])('sorts purchase orders by %s', async (sortBy, column) => {
    const { repo, orderBys } = recordingRepo();
    const service = new PurchasingService(
      none,
      none,
      repo as any,
      none,
      none,
      none,
      none,
      none,
    );
    await service.listPurchaseOrders(
      tenantId,
      purchaseOrderQuerySchema.parse({ sortBy, sortOrder: 'ASC' }),
    );
    expect(orderBys).toEqual([
      [column, 'ASC', 'NULLS LAST'],
      ['po.id', 'ASC'],
    ]);
  });

  it('refuses a sort that is not on the list', () => {
    expect(() => supplierQuerySchema.parse({ sortBy: 'notes' })).toThrow();
    expect(() =>
      purchaseOrderQuerySchema.parse({ sortBy: 'po_number; DROP TABLE x' }),
    ).toThrow();
  });
});

describe('PurchasingService — suggestFromQuote', () => {
  it('buys goods from the supplier they were quoted from, less what the job already ordered', async () => {
    const suppliers: Record<string, any> = {
      quoted: { id: 'quoted', companyName: 'Sample Glass', currency: 'USD' },
      usual: { id: 'usual', companyName: 'Sample Other', currency: 'AED' },
    };
    const prices = [
      { supplierId: 'usual', unitCost: 2, isPreferred: true },
      { supplierId: 'quoted', unitCost: 0.42, isPreferred: false },
    ];
    const service = new PurchasingService(
      {
        findOne: jest.fn(async ({ where }: any) => suppliers[where.id]),
        manager: {
          getRepository: () => ({
            findOne: jest.fn(async () => ({ baseCurrency: 'AED' })),
          }),
        },
      } as any,
      {
        findOne: jest.fn(async ({ where }: any) =>
          prices.find((p) =>
            where.supplierId
              ? p.supplierId === where.supplierId
              : p.isPreferred,
          ),
        ),
      } as any,
      {
        find: jest.fn(async () => [
          {
            status: 'SENT',
            lines: [
              { materialId: 'jar', qtyOrdered: 4000, qtyReceived: 0 },
              { materialId: 'lid', qtyOrdered: 500, qtyReceived: 0 },
            ],
          },
        ]),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const need = (materialId: string | null, materialName: string, n: number) =>
      ({
        materialId,
        materialName,
        uom: 'EACH',
        purchaseUnits: n,
        estimatedUnitCost: 0,
        supplierId: 'quoted',
      }) as const;
    const result = await service.suggestFromQuote(
      tenantId,
      [
        need('jar', 'Glass jar', 10000),
        need('lid', 'Lid', 500),
        need(null, 'Ribbon', 4),
      ],
      'so-1',
    );
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      supplierName: 'Sample Glass',
      currency: 'USD',
    });
    expect(result.orders[0].lines).toEqual([
      expect.objectContaining({ materialId: 'jar', qtyOrdered: 6000 }),
    ]);
    expect(result.ordered.map((o) => o.materialName)).toEqual([
      'Glass jar',
      'Lid',
    ]);
    expect(result.unsourced).toEqual([
      expect.objectContaining({
        materialId: null,
        materialName: 'Ribbon',
        reason: expect.stringMatching(/not kept in stock/),
      }),
    ]);
  });

  it('says on the line when a supplier minimum raised the quantity', async () => {
    const supplier = {
      id: 'sup-foil',
      tenantId,
      companyName: 'Foil Works',
      currency: 'AED',
      leadTimeDays: 7,
      deletedAt: null,
    };
    const service = new PurchasingService(
      {
        findOne: jest.fn(async () => supplier),
        manager: {
          getRepository: () => ({
            findOne: jest.fn(async () => ({ baseCurrency: 'AED' })),
          }),
        },
      } as any,
      {
        findOne: jest.fn(async ({ where }: any) =>
          where.materialId === 'mat-foil'
            ? { supplierId: 'sup-foil', unitCost: 0.5, minOrderQty: 1000 }
            : { supplierId: 'sup-foil', unitCost: 2, minOrderQty: 10 },
        ),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const result = await service.suggestFromQuote(tenantId, [
      {
        materialId: 'mat-foil',
        materialName: 'Gold foil',
        uom: 'M',
        purchaseUnits: 22,
      },
      {
        materialId: 'mat-board',
        materialName: 'Board',
        uom: 'SHEET',
        purchaseUnits: 40,
      },
    ] as any);

    const [foil, board] = result.orders[0].lines;
    expect(foil).toMatchObject({
      qtyOrdered: 1000,
      qtyNeeded: 22,
      roundedUpToMoq: true,
      surplusQty: 978,
      lineTotal: 500,
    });
    expect(foil.note).toMatch(
      /Needed 22 m; raised to Foil Works's minimum order of 1,000 m \(978 m more than needed\)/,
    );
    expect(board).toMatchObject({
      qtyOrdered: 40,
      qtyNeeded: 40,
      roundedUpToMoq: false,
      surplusQty: 0,
    });
    expect(board.note).toBeUndefined();
  });
});

describe('PurchasingService — list search is literal', () => {
  function capturingRepo() {
    const params: unknown[] = [];
    const w: any = {
      where: (_c: string, p?: Record<string, unknown>) => {
        if (p) params.push(...Object.values(p));
        return w;
      },
      orWhere: (_c: string, p?: Record<string, unknown>) => {
        if (p) params.push(...Object.values(p));
        return w;
      },
    };
    const qb: any = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'getManyAndCount') return async () => [[], 0];
          if (prop === 'andWhere') {
            return (cond: any, p?: Record<string, unknown>) => {
              if (cond && typeof cond.whereFactory === 'function') {
                cond.whereFactory(w);
              } else if (p) params.push(...Object.values(p));
              return qb;
            };
          }
          return () => qb;
        },
      },
    );
    return { repo: { createQueryBuilder: () => qb }, params };
  }

  it('escapes % and _ in a supplier search', async () => {
    const { repo, params } = capturingRepo();
    const service = new PurchasingService(
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.listSuppliers(tenantId, {
      page: 1,
      limit: 20,
      search: '100%_co',
      sortBy: 'companyName',
      sortOrder: 'ASC',
    } as any);
    expect(params).toContain('%100\\%\\_co%');
    expect(params).not.toContain('%100%_co%');
  });

  it('escapes % and _ in a purchase order search', async () => {
    const { repo, params } = capturingRepo();
    const service = new PurchasingService(
      {} as any,
      {} as any,
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.listPurchaseOrders(tenantId, {
      page: 1,
      limit: 20,
      search: 'PO_2026',
      sortBy: 'createdAt',
      sortOrder: 'DESC',
    } as any);
    expect(params).toContain('%PO\\_2026%');
  });
});
