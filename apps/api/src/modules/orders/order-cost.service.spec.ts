import { OrderCostService } from './order-cost.service';

const tenantId = '11111111-1111-1111-1111-111111111111';

/**
 * A job with a forwarder's bill on it: a delivery charge to the customer's
 * site (a job cost) and customs duty carried into a purchase order's stock
 * (a landed cost, counted when that stock is issued to the job).
 */
describe('OrderCostService bought-in cost', () => {
  const bill = {
    id: 'bill-1',
    billNumber: 'BILL-2026-0001',
    supplierName: 'Harbour Forwarding',
    purchaseOrderId: null,
    salesOrderId: 'so-1',
    status: 'APPROVED',
    taxCodeId: null,
    taxAmount: 0,
    subtotalAmount: 320,
    fxRate: 1,
  };
  const lines = [
    {
      billId: 'bill-1',
      purchaseOrderLineId: null,
      landedCostPurchaseOrderId: null,
      description: 'Delivery to site',
      qty: 1,
      lineTotal: 200,
    },
    {
      billId: 'bill-1',
      purchaseOrderLineId: null,
      landedCostPurchaseOrderId: 'po-9',
      description: 'Customs duty',
      qty: 1,
      lineTotal: 120,
    },
  ];
  const manager: any = {
    getRepository: (entity: any) => ({
      find: async () => {
        switch (entity.name) {
          case 'SupplierBill':
            return [bill];
          case 'SupplierBillLine':
            return lines;
          default:
            return [];
        }
      },
    }),
  };

  it('counts the delivery charge but not the duty that went into stock', async () => {
    const service = new OrderCostService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = await (service as any).boughtIn(manager, tenantId, 'so-1');
    expect(result.counted).toBe(200);
    expect(result.sources).toEqual([
      expect.objectContaining({
        kind: 'SUPPLIER_BILL',
        description: 'Delivery to site',
        counted: 200,
      }),
    ]);
  });
});

/** Planning a job is not spending: the die and overhead count once work begins. */
describe('OrderCostService production cost', () => {
  const costOf = async (
    ops: Record<string, unknown>[],
    materials: Record<string, unknown>[] = [],
  ) => {
    const manager: any = {
      getRepository: (entity: any) => ({
        find: async () =>
          ({
            WorkOrder: [{ id: 'wo-1', status: 'IN_PROGRESS', qty: 500 }],
            WorkOrderOperation: ops,
            WorkOrderMaterial: materials,
          })[entity.name as string] ?? [],
      }),
    };
    const jobCost = {
      costFor: jest.fn(async () => ({
        cost: { material: 0, labor: 0, machine: 0, tooling: 650, overhead: 78 },
      })),
    };
    const service = new OrderCostService(
      {} as any,
      jobCost as any,
      {} as any,
      {} as any,
    );
    return (service as any).productionCost(manager, tenantId, 'so-1');
  };

  it('counts nothing for a job nobody has started', async () => {
    const cost = await costOf([{ status: 'PENDING', actualMinutes: 0 }]);
    expect(cost).toEqual({
      material: 0,
      labour: 0,
      machineAndOverhead: 0,
      count: 1,
    });
  });

  it('counts the tooling and overhead once work begins', async () => {
    const cost = await costOf([{ status: 'DONE', actualMinutes: 30 }]);
    expect(cost.machineAndOverhead).toBe(728);
  });
});
