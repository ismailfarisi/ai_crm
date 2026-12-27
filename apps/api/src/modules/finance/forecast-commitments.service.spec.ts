import { ForecastCommitmentsService } from './forecast-commitments.service';

const T = 't1';
const TODAY = '2026-12-24';

function build(tables: Record<string, any[]>, report?: jest.Mock) {
  const wheres: Record<string, any> = {};
  const manager: any = {
    getRepository: (entity: { name: string }) => ({
      find: async ({ where }: any) => {
        wheres[entity.name] = where;
        return tables[entity.name] ?? [];
      },
      findOne: async () =>
        entity.name === 'Organization'
          ? { id: T, baseCurrency: 'AED' }
          : (tables[entity.name]?.[0] ?? null),
      createQueryBuilder: () => {
        const qb: any = {
          where: () => qb,
          andWhere: () => qb,
          orderBy: () => qb,
          getOne: async () => tables.FxRate?.[0] ?? null,
        };
        return qb;
      },
    }),
  };
  const tax = {
    report: report ?? jest.fn(async () => ({ outputTax: 0, netPayable: 0 })),
    purchaseTaxFor: jest.fn(async () => ({
      code: { treatment: 'STANDARD' },
      rate: 5,
    })),
  };
  const service = new ForecastCommitmentsService(
    { manager } as any,
    tax as any,
  );
  return { load: () => service.load(T, TODAY), wheres, tax };
}

const order = (over: object = {}) => ({
  id: 'so-1',
  orderNumber: 'SO-1',
  currency: 'AED',
  totalAmount: 10500,
  taxAmount: 500,
  paymentTerms: 'net_30',
  createdAt: new Date('2026-12-10T08:00:00Z'),
  ...over,
});

describe('ForecastCommitmentsService', () => {
  it('expects the uninvoiced part of an order after its job and payment terms', async () => {
    const got = await build({
      SalesOrder: [order()],
      Invoice: [{ salesOrderId: 'so-1', amount: 4200 }],
      WorkOrder: [
        { salesOrderId: 'so-1', dueDate: new Date('2027-01-10T00:00:00Z') },
      ],
    }).load();
    expect(got.ordersIn).toEqual([{ day: '2027-02-09', amount: 6300 }]);
    // Its VAT falls in the month it is invoiced.
    expect(got.vatByMonth['2027-01']).toBe(300);
  });

  it('leaves out an order that is invoiced in full', async () => {
    const got = await build({
      SalesOrder: [order()],
      Invoice: [{ salesOrderId: 'so-1', amount: 10500 }],
    }).load();
    expect(got.ordersIn).toEqual([]);
  });

  it('expects to pay for what was ordered and not billed, on the supplier’s terms', async () => {
    const got = await build({
      PurchaseOrder: [
        {
          id: 'po-1',
          poNumber: 'PO-1',
          supplierId: 'sup-1',
          currency: 'AED',
          orderDate: new Date('2026-12-20T00:00:00Z'),
          expectedDate: new Date('2027-01-05T00:00:00Z'),
        },
      ],
      PurchaseOrderLine: [
        { id: 'pl-1', purchaseOrderId: 'po-1', qtyOrdered: 100, unitCost: 10 },
      ],
      SupplierBill: [{ id: 'b-1' }],
      SupplierBillLine: [
        { billId: 'b-1', purchaseOrderLineId: 'pl-1', qty: 40 },
      ],
      Supplier: [{ id: 'sup-1', paymentTermsDays: 30 }],
    }).load();
    // 60 left at 10, plus 5% VAT.
    expect(got.purchaseOrdersOut).toEqual([{ day: '2027-02-04', amount: 630 }]);
    expect(got.vatByMonth['2027-01']).toBe(-30);
  });

  it('lists quotes with customers, and not ones whose validity has passed', async () => {
    const quote = (over: object) => ({
      quoteNumber: 'QT-1',
      currency: 'AED',
      totalAmount: 1000,
      paymentTerms: 'immediate',
      validUntil: null,
      ...over,
    });
    const { load, wheres } = build({
      Quote: [
        quote({ validUntil: new Date('2027-01-15T00:00:00Z') }),
        quote({ validUntil: new Date('2026-12-01T00:00:00Z') }),
      ],
    });
    const got = await load();
    expect(got.quotesIfWon).toEqual([{ day: '2027-01-15', amount: 1000 }]);
    expect(wheres.Quote).toMatchObject({ tenantId: T, status: 'APPROVED' });
  });

  it('names a document whose currency has no rate rather than counting it wrongly', async () => {
    const got = await build({
      SalesOrder: [order({ currency: 'EUR' })],
    }).load();
    expect(got.ordersIn).toEqual([]);
    expect(got.unconverted).toEqual(['SO-1']);
  });

  it('starts from the VAT already booked in this return and the last one', async () => {
    const report = jest.fn(async (_t: string, from: Date) => ({
      outputTax: 100,
      netPayable: from.toISOString() < '2026-09-30T22' ? 40 : 90,
    }));
    const got = await build(
      {
        VatSettings: [
          { firstPeriodStart: '2026-01-01', periodFrequency: 'QUARTERLY' },
        ],
      },
      report,
    ).load();
    expect(got.vatPeriods).toEqual({
      anchor: '2026-01-01',
      frequency: 'QUARTERLY',
    });
    expect(got.vatByMonth).toEqual({ '2026-07': 40, '2026-10': 90 });
  });

  it('assumes calendar quarters when VAT is charged but no return is set up', async () => {
    const got = await build(
      {},
      jest.fn(async () => ({ outputTax: 100, netPayable: 90 })),
    ).load();
    expect(got.vatPeriods).toEqual({
      anchor: '2026-01-01',
      frequency: 'QUARTERLY',
    });
  });

  it('has no VAT periods for a shop that charges none', async () => {
    expect((await build({}).load()).vatPeriods).toBeNull();
  });
});
