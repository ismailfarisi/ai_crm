'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ColumnDef } from '@tanstack/react-table';
import { Bot, User, Check, X, FileText, Download, Printer } from 'lucide-react';
import { QuoteStatusBadge } from '@/components/quotes/quote-status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/primitives';
import { DataTable } from '@/components/ui/data-table';
import { DataTableColumnHeader } from '@/components/ui/data-table/data-table-column-header';
import { quoteDisplayStatus, type QuoteDisplayStatus } from '@saas/shared';
import { type Quote, useDownloadQuotePdf } from '@/hooks/use-quotes';
import { formatMoney, formatDate } from '@/lib/utils';

/**
 * A quote as the table shows it: `status` is the state a person sees, so an
 * approved quote reads SENT once it went out and ACCEPTED once the customer
 * accepted it, in the badge, search,
 * sorting, cards and the CSV or JSON export alike.
 */
type QuoteRow = Omit<Quote, 'status'> & { status: QuoteDisplayStatus };

interface QuotesTableProps {
  quotes: Quote[];
  isLoading?: boolean;
  /** What was typed in the page's search box, so an empty list can say why it is empty. */
  searchTerm?: string;
  /**
   * Opens the approve or reject confirmation. The row never signals on its
   * own: a decision is always made looking at the total and the margin.
   */
  onDecide?: (quote: Quote, action: 'APPROVE' | 'REJECT') => void;
  onPrint?: (quote: Quote) => void;
}

export function QuotesTable({ quotes, isLoading = false, searchTerm = '', onDecide, onPrint }: QuotesTableProps) {
  const downloadPdf = useDownloadQuotePdf();

  const rows = useMemo<QuoteRow[]>(
    () => quotes.map((quote) => ({ ...quote, status: quoteDisplayStatus(quote) })),
    [quotes],
  );
  const byId = useMemo(() => new Map(quotes.map((quote) => [quote.id, quote])), [quotes]);

  const columns = useMemo<ColumnDef<QuoteRow, any>[]>(
    () => [
      {
        accessorKey: 'title',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Title" />,
        cell: ({ row }) => (
          <div>
            <Link
              href={`/quotes/${row.original.id}`}
              className="font-medium text-ink hover:underline underline-offset-2 inline-flex flex-col"
            >
              <span>{row.original.title}</span>
              {/* The reference is meta: one quiet line that never wraps. */}
              {row.original.quoteNumber && (
                <span className="whitespace-nowrap font-mono text-[11px] font-normal text-ink-muted">
                  {row.original.quoteNumber}
                </span>
              )}
            </Link>
            {row.original.prompt && (
              <div className="mt-0.5 text-xs text-ink-subtle line-clamp-1 max-w-xs">
                Prompt: &quot;{row.original.prompt}&quot;
              </div>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'customerName',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Customer" />,
        cell: ({ row }) => (
          <span className="text-ink font-medium">
            {row.original.customerName || '—'}
          </span>
        ),
      },
      {
        accessorKey: 'createdBy',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Created By" />,
        cell: ({ row }) =>
          row.original.createdBy === 'AI' ? (
            <Badge tone="brand" className="gap-1">
              <Bot className="size-3" />
              AI
            </Badge>
          ) : (
            <Badge tone="neutral" className="gap-1">
              <User className="size-3" />
              Human
            </Badge>
          ),
      },
      {
        id: 'items',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Items" />,
        cell: ({ row }) => {
          const itemsCount = row.original.items ? row.original.items.length : 0;
          return (
            <span className="whitespace-nowrap text-ink-muted">
              {itemsCount} {itemsCount === 1 ? 'item' : 'items'}
            </span>
          );
        },
      },
      {
        accessorKey: 'totalAmount',
        sortingFn: (rowA, rowB) => (Number(rowA.original.totalAmount) || 0) - (Number(rowB.original.totalAmount) || 0),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Total Amount" />,
        cell: ({ row }) => (
          <span className="font-medium tabular-nums text-ink">
            {formatMoney(Number(row.original.totalAmount) || 0, row.original.currency)}
          </span>
        ),
      },
      {
        accessorKey: 'status',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
        cell: ({ row }) => <QuoteStatusBadge status={row.original.status} />,
      },
      {
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Created At" />,
        cell: ({ row }) => {
          const formattedDate = row.original.createdAt
            ? formatDate(row.original.createdAt)
            : 'N/A';
          return <span className="text-ink-muted text-xs whitespace-nowrap">{formattedDate}</span>;
        },
      },
      {
        id: 'actions',
        cell: ({ row }) => {
          const quote = byId.get(row.original.id);
          if (!quote) return null;
          const label = quote.quoteNumber || quote.title || 'quote';

          return (
            <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
              {onPrint && (
                <button
                  type="button"
                  onClick={() => onPrint(quote)}
                  title="Print / Preview"
                  className="grid size-10 shrink-0 place-items-center rounded-full text-ink-subtle hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer sm:size-8"
                  aria-label={`Print preview for ${quote.quoteNumber || 'quote'}`}
                >
                  <Printer className="size-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => downloadPdf(quote)}
                title="Download PDF"
                className="grid size-10 shrink-0 place-items-center rounded-full text-ink-subtle hover:bg-surface-muted hover:text-ink transition-colors cursor-pointer sm:size-8"
                aria-label={`Download PDF for ${quote.quoteNumber || 'quote'}`}
              >
                <Download className="size-4" />
              </button>

              {/* Outline, not amber: a list of quotes would otherwise be a column of primary buttons. */}
              {quote.status === 'AWAITING_APPROVAL' && onDecide && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Approve ${label}`}
                    onClick={() => onDecide(quote, 'APPROVE')}
                  >
                    <Check className="size-3.5" />
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger hover:text-danger"
                    aria-label={`Reject ${label}`}
                    onClick={() => onDecide(quote, 'REJECT')}
                  >
                    <X className="size-3.5" />
                    Reject
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [onDecide, downloadPdf, onPrint, byId]
  );

  return (
    <DataTable
      columns={columns}
      data={rows}
      isLoading={isLoading}
      getRowId={(row) => row.id}
      cardTitleKey="title"
      enableRowSelection
      // The page has its own search box, which the figures above follow.
      enableSearch={false}
      emptyTitle={searchTerm.trim() ? `No quotes match “${searchTerm.trim()}”` : 'No quotes yet'}
      emptyDescription={
        searchTerm.trim()
          ? 'Try fewer words, the quote number, the customer, or a size such as 200x150.'
          : 'Create your first quote, or draft one with AI.'
      }
      emptyIcon={<FileText className="size-8 text-ink-muted" />}
    />
  );
}
