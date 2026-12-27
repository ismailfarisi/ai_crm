import { ReportsService } from './reports.service';

const repo = (rows: object[]) => ({ find: jest.fn(async () => rows) });

function build(workOrders: object[], tables: Record<string, object[]> = {}) {
  const journal = {
    manager: {
      getRepository: (entity: { name: string }) => ({
        findOne: () => Promise.resolve({ baseCurrency: 'AED' }),
        find: () => Promise.resolve(tables[entity.name] ?? []),
      }),
    },
  };
  return new ReportsService(
    journal as never,
    {} as never,
    repo([
      {
        id: 'inv-1',
        salesOrderId: 'so-1',
        status: 'ISSUED',
        subtotalAmount: 2000,
        fxRate: 1,
      },
    ]) as never,
    repo([]) as never,
    repo([
      {
        id: 'so-1',
        quoteId: 'q-1',
        customerId: 'c-1',
        customerName: 'Acme',
        status: 'CONFIRMED',
      },
    ]) as never,
    repo([
      { id: 'l-1', salesOrderId: 'so-1', quoteLineId: 'qi-1', lineTotal: 1000 },
      { id: 'l-2', salesOrderId: 'so-1', quoteLineId: 'qi-2', lineTotal: 1000 },
    ]) as never,
    repo(workOrders) as never,
    repo([
      {
        id: 'q-1',
        items: [
          { id: 'qi-1', cost: { totalCost: 1 } },
          { id: 'qi-2', cost: { totalCost: 1 } },
        ],
      },
    ]) as never,
    {} as never,
  );
}

describe('ReportsService.margins bought-in cost', () => {
  const range = [new Date('2026-01-01'), new Date('2026-12-31')] as const;
  const job = (salesOrderLineId: string, total: number) => ({
    salesOrderLineId,
    actualCost: { total },
  });
  const jobBill = (net: number) => ({
    SupplierBill: [
      {
        id: 'b-1',
        billNumber: 'BILL-1',
        salesOrderId: 'so-1',
        purchaseOrderId: null,
        subtotalAmount: net,
        taxAmount: 0,
        fxRate: 1,
      },
    ],
    SupplierBillLine: [
      {
        billId: 'b-1',
        purchaseOrderLineId: null,
        landedCostPurchaseOrderId: null,
        description: 'Foiling',
        qty: 1,
        lineTotal: net,
      },
    ],
  });

  it('counts a bill linked to the job on top of its work orders, as the job page does', async () => {
    const service = build([job('l-1', 500), job('l-2', 300)], jobBill(250));
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row).toMatchObject({ cost: 1050, margin: 950 });
    expect(row.measuredCostShare).toBe(1);
  });

  it('counts an expense claim on the job, less the VAT claimed back', async () => {
    const service = build([job('l-1', 500), job('l-2', 300)], {
      ExpenseClaim: [
        {
          id: 'c-1',
          salesOrderId: 'so-1',
          amount: 105,
          recoverableTax: 5,
          fxRate: 1,
          category: 'Travel',
        },
      ],
    });
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.cost).toBe(900);
  });

  it('does not add bought-in cost on top of the quoted cost it was part of', async () => {
    // Line 2 has no finished job, so it stands at its quoted cost of 1.
    const service = build([job('l-1', 500)], jobBill(250));
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.cost).toBe(750);
  });

  it('adds up every job made for one order line', async () => {
    const service = build([job('l-1', 500), job('l-1', 100), job('l-2', 300)]);
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.cost).toBe(900);
  });
});

describe('ReportsService.margins provisionalLabourShare', () => {
  const range = [new Date('2026-01-01'), new Date('2026-12-31')] as const;

  it('is the provisional labour over the cost of a group with one provisional and one actual job', async () => {
    const service = build([
      {
        salesOrderLineId: 'l-1',
        actualCost: { total: 500 },
        labourSplit: { actual: 300, provisional: 100, unlinked: 0 },
      },
      {
        salesOrderLineId: 'l-2',
        actualCost: { total: 300 },
        labourSplit: { actual: 200, provisional: 0, unlinked: 0 },
      },
    ]);
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.cost).toBe(800);
    expect(row.measuredCostShare).toBe(1);
    expect(row.provisionalLabourShare).toBe(0.125); // 100 / 800
  });

  it('rounds to three places and treats a job with no split as none', async () => {
    const service = build([
      {
        salesOrderLineId: 'l-1',
        actualCost: { total: 200 },
        labourSplit: { actual: 0, provisional: 100, unlinked: 0 },
      },
      {
        salesOrderLineId: 'l-2',
        actualCost: { total: 100 },
        labourSplit: null,
      },
    ]);
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.provisionalLabourShare).toBe(0.333); // 100 / 300
  });

  it('is 0 when the group has no cost', async () => {
    const service = build([]);
    const svc = service as unknown as { quotes: { find: jest.Mock } };
    svc.quotes.find.mockResolvedValue([
      { id: 'q-1', items: [{ id: 'qi-1' }, { id: 'qi-2' }] },
    ]);
    const [row] = (await service.margins('t1', ...range, 'customer')).rows;
    expect(row.cost).toBe(0);
    expect(row.provisionalLabourShare).toBe(0);
  });
});

describe('ReportsService.margins for quick-costed one-off lines', () => {
  const range = [new Date('2026-01-01'), new Date('2026-12-31')] as const;

  it('reads the quick costing and groups one-offs in one template row', async () => {
    const service = build([]);
    const svc = service as unknown as { quotes: { find: jest.Mock } };
    svc.quotes.find.mockResolvedValue([
      {
        id: 'q-1',
        items: [
          { id: 'qi-1', cost: { totalCost: 600, source: 'QUICK' } },
          // Typed with no costing: still left out of the template report.
          { id: 'qi-2', description: 'Delivery' },
        ],
      },
    ]);
    const byCustomer = (await service.margins('t1', ...range, 'customer')).rows;
    expect(byCustomer[0].cost).toBe(600);

    const byTemplate = (await service.margins('t1', ...range, 'template')).rows;
    expect(byTemplate).toHaveLength(1);
    expect(byTemplate[0]).toMatchObject({
      key: 'one-off',
      label: 'One-off jobs (quick costing)',
      revenue: 1000,
      cost: 600,
    });
  });
});

describe('ReportsService.margins for an order in another currency', () => {
  it('brings the quoted cost to base with the revenue', async () => {
    const service = build([]);
    const svc = service as unknown as { invoices: { find: jest.Mock } };
    svc.invoices.find.mockResolvedValue([
      {
        id: 'inv-1',
        salesOrderId: 'so-1',
        status: 'ISSUED',
        subtotalAmount: 2000,
        fxRate: 4,
      },
    ]);
    const [row] = (
      await service.margins(
        't1',
        new Date('2026-01-01'),
        new Date('2026-12-31'),
        'customer',
      )
    ).rows;
    expect(row.revenue).toBe(8000);
    expect(row.cost).toBe(8); // two lines quoted at 1 each, times 4
  });
});
