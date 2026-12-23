'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Building2, Pencil, Plus, Trash2 } from 'lucide-react';
import { PERMISSIONS, type CustomerDto, type CustomerQuery } from '@saas/shared';
import { useCustomers, useDeleteCustomer } from '@/hooks/use-customers';
import { fetchAllPages, useClampPage, useServerPaging } from '@/hooks/use-server-paging';
import { api } from '@/lib/api/endpoints';
import { formatRelative } from '@/lib/utils';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, PageHeader } from '@/components/ui/primitives';
import { DataTable } from '@/components/ui/data-table';
import { DataTableColumnHeader } from '@/components/ui/data-table/data-table-column-header';
import { ImportLink } from '@/components/imports/import-link';
import { CustomerFormDialog } from './customer-form-dialog';

/** The columns the API can sort customers by, by table column id. */
const SORT_FIELDS: Record<string, NonNullable<CustomerQuery['sortBy']>> = {
  companyName: 'companyName',
  contactName: 'contactName',
  city: 'city',
  country: 'country',
  currency: 'currency',
  createdAt: 'createdAt',
};

export function CustomersView() {
  const [editing, setEditing] = useState<CustomerDto | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<CustomerDto | null>(null);

  // Paged and searched by the API: fetching the first hundred and searching
  // those in the browser hid every customer after the hundredth.
  const paging = useServerPaging({ sortFields: SORT_FIELDS });
  const { data, isPending, isError, error } = useCustomers(paging.params);
  useClampPage(paging, data?.meta?.total);
  const remove = useDeleteCustomer();

  const customers = data?.items ?? [];
  const searching = paging.debouncedSearch !== '';

  const columns = useMemo<ColumnDef<CustomerDto, any>[]>(
    () => [
      {
        accessorKey: 'companyName',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Company" />,
        cell: ({ row }) => (
          <div>
            {/*
              The row used to be inert: there was nowhere for it to go, so the
              company you sell to was the one record in the product you could
              not open.
            */}
            <Link
              href={`/customers/${row.original.id}`}
              className="font-medium text-ink hover:underline underline-offset-2"
            >
              {row.original.companyName}
            </Link>
            {row.original.email && (
              <p className="text-xs text-ink-subtle">{row.original.email}</p>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'contactName',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Contact" />,
        cell: ({ row }) => <span className="text-ink-muted">{row.original.contactName ?? '—'}</span>,
      },
      {
        accessorKey: 'city',
        header: ({ column }) => <DataTableColumnHeader column={column} title="City" />,
        cell: ({ row }) => <span className="text-ink-muted">{row.original.city ?? '—'}</span>,
      },
      {
        accessorKey: 'country',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Country" />,
        cell: ({ row }) => <span className="text-ink-muted">{row.original.country ?? '—'}</span>,
      },
      {
        accessorKey: 'currency',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Currency" />,
        cell: ({ row }) => <span className="text-ink-muted">{row.original.currency ?? '—'}</span>,
      },
      {
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Added" />,
        cell: ({ row }) => (
          <span className="text-ink-subtle text-xs whitespace-nowrap">
            {formatRelative(row.original.createdAt)}
          </span>
        ),
      },
      {
        id: 'actions',
        cell: ({ row }) => (
          <div className="flex justify-end gap-1">
            <Can permission={PERMISSIONS.CUSTOMER_UPDATE}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Edit ${row.original.companyName}`}
                onClick={() => setEditing(row.original)}
              >
                <Pencil className="size-4" />
              </Button>
            </Can>
            <Can permission={PERMISSIONS.CUSTOMER_DELETE}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Delete ${row.original.companyName}`}
                onClick={() => setPendingDelete(row.original)}
              >
                <Trash2 className="size-4 text-danger" />
              </Button>
            </Can>
          </div>
        ),
      },
    ],
    []
  );

  return (
    <>
      <PageHeader
        title="Customers"
        description={
          <>
            The companies you quote, sell to and invoice. The people you talk to, including chat
            senders, are in{' '}
            <Link href="/contacts" className="font-medium text-ink underline underline-offset-2">
              Contacts
            </Link>
            .
          </>
        }
        actions={
          <>
            <ImportLink entity="customers" />
            <Can permission={PERMISSIONS.CUSTOMER_CREATE}>
              <Button onClick={() => setCreating(true)}>
                <Plus className="size-4" />
                New customer
              </Button>
            </Can>
          </>
        }
      />

      {isError ? (
        <EmptyState
          title="Couldn't load customers"
          description={error instanceof Error ? error.message : 'Please try again.'}
        />
      ) : (
        <DataTable
          columns={columns}
          data={customers}
          isLoading={isPending}
          getRowId={(row) => row.id}
          cardTitleKey="companyName"
          cardSubtitleKey="contactName"
          enableRowSelection
          serverPagination={paging.table(data?.meta?.total)}
          serverSearch={paging.searchProps}
          serverSorting={paging.sortingProps}
          serverExport={() => fetchAllPages(api.customers.list, paging.params, { getId: (c) => c.id })}
          searchPlaceholder="Search company, contact, email or city…"
          emptyTitle={searching ? 'No matching customers' : 'No customers yet'}
          emptyDescription={
            searching
              ? 'Try a different search.'
              : 'Add your first customer to start building your book of business.'
          }
          emptyIcon={<Building2 className="size-8 text-ink-muted" />}
          emptyAction={
            searching ? undefined : <ImportLink entity="customers" label="Import from a spreadsheet" />
          }
        />
      )}

      <CustomerFormDialog
        open={creating || editing !== null}
        customer={editing}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
      />

      <Dialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        size="sm"
        title="Delete customer"
        description={`${pendingDelete?.companyName} will be removed from your customers. This can be undone by an administrator.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={async () => {
                if (!pendingDelete) return;
                await remove.mutateAsync(pendingDelete.id);
                setPendingDelete(null);
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">
          Deleting is a soft delete — the record is hidden but retained for audit purposes.
        </p>
      </Dialog>
    </>
  );
}
