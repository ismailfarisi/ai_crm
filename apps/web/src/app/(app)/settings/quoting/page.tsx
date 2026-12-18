import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { QuotingPlaybookView } from '@/components/settings/quoting-playbook-view';

export const metadata: Metadata = { title: 'Quoting playbook' };

export default function QuotingPlaybookPage() {
  return (
    <PageGuard permission={PERMISSIONS.CATALOG_READ} title="You can't view the quoting playbook">
      <QuotingPlaybookView />
    </PageGuard>
  );
}
