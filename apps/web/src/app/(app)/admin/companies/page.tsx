import type { Metadata } from 'next';
import { PageGuard } from '@/components/auth/page-guard';
import { CompaniesView } from '@/components/admin/companies-view';

export const metadata: Metadata = { title: 'Companies' };

export default function CompaniesPage() {
  return (
    <PageGuard platformAdmin title="Only the people running Kerf can open this">
      <CompaniesView />
    </PageGuard>
  );
}
