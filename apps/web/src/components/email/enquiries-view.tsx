'use client';

import { useState } from 'react';
import Link from 'next/link';
import { MailQuestion } from 'lucide-react';
import type { EnquiryStatus, TrackedEnquiry } from '@saas/shared';
import { useEnquiries } from '@/hooks/use-email';
import { formatDate } from '@/lib/utils';
import { Select } from '@/components/ui/field';
import { Alert, Badge, EmptyState, PageHeader, Skeleton } from '@/components/ui/primitives';

const PERIODS = [7, 14, 30, 60, 90] as const;

const STATUS_LABEL: Record<EnquiryStatus, string> = {
  overdue: 'Overdue',
  waiting: 'Waiting',
  forwarded_only: 'Forwarded only',
  answered: 'Answered',
};

const STATUS_TONE: Record<EnquiryStatus, 'danger' | 'warning' | 'info' | 'success'> = {
  overdue: 'danger',
  waiting: 'warning',
  forwarded_only: 'info',
  answered: 'success',
};

/** "Today", "1 day", "4 days": how long the last customer message has waited. */
export function waitingLabel(days: number): string {
  if (days <= 0) return 'Today';
  return days === 1 ? '1 day' : `${days} days`;
}

/**
 * Requests for quotation in the mail synced into the CRM that nobody has
 * answered yet: how many, which are past the shop's reply target, which were
 * only forwarded inside the company, and which customers have chased.
 *
 * Reads only. It never connects to a mailbox itself; it works from what the
 * connected accounts have already synced.
 */
export function EnquiriesView() {
  const [days, setDays] = useState<number>(30);
  const { data, isLoading, error } = useEnquiries(days);

  return (
    <div className="space-y-6">
      <PageHeader
        title="RFQ follow-ups"
        description="Requests for quotation in your synced mail that still need a reply, longest wait first."
        actions={
          <Select
            aria-label="How far back to look"
            value={String(days)}
            onChange={(e) => setDays(Number(e.target.value))}
            options={PERIODS.map((p) => ({ value: String(p), label: `Last ${p} days` }))}
          />
        }
      />

      {error ? (
        <Alert>{error instanceof Error ? error.message : 'Could not load the requests'}</Alert>
      ) : isLoading || !data ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <Stat label="Need a reply" value={data.counts.needsReply} />
            <Stat
              label={`Over ${data.slaDays} ${data.slaDays === 1 ? 'day' : 'days'}`}
              value={data.counts.overdue}
              tone={data.counts.overdue > 0 ? 'danger' : undefined}
            />
            <Stat label="Forwarded, no reply" value={data.counts.forwardedOnly} />
            <Stat label="Customer chasers" value={data.counts.unansweredFollowUps} />
          </div>

          {data.needsReply.length === 0 ? (
            <EmptyState
              icon={<MailQuestion className="h-8 w-8" />}
              title="Nothing waiting"
              description={`Every request for quotation from the last ${days} days has a reply. Only mail from connected accounts is checked.`}
            />
          ) : (
            <EnquiryTable rows={data.needsReply} />
          )}

          {data.answered.length > 0 && (
            <details className="rounded-2xl border border-border bg-surface p-4 shadow-2xs">
              <summary className="cursor-pointer text-sm font-semibold text-ink">
                Answered ({data.answered.length})
              </summary>
              <div className="mt-3">
                <EnquiryTable rows={data.answered} />
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'danger' }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4 shadow-2xs">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className={tone === 'danger' ? 'text-2xl font-bold text-danger' : 'text-2xl font-bold text-ink'}>
        {value}
      </p>
    </div>
  );
}

function EnquiryTable({ rows }: { rows: TrackedEnquiry[] }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-border bg-surface shadow-2xs">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border text-xs text-ink-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Request</th>
            <th className="px-4 py-2 font-medium">From</th>
            <th className="px-4 py-2 font-medium">Status</th>
            <th className="px-4 py-2 font-medium">Waiting</th>
            <th className="px-4 py-2 font-medium">Last reply</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.threadId} className="border-b border-border/60 last:border-0">
              <td className="px-4 py-2">
                <Link
                  href={`/email?thread=${encodeURIComponent(row.threadId)}`}
                  className="font-medium text-ink hover:underline"
                >
                  {row.subject || '(no subject)'}
                </Link>
                <span className="block text-xs text-ink-muted">
                  {row.kind === 'follow_up' ? 'Customer chasing' : 'Request for quotation'}
                  {row.unansweredFollowUps > 0 &&
                    ` · ${row.unansweredFollowUps} unanswered ${row.unansweredFollowUps === 1 ? 'chaser' : 'chasers'}`}
                  {row.forwardedTo.length > 0 && ` · forwarded to ${row.forwardedTo.join(', ')}`}
                </span>
              </td>
              <td className="px-4 py-2 text-ink-muted">{row.customerEmail ?? 'Unknown'}</td>
              <td className="px-4 py-2">
                <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
              </td>
              <td className="px-4 py-2 text-ink">
                {row.status === 'answered' ? '—' : waitingLabel(row.daysWaiting)}
              </td>
              <td className="px-4 py-2 text-ink-muted">
                {row.lastReplyAt ? formatDate(row.lastReplyAt) : 'None yet'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
