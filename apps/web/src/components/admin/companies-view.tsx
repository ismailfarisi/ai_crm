'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { Building, Plus } from 'lucide-react';
import type { CompanyStatusFilter, CompanySummaryDto, OwnerInviteDto } from '@saas/shared';
import { useCompanies } from '@/hooks/use-companies';
import { useClampPage, useServerPaging } from '@/hooks/use-server-paging';
import { formatDate, formatMoney, formatRelative } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Select } from '@/components/ui/field';
import { EmptyState, PageHeader } from '@/components/ui/primitives';
import { CompanyStatusBadge, planText } from './company-status';
import { OwnerInviteDialog, OwnerLinkDialog } from './owner-invite-dialog';

const COLUMNS: ColumnDef<CompanySummaryDto, unknown>[] = [
  {
    accessorKey: 'name',
    header: 'Company',
    cell: ({ row: { original: c } }) => (
      <div>
        <Link href={`/admin/companies/${c.id}`} className="font-medium text-ink hover:underline">
          {c.name}
        </Link>
        <p className="text-xs text-ink-subtle">{c.owner?.email ?? 'No owner'}</p>
      </div>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    cell: ({ row }) => <CompanyStatusBadge company={row.original} />,
  },
  {
    id: 'plan',
    header: 'Plan',
    cell: ({ row }) => <span className="text-ink-muted whitespace-nowrap">{planText(row.original.billing)}</span>,
  },
  {
    accessorKey: 'activeUsers',
    header: 'Users',
    cell: ({ row }) => <span className="tabular-nums text-ink-muted">{row.original.activeUsers}</span>,
  },
  {
    accessorKey: 'lastSignInAt',
    header: 'Last sign-in',
    cell: ({ row: { original: c } }) => (
      <span className="text-ink-muted whitespace-nowrap">{c.lastSignInAt ? formatRelative(c.lastSignInAt) : 'Never'}</span>
    ),
  },
  {
    accessorKey: 'aiCostUsd',
    header: 'AI this month',
    cell: ({ row }) => <span className="tabular-nums text-ink-muted">{formatMoney(row.original.aiCostUsd, 'USD')}</span>,
  },
  {
    accessorKey: 'createdAt',
    header: 'Joined',
    cell: ({ row }) => <span className="text-ink-muted whitespace-nowrap">{formatDate(row.original.createdAt)}</span>,
  },
];

export function CompaniesView() {
  const [status, setStatus] = useState<CompanyStatusFilter | ''>('');
  const [creating, setCreating] = useState(false);
  const [invite, setInvite] = useState<OwnerInviteDto | null>(null);
  const paging = useServerPaging();
  const query = useMemo(() => ({ ...paging.params, status: status || undefined }), [paging.params, status]);
  const { data, isPending, isError, error } = useCompanies(query);
  useClampPage(paging, data?.meta.total);
  const filtering = status !== '' || paging.debouncedSearch !== '';

  return (
    <>
      <PageHeader
        title="Companies"
        description="Every company using Kerf. You see their people and plan, not their customers, quotes or books."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            New company
          </Button>
        }
      />

      {isError ? (
        <EmptyState
          title="Couldn't load the companies"
          description={error instanceof Error ? error.message : 'Please try again.'}
        />
      ) : (
        <DataTable
          columns={COLUMNS}
          data={data?.items ?? []}
          isLoading={isPending}
          getRowId={(row) => row.id}
          cardTitleKey="name"
          enableExport={false}
          serverPagination={paging.table(data?.meta.total)}
          serverSearch={paging.searchProps}
          searchPlaceholder="Search company or email…"
          toolbarActions={
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as CompanyStatusFilter | '');
                paging.resetPage();
              }}
              options={[
                { value: '', label: 'All companies' },
                { value: 'active', label: 'Not suspended' },
                { value: 'suspended', label: 'Suspended' },
                { value: 'not_joined', label: 'Waiting for owner' },
              ]}
            />
          }
          emptyTitle={filtering ? 'No matching companies' : 'No companies yet'}
          emptyDescription={filtering ? 'Try a different search or status.' : 'Set up the first one.'}
          emptyIcon={<Building className="size-8 text-ink-muted" />}
        />
      )}

      {creating && (
        <OwnerInviteDialog
          onClose={() => setCreating(false)}
          onInvited={(result) => {
            setCreating(false);
            setInvite(result);
          }}
        />
      )}
      {invite && <OwnerLinkDialog invite={invite} onClose={() => setInvite(null)} />}
    </>
  );
}
