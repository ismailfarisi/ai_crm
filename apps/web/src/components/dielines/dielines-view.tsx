'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, Scissors } from 'lucide-react';
import { DIELINE_STYLE_LABELS, PERMISSIONS, type DielineListItemDto } from '@saas/shared';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { DataTableColumnHeader } from '@/components/ui/data-table/data-table-column-header';
import { EmptyState, PageHeader } from '@/components/ui/primitives';
import { useDielines } from '@/hooks/use-dielines';
import { formatDate } from '@/lib/utils';
import { DielineStatusBadge } from './dieline-status';

export function DielinesView() {
  const router = useRouter();
  const { data = [], isPending, isError, error } = useDielines();
  const columns = useMemo<ColumnDef<DielineListItemDto, unknown>[]>(
    () => [
      {
        accessorKey: 'title',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Die line" />,
        cell: ({ row }) => (
          <Link href={`/dielines/${row.original.id}`} className="block font-medium text-ink underline-offset-2 hover:underline">
            {row.original.title}
            <span className="block text-xs font-normal text-ink-muted">{row.original.number}</span>
          </Link>
        ),
      },
      {
        id: 'style',
        accessorFn: (row) => DIELINE_STYLE_LABELS[row.style],
        header: ({ column }) => <DataTableColumnHeader column={column} title="Style" />,
      },
      {
        accessorKey: 'sizeLabel',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Size" />,
        cell: ({ row }) => <span className="tabular-nums">{row.original.sizeLabel || 'Size missing'}</span>,
      },
      {
        accessorKey: 'status',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) => <DielineStatusBadge dieline={row.original} />,
      },
      {
        accessorKey: 'quoteNumber',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Quote" />,
        cell: ({ row }) =>
          row.original.quoteId ? (
            <Link href={`/quotes/${row.original.quoteId}`} className="underline-offset-2 hover:underline">
              {row.original.quoteNumber ?? 'Open quote'}
            </Link>
          ) : null,
      },
      {
        accessorKey: 'updatedAt',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Changed" />,
        cell: ({ row }) => formatDate(row.original.updatedAt),
      },
    ],
    [],
  );
  const start = (
    <Can permission={PERMISSIONS.DIELINE_MANAGE}>
      <Button type="button" onClick={() => router.push('/dielines/new')}>
        <Plus className="size-4" />
        New die line
      </Button>
    </Can>
  );

  return (
    <>
      <PageHeader
        title="Die lines"
        description="Cutting drawings for boxes, trays, cartons and bags, read from a request or typed in."
        actions={start}
      />
      {isError ? (
        <EmptyState title="Couldn't load the die lines" description={error instanceof Error ? error.message : 'Please try again.'} />
      ) : (
        <DataTable
          columns={columns}
          data={data}
          getRowId={(row) => row.id}
          isLoading={isPending}
          searchPlaceholder="Search die lines…"
          emptyIcon={<Scissors className="size-8" />}
          emptyTitle="No die lines yet"
          emptyDescription="Paste what a customer asked for, or start from a box and change its sizes."
          emptyAction={start}
        />
      )}
    </>
  );
}
