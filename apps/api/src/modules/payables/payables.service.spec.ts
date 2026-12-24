import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  PERMISSIONS,
  UAE_STARTER_CODES,
  UAE_STARTER_RULES,
  billQuerySchema,
  buildVat201,
  treatmentIsReverseCharge,
  utcToday,
} from '@saas/shared';
import { PayablesService } from './payables.service';
import { TaxService } from '../tax/tax.service';
import { carryLandedCost } from '../inventory/landed-cost';

jest.mock('../inventory/landed-cost', () => ({
  carryLandedCost: jest.fn(),
}));

const tenantId = '11111111-1111-1111-1111-111111111111';
const APPROVER = [PERMISSIONS.BILL_APPROVE];
const ALL = [
  PERMISSIONS.BILL_APPROVE,
  PERMISSIONS.BILL_APPROVE_VARIANCE,
  PERMISSIONS.BILL_PAY,
];

interface Seed {
  account?: Record<string, unknown>;
  bill?: any;
  orderLine?: any;
  billedElsewhere?: number;
  tolerance?: number;
  existingBills?: any[];
  savedSchedules?: any[];
  prepaid?: any;
  fxRate?: number;
  taxCode?: any;
  /** A real TaxService in place of the stub, for the defaulting tests. */
  tax?: any;
}

function draftBill(overrides: any = {}) {
  return {
    id: 'bill-1',
    tenantId,
    billNumber: 'BILL-2026-0001',
    currency: 'GBP',
    fxRate: 1,
    supplierName: 'Papertree Ltd',
    purchaseOrderId: null,
    status: 'DRAFT',
    billDate: new Date('2026-09-01'),
    totalAmount: 0,
    paidAmount: 0,
    taxAmount: 0,
    deletedAt: null,
    lines: [],
    ...overrides,
  };
}

function makeService(seed: Seed = {}) {
  const orderLine = seed.orderLine ?? {
    id: 'pol-1',
    tenantId,
    purchaseOrderId: 'po-1',
    description: 'Board',
    unitCost: 0.42,
    qtyReceived: 500,
    qtyOrdered: 500,
  };

  const bill: any = seed.bill ?? {
    id: 'bill-1',
    tenantId,
    billNumber: 'BILL-2026-0001',
    currency: 'GBP',
    fxRate: 1,
    supplierName: 'Papertree Ltd',
    purchaseOrderId: 'po-1',
    status: 'DRAFT',
    billDate: new Date('2026-09-01'),
    totalAmount: 210,
    paidAmount: 0,
    taxAmount: 0,
    deletedAt: null,
    lines: [
      {
        purchaseOrderLineId: 'pol-1',
        description: 'Board',
        qty: 500,
        unitCost: 0.42,
        orderUnitCost: 0.42,
      },
    ],
  };

  const saved: Record<string, any[]> = {
    journal: [],
    payments: [],
    queries: [],
  };

  const qb = (name = '') => {
    const b: any = {
      innerJoin: () => b,
      select: () => b,
      addSelect: () => b,
      where: () => b,
      andWhere: () => b,
      groupBy: () => b,
      orderBy: () => b,
      setLock: () => b,
      getRawMany: async () =>
        seed.billedElsewhere
          ? [{ orderLineId: 'pol-1', qty: String(seed.billedElsewhere) }]
          : [],
      getOne: async () => (name === 'FxRate' ? { rate: seed.fxRate } : bill),
      getMany: async () => [orderLine],
    };
    return b;
  };

  const repo = (name: string) => ({
    findOne: jest.fn(async ({ where }: any) => {
      if (name === 'Organization') return { id: tenantId, baseCurrency: 'GBP' };
      if (name === 'Supplier')
        return {
          id: 'sup-1',
          companyName: 'Papertree Ltd',
          currency: 'GBP',
          paymentTermsDays: 30,
        };
      if (name === 'PurchaseOrder')
        return {
          id: 'po-1',
          poNumber: 'PO-1',
          supplierId: 'sup-1',
          supplierName: 'Papertree Ltd',
        };
      if (name === 'PurchasePolicyEntity')
        return seed.tolerance == null
          ? null
          : { varianceTolerancePct: seed.tolerance };
      if (name === 'FinanceAccount')
        return (
          seed.account ?? { id: 'acc-1', name: 'Operating Bank', tenantId }
        );
      if (name === 'TaxCode') return seed.taxCode ?? null;
      if (name === 'SupplierBill') {
        if (where.supplierInvoiceNumber) {
          return (
            (seed.existingBills ?? []).find(
              (b) => b.supplierInvoiceNumber === where.supplierInvoiceNumber,
            ) ?? null
          );
        }
        return where.id === bill.id ? bill : null;
      }
      return null;
    }),
    find: jest.fn(async () =>
      name === 'PurchaseOrderLine'
        ? [orderLine]
        : name === 'SupplierBillLine'
          ? bill.lines
          : [],
    ),
    create: jest.fn((dto: any) => ({ id: `${name}-new`, ...dto })),
    save: jest.fn(async (row: any) => {
      if (name === 'JournalEntry') saved.journal.push(row);
      if (name === 'BillPayment') saved.payments.push(row);
      if (name === 'PrepaidSchedule') seed.savedSchedules?.push(row);
      return row;
    }),
    createQueryBuilder: jest.fn(() => qb(name)),
  });

  const manager: any = {
    getRepository: jest.fn((entity: any) => repo(entity?.name ?? entity)),
    query: jest.fn(async (sql: string, params: any[]) => {
      saved.queries.push({ sql, params });
      if (sql.includes('tenant_sequences')) return [{ current_value: 1 }];
      return [];
    }),
  };

  const ledger = {
    resolveLines: jest.fn(
      async (_t: string, lines: any[], _m?: any, rate = 1) =>
        lines.map((l) => ({
          ledgerAccountId: `l-${l.role ?? l.financeAccountId}`,
          ledgerAccountCode: '0',
          ...l,
          debit: Math.round(l.debit * rate * 100) / 100,
          credit: Math.round(l.credit * rate * 100) / 100,
        })),
    ),
  };

  const service = new PayablesService(
    repo('SupplierBill') as any,
    repo('BillPayment') as any,
    ledger as any,
    { manager, transaction: jest.fn(async (cb: any) => cb(manager)) } as any,
    seed.tax ??
      ({
        findCode: jest.fn(async (_t: string, id: string) =>
          seed.taxCode?.id === id ? seed.taxCode : { id },
        ),
        purchaseCodeForSupplier: jest.fn(async () => null),
        purchaseCodeForBill: jest.fn(async () => null),
      } as any),
    {
      notifyHolders: jest.fn(async () => 0),
      resolve: jest.fn(async () => undefined),
    } as any,
    seed.prepaid ??
      ({ releaseSchedule: jest.fn(async () => undefined) } as any),
  );

  return { service, bill, saved, ledger, manager };
}

