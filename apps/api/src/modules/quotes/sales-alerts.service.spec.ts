import { PERMISSIONS } from '@saas/shared';
import { SalesAlertsService } from './sales-alerts.service';

function fixture() {
  const query = jest.fn().mockResolvedValue([]);
  const notifyHolders = jest.fn();
  const context = {
    runAsSystem: (fn: () => unknown) => fn(),
    runWithTenant: jest.fn((_id: string, fn: () => unknown) => fn()),
  };
  const service = new SalesAlertsService(
    { query } as never,
    context as never,
    { notifyHolders } as never,
  );
  return { service, query, notifyHolders, context };
}

it('never queries unauthorized categories, and uses UAE midnight for invoices', async () => {
  const { service, query } = fixture();
  expect(await service.list('t', [])).toEqual([]);
  expect(query).not.toHaveBeenCalled();
  await service.list(
    't',
    [PERMISSIONS.INVOICE_READ],
    new Date('2026-12-21T21:00:00Z'),
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM invoices'), [
    't',
    new Date('2026-12-21T20:00:00Z'),
  ]);
});
it('sets both quote thresholds at exactly 72 hours and scopes them to one tenant', async () => {
  const { service, query } = fixture();
  await service.list(
    'company',
    [PERMISSIONS.QUOTE_READ],
    new Date('2026-12-21'),
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM quotes'), [
    'company',
    new Date('2026-12-21'),
    new Date('2026-12-24'),
    new Date('2026-12-18'),
  ]);
});
it('continues across tenant failures and delivers one generic prompt per matching permission and category', async () => {
  const { service, query, notifyHolders, context } = fixture();
  query.mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }]);
  const alert = {
    kind: 'FOLLOW_UP' as const,
    id: 'q',
    reference: 'Q-1',
    customer: 'Private',
    date: '2026-12-21',
  };
  jest
    .spyOn(service, 'list')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([alert, alert, { ...alert, kind: 'REORDER' }]);
  await service.sweep();
  expect(context.runWithTenant).toHaveBeenCalledTimes(2);
  expect(notifyHolders).toHaveBeenCalledTimes(2);
  expect(notifyHolders).toHaveBeenCalledWith(
    'b',
    PERMISSIONS.QUOTE_READ,
    expect.objectContaining({ type: 'SALES_FOLLOW_UP', entityId: 'b' }),
  );
  expect(notifyHolders).toHaveBeenCalledWith(
    'b',
    PERMISSIONS.SALES_ORDER_READ,
    expect.objectContaining({ type: 'SALES_REORDER' }),
  );
  expect(JSON.stringify(notifyHolders.mock.calls)).not.toContain('Private');
});
