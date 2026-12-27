import type { Metadata } from 'next';
import { PageGuard } from '@/components/auth/page-guard';
import { CompanyView } from '@/components/admin/company-view';

export const metadata: Metadata = { title: 'Company' };

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PageGuard platformAdmin title="Only the people running Kerf can open this">
      <CompanyView id={id} />
    </PageGuard>
  );
}
