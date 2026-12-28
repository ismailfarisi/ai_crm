import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { DielinesView } from '@/components/dielines/dielines-view';

export const metadata: Metadata = { title: 'Die lines' };

export default function DielinesPage() {
  return (
    <PageGuard permission={PERMISSIONS.DIELINE_READ} title="You can't view die lines">
      <DielinesView />
    </PageGuard>
  );
}
