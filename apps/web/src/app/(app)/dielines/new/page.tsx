import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { NewDieline } from '@/components/dielines/new-dieline';

export const metadata: Metadata = { title: 'New die line' };

export default async function NewDielinePage({ searchParams }: { searchParams: Promise<{ quote?: string | string[] }> }) {
  const { quote } = await searchParams;
  return (
    <PageGuard permission={PERMISSIONS.DIELINE_MANAGE} title="You can't draw die lines">
      <NewDieline quoteId={typeof quote === 'string' ? quote : undefined} />
    </PageGuard>
  );
}
