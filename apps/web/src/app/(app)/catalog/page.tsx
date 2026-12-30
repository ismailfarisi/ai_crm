import type { Metadata } from 'next';
import { PERMISSIONS } from '@saas/shared';
import { PageGuard } from '@/components/auth/page-guard';
import { CatalogView } from '@/components/catalog/catalog-view';

export const metadata: Metadata = { title: 'Catalog' };

interface CatalogPageProps {
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function CatalogPage({ searchParams }: CatalogPageProps) {
  const { tab } = await searchParams;
  return (
    <PageGuard permission={PERMISSIONS.CATALOG_MANAGE} title="You can't manage the catalog">
      <CatalogView initialTab={tab === 'templates' ? 'templates' : 'products'} />
    </PageGuard>
  );
}