describe('PayablesService.approve', () => {
  it('posts a matched bill: Dr GRNI, Cr payables', async () => {
    const { service, bill, saved } = makeService();

    await service.approve(tenantId, 'bill-1', {
      userId: 'u',
      permissions: APPROVER,
    });

    expect(bill.status).toBe('APPROVED');
    expect(bill.matchStatus).toBe('MATCHED');
    expect(bill.varianceApproved).toBe(false);
    expect(saved.journal[0].referenceType).toBe('BILL');
    expect(saved.journal[0].lines.map((l: any) => l.role)).toEqual([
      'GRNI',
      'ACCOUNTS_PAYABLE',
    ]);
  });

  it('refuses a price variance without the variance permission, naming the prices', async () => {
    const { service, bill } = makeService({ tolerance: 0.05 });
    bill.lines[0].unitCost = 0.4536; // 8% over
    bill.totalAmount = 226.8;

    await expect(
      service.approve(tenantId, 'bill-1', {
        userId: 'u',
        permissions: APPROVER,
      }),
    ).rejects.toThrow(/8\.0% above the ordered 0\.4200/);
    expect(bill.status).toBe('DRAFT');
  });

  it('approves the same variance for someone allowed to accept it, and records that it was a decision', async () => {
    const { service, bill, saved } = makeService({ tolerance: 0.05 });
    bill.lines[0].unitCost = 0.4536;
    bill.totalAmount = 226.8;

    await service.approve(tenantId, 'bill-1', {
      userId: 'u',
      permissions: ALL,
    });

    expect(bill.status).toBe('APPROVED');
    expect(bill.varianceApproved).toBe(true);
    // The difference lands in price variance so GRNI still clears at 210.
    expect(
      saved.journal[0].lines.find((l: any) => l.role === 'GRNI').debit,
    ).toBe(210);
    expect(
      saved.journal[0].lines.find((l: any) => l.role === 'COGS').debit,
    ).toBe(16.8);
  });

  it('refuses goods already billed elsewhere even for someone allowed to accept variances', async () => {
    // The case staging caught: the variance permission must not turn a second
    // bill for the same goods into an approved liability.
    const { service, bill, saved } = makeService({ billedElsewhere: 500 });

    await expect(
      service.approve(tenantId, 'bill-1', { userId: 'u', permissions: ALL }),
    ).rejects.toThrow(/nothing left to bill/);
    expect(bill.status).toBe('DRAFT');
    expect(saved.journal).toHaveLength(0);
  });

  it('refuses a bill for goods already billed and approved elsewhere', async () => {
    const { service } = makeService({ billedElsewhere: 500 });

    await expect(
      service.approve(tenantId, 'bill-1', {
        userId: 'u',
        permissions: APPROVER,
      }),
    ).rejects.toThrow(/nothing left to bill/);
  });

  it('refuses without the approve permission before touching anything', async () => {
    const { service, saved } = makeService();

    await expect(
      service.approve(tenantId, 'bill-1', { userId: 'u', permissions: [] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(saved.journal).toHaveLength(0);
  });

  it('will not approve a bill twice', async () => {
    const { service, bill } = makeService();
    bill.status = 'APPROVED';

    await expect(
      service.approve(tenantId, 'bill-1', { userId: 'u', permissions: ALL }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PayablesService.recordPayment', () => {
  const approved = () => {
    const ctx = makeService();
    ctx.bill.status = 'APPROVED';
    return ctx;
  };

  it('pays the remaining balance by default, moves cash atomically, and posts Dr payables / Cr cash', async () => {
    const { service, bill, saved } = approved();

    await service.recordPayment(tenantId, 'bill-1', 'u', {
      financeAccountId: 'acc-1',
      reference: null,
    });

    expect(bill.status).toBe('PAID');
    expect(bill.paidAmount).toBe(210);
    // A relative UPDATE, never a read-modify-write that loses a concurrent payment.
    const update = saved.queries.find((q) =>
      q.sql.includes('UPDATE "finance_accounts"'),
    );
    expect(update.sql).toContain('"balance" = "balance" - $1');
    expect(update.params[0]).toBe(210);
    expect(
      saved.journal[0].lines.map((l: any) => (l.debit > 0 ? 'Dr' : 'Cr')),
    ).toEqual(['Dr', 'Cr']);
  });

  it('refuses a payment dated before the bill, and says which date to use', async () => {
    const { service, bill, saved } = approved();

    await expect(
      service.recordPayment(tenantId, 'bill-1', 'u', {
        financeAccountId: 'acc-1',
        reference: null,
        paidAt: new Date('2026-08-20'),
      }),
    ).rejects.toThrow(
      'BILL-2026-0001 is dated 2026-09-01, so a payment on it cannot be dated 2026-08-20. Use 2026-09-01 or later.',
    );
    expect(bill.paidAmount).toBe(0);
    expect(saved.journal).toHaveLength(0);
    expect(saved.queries).toHaveLength(0);
  });

  it('accepts a payment dated the bill date, and posts it on that date', async () => {
    const { service, bill, saved } = approved();

    await service.recordPayment(tenantId, 'bill-1', 'u', {
      financeAccountId: 'acc-1',
      reference: null,
      paidAt: new Date('2026-09-01'),
    });

    expect(bill.status).toBe('PAID');
    expect(saved.journal[0].entryDate).toEqual(new Date('2026-09-01'));
  });

  it('refuses to pay from a cash box that does not hold enough', async () => {
    const { service, bill, saved } = makeService({
      account: {
        id: 'acc-1',
        tenantId,
        name: 'Petty cash',
        accountType: 'CASH',
        currency: 'GBP',
        balance: 100,
      },
    });
    bill.status = 'APPROVED';

    await expect(
      service.recordPayment(tenantId, 'bill-1', 'u', {
        financeAccountId: 'acc-1',
        reference: null,
      }),
    ).rejects.toThrow(/Petty cash holds GBP 100\.00/);
    expect(bill.paidAmount).toBe(0);
    expect(saved.queries).toHaveLength(0);
  });

  it('marks a part payment PARTIALLY_PAID', async () => {
    const { service, bill } = approved();

    await service.recordPayment(tenantId, 'bill-1', 'u', {
      financeAccountId: 'acc-1',
      amount: 100,
      reference: null,
    });

    expect(bill.status).toBe('PARTIALLY_PAID');
    expect(bill.paidAmount).toBe(100);
  });

  it('refuses to overpay, and says what is outstanding', async () => {
    const { service } = approved();

    await expect(
      service.recordPayment(tenantId, 'bill-1', 'u', {
        financeAccountId: 'acc-1',
        amount: 250,
        reference: null,
      }),
    ).rejects.toThrow(/210\.00 outstanding/);
  });

  it('refuses to pay a bill that has not been approved', async () => {
    const { service } = makeService();

    await expect(
      service.recordPayment(tenantId, 'bill-1', 'u', {
        financeAccountId: 'acc-1',
        reference: null,
      }),
    ).rejects.toThrow(/draft and cannot be paid/);
  });
});

describe('PayablesService.create', () => {
  it('refuses the same supplier invoice entered twice', async () => {
    // The commonest way to pay a supplier twice.
    const { service } = makeService({
      existingBills: [
        { supplierInvoiceNumber: 'INV-9001', billNumber: 'BILL-2026-0007' },
      ],
    });

    await expect(
      service.create(tenantId, 'u', {
        supplierId: 'sup-1',
        purchaseOrderId: null,
        supplierInvoiceNumber: 'INV-9001',
        billDate: new Date('2026-09-01'),
        dueDate: null,
        taxAmount: 0,
        taxCodeId: null,
        notes: null,
        lines: [
          {
            purchaseOrderLineId: null,
            description: 'Rent',
            qty: 1,
            unitCost: 1500,
            category: null,
            servicePeriodStart: null,
            servicePeriodEnd: null,
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('keeps category and service period on a non-order line', async () => {
    const { service } = makeService();
    const bill = await service.create(tenantId, null, {
      supplierId: 'sup-1',
      purchaseOrderId: null,
      supplierInvoiceNumber: 'INV-2',
      billDate: new Date('2026-09-01T00:00:00Z'),
      dueDate: null,
      taxAmount: 0,
      taxCodeId: null,
      notes: null,
      lines: [
        {
          purchaseOrderLineId: null,
          description: 'Lease',
          qty: 1,
          unitCost: 1200,
          category: 'Rent & premises',
          servicePeriodStart: '2026-01-01',
          servicePeriodEnd: '2026-12-31',
        },
      ],
    });
    expect(bill.lines[0]).toEqual(
      expect.objectContaining({
        category: 'Rent & premises',
        servicePeriodStart: '2026-01-01',
        servicePeriodEnd: '2026-12-31',
      }),
    );
  });

  it('defaults the due date from the supplier’s payment terms', async () => {
    const { service } = makeService();

    const bill = await service.create(tenantId, 'u', {
      supplierId: 'sup-1',
      purchaseOrderId: null,
      supplierInvoiceNumber: 'INV-1',
      billDate: new Date('2026-09-01T00:00:00Z'),
      dueDate: null,
      taxAmount: 0,
      taxCodeId: null,
      notes: null,
      lines: [
        {
          purchaseOrderLineId: null,
          description: 'Rent',
          qty: 1,
          unitCost: 1500,
          category: null,
          servicePeriodStart: null,
          servicePeriodEnd: null,
        },
      ],
    });

    expect(bill.dueDate?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(bill.matchStatus).toBe('UNMATCHED');
    expect(bill.status).toBe('DRAFT');
  });
});

describe('PayablesService transitions', () => {
  it('will not cancel an approved bill, which has already posted', async () => {
    const { service, bill } = makeService();
    bill.status = 'APPROVED';
    await expect(service.cancel(tenantId, 'bill-1')).rejects.toThrow(
      /approved and cannot be cancelled/,
    );
  });

  it('disputes a draft and records why', async () => {
    const { service, bill } = makeService();
    await service.dispute(tenantId, 'bill-1', 'Price does not match quote');
    expect(bill.status).toBe('DISPUTED');
    expect(bill.disputeReason).toBe('Price does not match quote');
  });
});

describe('spread lines', () => {
  const approver = { userId: 'u1', permissions: APPROVER };

  it('creates a prepaid schedule on approval', async () => {
    const saved: any[] = [];
    const { service } = makeService({
      savedSchedules: saved,
      bill: draftBill({
        lines: [
          {
            id: 'l1',
            description: 'Lease',
            qty: 1,
            unitCost: 120000,
            lineTotal: 120000,
            category: 'Rent & premises',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-12-31',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    expect(saved).toEqual([
      expect.objectContaining({
        billLineId: 'l1',
        expenseRole: 'RENT',
        totalBase: 120000,
        firstMonth: '2026-01-01',
        months: 12,
      }),
    ]);
  });

  it('releases the months already begun as soon as the bill is approved', async () => {
    const release = jest.fn(async () => undefined);
    const { service } = makeService({
      prepaid: { releaseSchedule: release },
      bill: draftBill({
        lines: [
          {
            id: 'l1',
            description: 'Lease',
            qty: 1,
            unitCost: 120000,
            lineTotal: 120000,
            category: 'Rent & premises',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-12-31',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    expect(release).toHaveBeenCalledWith(
      expect.objectContaining({ billLineId: 'l1', months: 12 }),
      utcToday(),
    );
  });

  it('keeps the approval when the release fails; the nightly run tries again', async () => {
    const { service } = makeService({
      prepaid: {
        releaseSchedule: jest.fn(async () => Promise.reject(new Error('down'))),
      },
      bill: draftBill({
        lines: [
          {
            id: 'l1',
            description: 'Lease',
            qty: 1,
            unitCost: 1200,
            lineTotal: 1200,
            category: 'Rent & premises',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-12-31',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    const bill = await service.approve(tenantId, 'bill-1', approver);
    expect(bill.status).toBe('APPROVED');
  });

  it("schedule total uses the bill's fx rate", async () => {
    const saved: any[] = [];
    const { service } = makeService({
      savedSchedules: saved,
      fxRate: 3.6725,
      bill: draftBill({
        currency: 'USD',
        lines: [
          {
            id: 'l1',
            description: 'Policy',
            qty: 1,
            unitCost: 1000,
            lineTotal: 1000,
            category: 'Insurance',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-06-30',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    expect(saved[0].totalBase).toBe(3672.5);
  });

  it('creates no schedule for a single-month line', async () => {
    const saved: any[] = [];
    const { service } = makeService({
      savedSchedules: saved,
      bill: draftBill({
        lines: [
          {
            id: 'l1',
            description: 'Rent Mar',
            qty: 1,
            unitCost: 10000,
            lineTotal: 10000,
            category: 'Rent & premises',
            servicePeriodStart: '2026-03-01',
            servicePeriodEnd: '2026-03-31',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    expect(saved).toHaveLength(0);
  });

  it('finds the prepaid debit by role, not by a line labelled "Prepaid expenses"', async () => {
    const saved: any[] = [];
    const { service } = makeService({
      savedSchedules: saved,
      bill: draftBill({
        lines: [
          // An ordinary expense whose category happens to read "Prepaid expenses", posted first.
          {
            id: 'l0',
            description: 'Odd label',
            qty: 1,
            unitCost: 500,
            lineTotal: 500,
            category: 'Prepaid expenses',
            servicePeriodStart: null,
            servicePeriodEnd: null,
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
          {
            id: 'l1',
            description: 'Lease',
            qty: 1,
            unitCost: 1200,
            lineTotal: 1200,
            category: 'Rent & premises',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-12-31',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    expect(saved).toEqual([
      expect.objectContaining({ billLineId: 'l1', totalBase: 1200 }),
    ]);
  });

  it('keeps schedule totals equal to the combined prepaid debit', async () => {
    const saved: any[] = [];
    const { service, saved: out } = makeService({
      savedSchedules: saved,
      fxRate: 3.6725,
      bill: draftBill({
        currency: 'USD',
        lines: [
          {
            id: 'l1',
            description: 'A',
            qty: 1,
            unitCost: 0.13,
            lineTotal: 0.13,
            category: 'Insurance',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-06-30',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
          {
            id: 'l2',
            description: 'B',
            qty: 1,
            unitCost: 0.13,
            lineTotal: 0.13,
            category: 'Insurance',
            servicePeriodStart: '2026-01-01',
            servicePeriodEnd: '2026-06-30',
            purchaseOrderLineId: null,
            orderUnitCost: null,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', approver);
    const debit = out.journal[0].lines.find(
      (l: any) => l.accountName === 'Prepaid expenses',
    ).debit;
    const sum = saved.reduce((t, r) => t + r.totalBase, 0);
    expect(saved).toHaveLength(2);
    expect(Math.round(sum * 100)).toBe(Math.round(debit * 100));
  });
});

describe('supplier VAT on a reverse-charge or import bill', () => {
  const reverseCharge = {
    id: 'rc',
    tenantId,
    code: 'RC',
    kind: 'PURCHASE',
    rate: 5,
    isReverseCharge: true,
    treatment: 'REVERSE_CHARGE',
  };
  const input = (taxAmount: number) => ({
    supplierId: 'sup-1',
    purchaseOrderId: null,
    supplierInvoiceNumber: 'INV-RC',
    billDate: new Date('2026-09-01T00:00:00Z'),
    dueDate: null,
    taxAmount,
    taxCodeId: 'rc',
    notes: null,
    salesOrderId: null,
    lines: [
      {
        purchaseOrderLineId: null,
        description: 'Cloud hosting',
        qty: 1,
        unitCost: 1000,
        category: null,
        servicePeriodStart: null,
        servicePeriodEnd: null,
      },
    ],
  });

  it('refuses a typed tax amount, which would be reclaimed on top of the self-assessed VAT', async () => {
    const { service } = makeService({ taxCode: reverseCharge });
    await expect(service.create(tenantId, 'u', input(50))).rejects.toThrow(
      /RC is a reverse-charge or import tax code/,
    );
    await expect(
      service.create(tenantId, 'u', input(50)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('takes the bill with no tax typed', async () => {
    const { service } = makeService({ taxCode: reverseCharge });
    const bill = await service.create(tenantId, 'u', input(0));
    expect(bill.taxCodeId).toBe('rc');
  });

  it('will not approve a draft that already carries the tax, and posts nothing', async () => {
    const { service, saved } = makeService({
      taxCode: reverseCharge,
      bill: draftBill({
        taxCodeId: 'rc',
        subtotalAmount: 1000,
        taxAmount: 50,
        totalAmount: 1050,
        lines: [{ description: 'Cloud hosting', qty: 1, unitCost: 1000 }],
      }),
    });
    await expect(
      service.approve(tenantId, 'bill-1', { userId: 'u', permissions: ALL }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(saved.journal).toHaveLength(0);
  });
});

/*
 * The bills list is paged, and the web app searched only the page it had
 * loaded, so a bill past the first hundred could not be found at all.
 */
describe('PayablesService.list search', () => {
  function listWith(query: Record<string, unknown>) {
    const findAndCount = jest.fn(async () => [[], 0]);
    const service = new PayablesService(
      { findAndCount } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return service
      .list(tenantId, billQuerySchema.parse(query))
      .then(() => (findAndCount.mock.calls[0] as any[])[0]);
  }

  it('matches the bill number, the supplier invoice number or the supplier', async () => {
    const { where } = await listWith({ search: 'paper', status: 'APPROVED' });

    expect(where).toHaveLength(3);
    for (const branch of where) {
      expect(branch).toMatchObject({ tenantId, status: 'APPROVED' });
    }
    const searched = where.map((b: any) =>
      Object.keys(b).find(
        (k) => !['tenantId', 'deletedAt', 'status'].includes(k),
      ),
    );
    expect(searched).toEqual([
      'billNumber',
      'supplierInvoiceNumber',
      'supplierName',
    ]);
    expect(where[2].supplierName.value).toBe('%paper%');
  });

  it('takes % and _ in the term literally', async () => {
    const { where } = await listWith({ search: '50%_off' });
    expect(where[0].billNumber.value).toBe('%50\\%\\_off%');
  });

  it('pages without a search as before', async () => {
    const { where, skip, take } = await listWith({ page: 3, limit: 50 });
    expect(Array.isArray(where)).toBe(false);
    expect(skip).toBe(100);
    expect(take).toBe(50);
  });
});

/*
 * Bills had one fixed order (bill date, newest first) and nothing to break
 * ties, so bills sharing a date could repeat or vanish across pages, and the
 * web list could only sort the 25 rows it had.
 */
describe('PayablesService.list sorting', () => {
  async function orderFor(query: Record<string, unknown>) {
    const findAndCount = jest.fn(async () => [[], 0]);
    const service = new PayablesService(
      { findAndCount } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await service.list(tenantId, billQuerySchema.parse(query));
    return (findAndCount.mock.calls[0] as any[])[0].order;
  }

  it('keeps newest bill date first by default, with the id breaking ties', async () => {
    const order = await orderFor({});
    expect(order).toEqual({
      billDate: { direction: 'DESC', nulls: 'LAST' },
      id: 'ASC',
    });
    expect(Object.keys(order)).toEqual(['billDate', 'id']);
  });

  it('sorts by a column the list shows, blanks last', async () => {
    expect(await orderFor({ sortBy: 'dueDate', sortOrder: 'ASC' })).toEqual({
      dueDate: { direction: 'ASC', nulls: 'LAST' },
      id: 'ASC',
    });
    expect(
      await orderFor({ sortBy: 'supplierName', sortOrder: 'DESC' }),
    ).toMatchObject({
      supplierName: { direction: 'DESC' },
    });
  });

  it('refuses a sort that is not on the list', () => {
    expect(() => billQuerySchema.parse({ sortBy: 'notes' })).toThrow();
    expect(() => billQuerySchema.parse({ sortOrder: 'sideways' })).toThrow();
  });
});

/*
 * A UAE VAT-registered business buying from a supplier in China. Goods it
 * ordered are imports (VAT201 Box 6); a service with no order is a reverse
 * charge (Box 3). The purchase rules alone see only the supplier's country.
 */
describe('default tax code on a foreign supplier bill (UAE)', () => {
  const codes = UAE_STARTER_CODES.map((c) => ({
    id: `${c.kind.toLowerCase()}-${c.code.toLowerCase()}`,
    tenantId,
    ...c,
    isReverseCharge: treatmentIsReverseCharge(c.treatment),
    isActive: true,
    ledgerAccountId: null,
  }));
  const rules = UAE_STARTER_RULES.map((r, i) => ({
    id: `rule-${i}`,
    tenantId,
    kind: r.kind,
    country: r.country,
    requiresTaxId: false,
    taxCodeId: `${r.kind.toLowerCase()}-${r.code.toLowerCase()}`,
    priority: 0,
  }));
  const filtered = (rows: any[]) => ({
    find: jest.fn(async ({ where }: any = {}) =>
      rows.filter((row) =>
        Object.entries(where ?? {}).every(([k, v]) => row[k] === v),
      ),
    ),
    findOne: jest.fn(
      async ({ where }: any) =>
        rows.find((row) =>
          Object.entries(where ?? {}).every(([k, v]) => row[k] === v),
        ) ?? null,
    ),
  });
  const uaeTax = () =>
    new TaxService(
      filtered(codes) as any,
      filtered(rules) as any,
      filtered([]) as any,
      filtered([
        {
          id: 'sup-1',
          tenantId,
          companyName: 'Shenzhen Foil Co',
          country: 'CN',
          taxId: null,
          vatStatus: 'OUTSIDE_UAE',
        },
      ]) as any,
      filtered([]) as any,
      filtered([]) as any,
      filtered([]) as any,
      filtered([]) as any,
      filtered([
        {
          id: tenantId,
          country: 'AE',
          taxId: '100123456700003',
          baseCurrency: 'AED',
        },
      ]) as any,
      filtered([]) as any,
    );

  const bill = (over: any) => ({
    supplierId: 'sup-1',
    purchaseOrderId: null,
    supplierInvoiceNumber: 'CN-1',
    billDate: new Date('2026-09-01T00:00:00Z'),
    dueDate: null,
    taxAmount: 0,
    taxCodeId: null,
    notes: null,
    salesOrderId: null,
    ...over,
  });

  it('defaults a bill for ordered materials to IM, import of goods', async () => {
    const { service } = makeService({
      tax: uaeTax(),
      orderLine: {
        id: 'pol-1',
        tenantId,
        purchaseOrderId: 'po-1',
        materialId: 'mat-foil',
        description: 'Gold foil',
        unitCost: 0.5,
        qtyReceived: 1000,
        qtyOrdered: 1000,
      },
    });
    const created = await service.create(
      tenantId,
      'u',
      bill({
        purchaseOrderId: 'po-1',
        lines: [
          {
            purchaseOrderLineId: 'pol-1',
            description: 'Gold foil',
            qty: 1000,
            unitCost: 0.5,
            category: null,
            servicePeriodStart: null,
            servicePeriodEnd: null,
          },
        ],
      }),
    );
    expect(created.taxCodeId).toBe('purchase-im');
  });

  it('keeps reverse charge for a service with no order', async () => {
    const { service } = makeService({ tax: uaeTax() });
    const created = await service.create(
      tenantId,
      'u',
      bill({
        supplierInvoiceNumber: 'CN-2',
        lines: [
          {
            purchaseOrderLineId: null,
            description: 'Artwork design service',
            qty: 1,
            unitCost: 400,
            category: null,
            servicePeriodStart: null,
            servicePeriodEnd: null,
          },
        ],
      }),
    );
    expect(created.taxCodeId).toBe('purchase-rc');
  });

  it('never overrides a code chosen on the bill', async () => {
    const { service } = makeService({
      tax: uaeTax(),
      orderLine: {
        id: 'pol-1',
        tenantId,
        purchaseOrderId: 'po-1',
        materialId: 'mat-foil',
        description: 'Gold foil',
        unitCost: 0.5,
        qtyReceived: 1000,
        qtyOrdered: 1000,
      },
    });
    const created = await service.create(
      tenantId,
      'u',
      bill({
        supplierInvoiceNumber: 'CN-3',
        purchaseOrderId: 'po-1',
        taxCodeId: 'purchase-rc',
        lines: [
          {
            purchaseOrderLineId: 'pol-1',
            description: 'Gold foil',
            qty: 1000,
            unitCost: 0.5,
            category: null,
            servicePeriodStart: null,
            servicePeriodEnd: null,
          },
        ],
      }),
    );
    expect(created.taxCodeId).toBe('purchase-rc');
  });

  it('keeps reverse charge for a forwarder abroad whose duty and freight go into an order’s stock', async () => {
    const landedPo = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
    const { service, manager } = makeService({ tax: uaeTax() });
    const original = manager.getRepository.getMockImplementation();
    manager.getRepository.mockImplementation((entity: any) => {
      const repo = original(entity);
      if ((entity?.name ?? entity) === 'PurchaseOrder') {
        repo.find = jest.fn(async () => [
          { id: landedPo, poNumber: 'PO-7', status: 'RECEIVED' },
        ]);
      }
      return repo;
    });
    const created = await service.create(
      tenantId,
      'u',
      bill({
        supplierInvoiceNumber: 'CN-4',
        landedCostPurchaseOrderId: landedPo,
        lines: [
          {
            purchaseOrderLineId: null,
            description: 'Sea freight and clearing',
            qty: 1,
            unitCost: 300,
            category: null,
            servicePeriodStart: null,
            servicePeriodEnd: null,
          },
        ],
      }),
    );
    // A service, not the goods: Box 3, never Box 6.
    expect(created.taxCodeId).toBe('purchase-rc');
    expect(created.lines[0].landedCostPurchaseOrderId).toBe(landedPo);
  });

  it('self-assesses an IM bill on approval, and the VAT201 puts it in Box 6 with the input in Box 10', async () => {
    const im = codes.find((c) => c.id === 'purchase-im');
    const {
      service,
      bill: draft,
      saved,
    } = makeService({
      taxCode: im,
      bill: draftBill({
        currency: 'AED',
        purchaseOrderId: 'po-1',
        taxCodeId: 'purchase-im',
        subtotalAmount: 500,
        totalAmount: 500,
        lines: [
          {
            purchaseOrderLineId: 'pol-1',
            description: 'Board',
            qty: 500,
            unitCost: 0.42,
            orderUnitCost: 0.42,
          },
        ],
      }),
    });
    draft.subtotalAmount = 210;
    draft.totalAmount = 210;
    await service.approve(tenantId, 'bill-1', {
      userId: 'u',
      permissions: ALL,
    });
    expect(draft.reverseChargeTax).toBe(10.5);
    const names = saved.journal[0].lines.map((l: any) => l.accountName);
    expect(names).toEqual(
      expect.arrayContaining([
        'Input tax (reverse charge)',
        'Output tax (reverse charge)',
      ]),
    );

    const vat = buildVat201({
      from: '2026-07-01',
      to: '2026-09-30',
      emirate: 'DXB',
      sales: [],
      purchases: [
        {
          treatment: 'IMPORT_GOODS',
          rate: 5,
          net: 210,
          tax: 0,
          selfAssessed: draft.reverseChargeTax,
        },
      ],
    });
    const row = (box: string) => vat.rows.find((r: any) => r.box === box);
    expect(row('6')).toMatchObject({ amount: 210, vat: 10.5 });
    expect(row('3')).toMatchObject({ amount: 0, vat: 0 });
    expect(row('10')).toMatchObject({ amount: 210, vat: 10.5 });
  });
});

/*
 * Duty, freight and clearing on imported goods: a forwarder's bill that names
 * the order whose goods it cleared.
 */
describe('landed cost on a bill', () => {
  const landedPo = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
  const withOrders = (manager: any, orders: any[]) => {
    const original = manager.getRepository.getMockImplementation();
    manager.getRepository.mockImplementation((entity: any) => {
      const repo = original(entity);
      if ((entity?.name ?? entity) === 'PurchaseOrder') {
        repo.find = jest.fn(async () => orders);
      }
      return repo;
    });
  };
  const charge = (description: string, unitCost: number, over: any = {}) => ({
    purchaseOrderLineId: null,
    description,
    qty: 1,
    unitCost,
    category: 'Other',
    servicePeriodStart: null,
    servicePeriodEnd: null,
    ...over,
  });
  const forwarderBill = (over: any = {}) => ({
    supplierId: 'sup-1',
    purchaseOrderId: null,
    supplierInvoiceNumber: 'FWD-1',
    billDate: new Date('2026-09-10T00:00:00Z'),
    dueDate: null,
    taxAmount: 0,
    taxCodeId: null,
    notes: null,
    salesOrderId: null,
    ...over,
  });

  beforeEach(() => (carryLandedCost as jest.Mock).mockReset());

  it('applies the bill-level order to every unordered line that names none', async () => {
    const { service, manager } = makeService();
    withOrders(manager, [
      { id: landedPo, poNumber: 'PO-7', status: 'RECEIVED' },
    ]);
    const created = await service.create(
      tenantId,
      'u',
      forwarderBill({
        landedCostPurchaseOrderId: landedPo,
        lines: [charge('Customs duty', 120), charge('Sea freight', 300)],
      }),
    );
    expect(created.lines.map((l: any) => l.landedCostPurchaseOrderId)).toEqual([
      landedPo,
      landedPo,
    ]);
  });

  it('refuses an order that has not been approved', async () => {
    const { service, manager } = makeService();
    withOrders(manager, [{ id: landedPo, poNumber: 'PO-7', status: 'DRAFT' }]);
    await expect(
      service.create(
        tenantId,
        'u',
        forwarderBill({
          lines: [
            charge('Customs duty', 120, {
              landedCostPurchaseOrderId: landedPo,
            }),
          ],
        }),
      ),
    ).rejects.toThrow(/PO-7 is draft/);
  });

  it('refuses an order that is not this tenant’s', async () => {
    const { service, manager } = makeService();
    withOrders(manager, []);
    await expect(
      service.create(
        tenantId,
        'u',
        forwarderBill({
          lines: [
            charge('Customs duty', 120, {
              landedCostPurchaseOrderId: landedPo,
            }),
          ],
        }),
      ),
    ).rejects.toThrow(/not found/);
  });

  it('posts the landed cost to inventory, carries it into stock, and expenses the part already used', async () => {
    (carryLandedCost as jest.Mock).mockResolvedValue({
      poNumber: 'PO-7',
      toStock: 168,
      toCostOfSales: 252,
    });
    const { service, saved } = makeService({
      bill: draftBill({
        currency: 'GBP',
        subtotalAmount: 470,
        totalAmount: 470,
        lines: [
          {
            ...charge('Customs duty', 120),
            landedCostPurchaseOrderId: landedPo,
            lineTotal: 120,
          },
          {
            ...charge('Sea freight', 300),
            landedCostPurchaseOrderId: landedPo,
            lineTotal: 300,
          },
          { ...charge('Documentation fee', 50), lineTotal: 50 },
        ],
      }),
    });

    await service.approve(tenantId, 'bill-1', {
      userId: 'u',
      permissions: ALL,
    });

    const [billEntry, landedEntry] = saved.journal;
    const lines = billEntry.lines.map(
      (l: any) => `${l.role}:${l.accountName}:${l.debit}/${l.credit}`,
    );
    expect(lines).toEqual(
      [
        'INVENTORY:Landed cost:420/0',
        'OTHER_EXPENSE:Other:50/0',
        'ACCOUNTS_PAYABLE:Accounts payable:0/470',
      ].map((l) =>
        l.startsWith('OTHER_EXPENSE')
          ? expect.stringMatching(/:Other:50\/0$/)
          : l,
      ),
    );

    expect(carryLandedCost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId,
        purchaseOrderId: landedPo,
        amountBase: 420,
        billId: 'bill-1',
      }),
    );

    expect(landedEntry.referenceType).toBe('STOCK');
    expect(landedEntry.entryNumber).toBe('JE-LC-BILL-2026-0001');
    expect(
      landedEntry.lines.map((l: any) => `${l.role}:${l.debit}/${l.credit}`),
    ).toEqual(['COGS:252/0', 'INVENTORY:0/252']);

    // The inventory account ends up up by exactly what the stock rose by.
    const inventory = saved.journal
      .flatMap((e: any) => e.lines)
      .filter((l: any) => l.role === 'INVENTORY')
      .reduce((t: number, l: any) => t + l.debit - l.credit, 0);
    expect(inventory).toBe(168);
    for (const entry of saved.journal) {
      const d = entry.lines.reduce(
        (t: number, l: any) => t + l.debit - l.credit,
        0,
      );
      expect(Math.round(d * 100)).toBe(0);
    }
  });

  it('posts no second entry when the shelf carries all of it', async () => {
    (carryLandedCost as jest.Mock).mockResolvedValue({
      poNumber: 'PO-7',
      toStock: 120,
      toCostOfSales: 0,
    });
    const { service, saved } = makeService({
      bill: draftBill({
        subtotalAmount: 120,
        totalAmount: 120,
        lines: [
          {
            ...charge('Customs duty', 120),
            landedCostPurchaseOrderId: landedPo,
            lineTotal: 120,
          },
        ],
      }),
    });
    await service.approve(tenantId, 'bill-1', {
      userId: 'u',
      permissions: ALL,
    });
    expect(saved.journal).toHaveLength(1);
  });

  it('approves nothing when the order has no stock to carry it', async () => {
    (carryLandedCost as jest.Mock).mockRejectedValue(
      new BadRequestException('PO-7 has no materials received yet'),
    );
    const { service, bill } = makeService({
      bill: draftBill({
        subtotalAmount: 120,
        totalAmount: 120,
        lines: [
          {
            ...charge('Customs duty', 120),
            landedCostPurchaseOrderId: landedPo,
            lineTotal: 120,
          },
        ],
      }),
    });
    await expect(
      service.approve(tenantId, 'bill-1', { userId: 'u', permissions: ALL }),
    ).rejects.toThrow(/no materials received/);
    expect(bill.status).toBe('DRAFT');
  });
});
