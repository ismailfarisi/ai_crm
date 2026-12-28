import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { DielinePage } from '@/components/dielines/dieline-page';

export const metadata: Metadata = { title: 'Die line' };

export default async function DielineDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PageGuard permission={PERMISSIONS.DIELINE_READ} title="You can't view die lines">
      <DielinePage id={id} />
    </PageGuard>
  );
}
