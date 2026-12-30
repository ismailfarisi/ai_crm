'use client';

import { useMemo, useState, type ComponentProps } from 'react';
import Link from 'next/link';
import { ColumnDef } from '@tanstack/react-table';
import { ClipboardList, Plus } from 'lucide-react';
import {
  PERMISSIONS,
  type PurchaseOrderDto,
  type PurchaseOrderQueryPayload,
  type PurchaseOrderStatus,
} from '@saas/shared';
import { usePurchaseOrders } from '@/hooks/use-purchase-orders';
import { fetchAllPages, useClampPage, useServerPaging } from '@/hooks/use-server-paging';
import { api } from '@/lib/api/endpoints';
import { formatDate, formatRelative } from '@/lib/utils';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, PageHeader } from '@/components/ui/primitives';
import { PurchaseOrderFormDialog } from './purchase-order-form-dialog';
import { DataTable } from '@/components/ui/data-table';
import { DataTableColumnHeader } from '@/components/ui/data-table/data-table-column-header';

type BadgeTone = NonNullable<ComponentProps<typeof Badge>['tone']>;

/**
 * State reads at a glance, not just as a word: an order needing someone's
 * attention should not look the same as one that is finished.
 */
const STATUS_TONES: Record<PurchaseOrderStatus, BadgeTone> = {
  DRAFT: 'neutral',
  AWAITING_APPROVAL: 'warning',
  APPROVED: 'info',
  SENT: 'info',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'neutral',
};

const STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  DRAFT: 'Draft',
  AWAITING_APPROVAL: 'Awaiting approval',
  APPROVED: 'Approved',
  SENT: 'Ordered',
  PARTIALLY_RECEIVED: 'Part received',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

export function StatusPill({ status }: { status: PurchaseOrderStatus }) {
  return (
    <Badge tone={STATUS_TONES[status]} className={status === 'CANCELLED' ? 'line-through' : undefined}>
      {STATUS_LABELS[status]}
    </Badge>
  );
}

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);

/** The columns the API can sort purchase orders by, by table column id. */
const SORT_FIELDS: Record<string, PurchaseOrderQueryPayload['sortBy']> = {
  poNumber: 'poNumber',
  supplierName: 'supplierName',
  status: 'status',
  totalAmount: 'totalAmount',
  expectedDate: 'expectedDate',
  createdAt: 'createdAt',
};

export function PurchaseOrdersView() {
  const [status, setStatus] = useState<PurchaseOrderStatus | ''>('');
  const [creating, setCreating] = useState(false);
  // Paged and searched by the API, so order 101 onwards can be found.
  const paging = useServerPaging({ sortFields: SORT_FIELDS });
  const listParams = { ...paging.params, ...(status ? { status } : {}) };
  const { data, isPending, isError, error } = usePurchaseOrders(listParams);
  useClampPage(paging, data?.meta?.total);

  const orders = data?.items ?? [];
  const filtered = paging.debouncedSearch !== '' || status !== '';

  const columns = useMemo<ColumnDef<PurchaseOrderDto, unknown>[]>(
    () => [
      {
        accessorKey: 'poNumber',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Number" />,
        cell: ({ row }) => (
          <Link
            href={`/purchasing/orders/${row.original.id}`}
            className="font-medium text-ink underline underline-offset-2"
          >
            {row.original.poNumber}
          </Link>
        ),
      },
      {
        accessorKey: 'supplierName',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Supplier" />,
        cell: ({ row }) => <span className="text-ink">{row.original.supplierName}</span>,
      },
      {
        accessorKey: 'status',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) => <StatusPill status={row.original.status} />,
      },
      {
        accessorKey: 'totalAmount',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Total" />,
        cell: ({ row }) => (
          <span className="tabular-nums text-ink">
            {money(row.original.totalAmount, row.original.currency)}
          </span>
        ),
      },
      {
        accessorKey: 'expectedDate',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Expected" />,
        cell: ({ row }) => (
          <span className="text-ink-muted text-xs whitespace-nowrap">
            {row.original.expectedDate
              ? formatDate(row.original.expectedDate)
              : '—'}
          </span>
        ),
      },
      {
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Raised" />,
        cell: ({ row }) => (
          <span className="text-ink-subtle text-xs whitespace-nowrap">
            {formatRelative(row.original.createdAt)}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <>
      <PageHeader
        title="Purchase orders"
        description="What you have on order, and what still needs approving."
        actions={
          <div className="flex items-center gap-2">
            <select
              id="po-status-filter"
              aria-label="Filter by status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value as PurchaseOrderStatus | '');
                paging.resetPage();
              }}
              className="rounded-xl border border-border-control bg-surface px-3 h-10 text-sm text-ink"
            >
              <option value="">All statuses</option>
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <Can permission={PERMISSIONS.PURCHASE_ORDER_CREATE}>
              <Button onClick={() => setCreating(true)}>
                <Plus className="size-4" />
                New purchase order
              </Button>
            </Can>
          </div>
        }
      />

      {isError ? (
        <EmptyState
          title="Couldn't load purchase orders"
          description={error instanceof Error ? error.message : 'Please try again.'}
        />
      ) : (
        <DataTable
          columns={columns}
          data={orders}
          isLoading={isPending}
          getRowId={(row) => row.id}
          cardTitleKey="poNumber"
          cardSubtitleKey="supplierName"
          serverPagination={paging.table(data?.meta?.total)}
          serverSearch={paging.searchProps}
          serverSorting={paging.sortingProps}
          serverExport={() => fetchAllPages(api.purchaseOrders.list, listParams, { getId: (o) => o.id })}
          searchPlaceholder="Search order number or supplier…"
          emptyTitle={filtered ? 'No matching purchase orders' : 'No purchase orders yet'}
          emptyDescription={
            filtered
              ? 'Try a different search or clear the filter.'
              : "Raise one directly, from a quote, or from a chat message on a linked channel. Receiving against an order is what brings stock in and what a supplier's bill is matched to."
          }
          emptyIcon={<ClipboardList className="size-8 text-ink-muted" />}
        />
      )}

      <PurchaseOrderFormDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}
