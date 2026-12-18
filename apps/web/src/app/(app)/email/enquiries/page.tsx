import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { MessagesSwitcher } from '@/components/layout/messages-switcher';
import { EnquiriesView } from '@/components/email/enquiries-view';

export const metadata: Metadata = { title: 'RFQ follow-ups' };

export default function EnquiriesPage() {
  return (
    <PageGuard permission={PERMISSIONS.EMAIL_READ} title="You can't view email">
      <MessagesSwitcher />
      <EnquiriesView />
    </PageGuard>
  );
}
