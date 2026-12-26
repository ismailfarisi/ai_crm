import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { JobFollowUps } from '@/components/production/job-follow-ups';

export const metadata: Metadata = { title: 'Follow-ups' };

export default function FollowUpsPage() {
  return (
    <PageGuard permission={PERMISSIONS.WORK_ORDER_READ} title="You can't view production">
      <JobFollowUps />
    </PageGuard>
  );
}
