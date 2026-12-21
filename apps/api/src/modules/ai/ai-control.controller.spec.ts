import { AiControlController, reportStart } from './ai-control.controller';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { PERMISSIONS } from '@saas/shared';
import { PERMISSIONS_KEY } from '@/common/decorators';

it('uses UTC month boundaries and rolling windows across the year boundary', () => {
  const now = new Date('2027-01-02T02:30:00Z');
  expect(reportStart('month', now)).toEqual(new Date('2027-01-01T00:00:00Z'));
  expect(reportStart('7d', now)).toEqual(new Date('2026-12-26T02:30:00Z'));
  expect(reportStart('30d', now)).toEqual(new Date('2026-12-03T02:30:00Z'));
});

it('requires AI management and avoids even reading quotes without quote access', async () => {
  const query = jest
    .fn()
    .mockResolvedValue([{ calls: 0, failed: 0, estimatedUsd: 0, p95Ms: null }]);
  const controller = new AiControlController({ query } as never);
  expect(
    Reflect.getMetadata(PERMISSIONS_KEY, AiControlController.prototype.report),
  ).toEqual([PERMISSIONS.AI_MANAGE]);
  const result = await controller.report(
    {
      organizationId: 'org',
      permissions: [PERMISSIONS.AI_MANAGE],
    } as AuthenticatedUser,
    { period: '7d' },
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('ai_usage_logs'), [
    'org',
    expect.any(Date),
    expect.any(Date),
  ]);
  expect(result.quotes).toBeNull();
  expect(result.breakdown).toEqual([]);
});
