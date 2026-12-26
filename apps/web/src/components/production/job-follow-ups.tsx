'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  documentDay,
  DOCUMENT_TIME_ZONE,
  editJobFollowUpSchema,
  formatDisplayDate,
  PERMISSIONS,
  type JobFollowUpDto,
} from '@saas/shared';
import { useJobFollowUpAction, useJobFollowUps } from '@/hooks/use-job-follow-ups';
import { useCan } from '@/lib/session-context';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/field';
import { Alert, Badge, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui/primitives';

const HEALTH = {
  ON_TRACK: { label: 'On track', tone: 'success' },
  AT_RISK: { label: 'At risk', tone: 'warning' },
  BLOCKED: { label: 'Blocked', tone: 'danger' },
  DONE: { label: 'Finished', tone: 'success' },
  UNKNOWN: { label: 'Answered', tone: 'neutral' },
} as const;

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: DOCUMENT_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  });

/** What the AI plans to ask staff about their jobs, when and why. */
export function JobFollowUps() {
  const { data, isPending, isError, error } = useJobFollowUps();
  const [editing, setEditing] = useState<JobFollowUpDto | null>(null);

  const planned = data?.open.filter((r) => r.status === 'PLANNED') ?? [];
  const asked = data?.open.filter((r) => r.status === 'ASKED') ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Follow-ups"
        description="What the AI plans to ask staff about their jobs, and what they answered."
        actions={
          <Link
            href="/production"
            className="inline-flex h-10 items-center rounded-full border border-border-strong bg-surface px-4 text-sm text-ink hover:bg-surface-sunk"
          >
            Board
          </Link>
        }
      />

      {data && !data.enabled && (
        <Alert tone="warning">
          Nobody is being asked: job follow-ups are off for both Telegram and WhatsApp. Turn them on in{' '}
          <Link href="/settings/channels" className="underline">
            Settings, Channels
          </Link>
          .
        </Alert>
      )}

      {isError ? (
        <EmptyState
          title="Couldn't load the follow-ups"
          description={error instanceof Error ? error.message : 'Please try again.'}
        />
      ) : isPending ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <Section title="Planned" rows={planned} empty="Nothing is planned. The AI plans a question once a job is released.">
            {(row) => <Planned row={row} onEdit={() => setEditing(row)} />}
          </Section>
          <Section title="Waiting for a reply" rows={asked} empty="No question is waiting for a reply.">
            {(row) => (
              <>
                <p className="text-sm text-ink">{row.question}</p>
                <p className="text-xs text-ink-muted">
                  Asked {row.person ?? 'staff'} on {formatDateTime(row.askedAt)}
                </p>
              </>
            )}
          </Section>
          <Section title="Past week" rows={data.recent} empty="No question has been answered this week.">
            {(row) => (
              <>
                <p className="text-sm text-ink">{row.summary ?? 'No reply within a working day.'}</p>
                <p className="text-xs text-ink-muted">
                  {row.question} · {row.person ?? 'Staff'}, {formatDateTime(row.answeredAt ?? row.askedAt)}
                </p>
              </>
            )}
          </Section>
        </>
      )}

      {editing && <EditDialog row={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Section({
  title,
  rows,
  empty,
  children,
}: {
  title: string;
  rows: JobFollowUpDto[];
  empty: string;
  children: (row: JobFollowUpDto) => React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-sm font-semibold text-ink">
        {title} <span className="font-normal text-ink-subtle">{rows.length}</span>
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-muted">{empty}</p>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="space-y-1.5 px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/production/${row.workOrderId}`} className="text-sm font-semibold text-ink hover:underline">
                    {row.woNumber}
                  </Link>
                  <span className="text-sm text-ink-muted">{row.description}</span>
                  {row.status === 'ANSWERED' && row.health && (
                    <Badge tone={HEALTH[row.health].tone}>{HEALTH[row.health].label}</Badge>
                  )}
                  {row.status === 'NO_REPLY' && <Badge>No reply</Badge>}
                  {row.likelyFinish && row.status !== 'ANSWERED' && (
                    <Badge tone="warning">
                      Likely late: due {formatDisplayDate(row.dueDate!)}, may finish {formatDisplayDate(row.likelyFinish)}
                    </Badge>
                  )}
                </div>
                {children(row)}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

function Planned({ row, onEdit }: { row: JobFollowUpDto; onEdit: () => void }) {
  const canEdit = useCan({ permission: PERMISSIONS.WORK_ORDER_UPDATE });
  const action = useJobFollowUpAction();
  const busy = (kind: 'ask' | 'skip') => action.isPending && action.variables.kind === kind;
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 flex-1 basis-72 space-y-1">
        <p className="text-sm text-ink">{row.question ?? 'No question for now. The AI will look at this job again.'}</p>
        <p className="text-xs text-ink-muted">
          {formatDateTime(row.askAt)}
          {row.question && ` · ${row.person ?? 'Whoever is free to answer'}`}
          {row.edited && ' · Edited by hand'}
        </p>
        {row.reason && !row.edited && <p className="text-xs text-ink-subtle">Why: {row.reason}</p>}
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={action.isPending} onClick={onEdit}>
            {row.question ? 'Edit' : 'Write a question'}
          </Button>
          {row.question && (
            <Button
              size="sm"
              variant="outline"
              loading={busy('skip')}
              disabled={action.isPending}
              onClick={() => action.mutate({ kind: 'skip', id: row.id })}
            >
              Skip
            </Button>
          )}
          <Button
            size="sm"
            loading={busy('ask')}
            disabled={action.isPending}
            onClick={() => action.mutate({ kind: 'ask', id: row.id })}
          >
            Ask now
          </Button>
        </div>
      )}
    </div>
  );
}

function EditDialog({ row, onClose }: { row: JobFollowUpDto; onClose: () => void }) {
  const action = useJobFollowUpAction();
  const [input, setInput] = useState({
    question: row.question ?? '',
    day: documentDay(row.askAt),
    time: timeOf(row.askAt),
  });
  const parsed = editJobFollowUpSchema.safeParse(input);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Question about ${row.woNumber}`}
      description="It is sent at this time, or when work next starts if the business is closed."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={action.isPending}
            disabled={!parsed.success}
            onClick={() => action.mutate({ kind: 'edit', id: row.id, input }, { onSuccess: onClose })}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Textarea
          label="Question"
          rows={3}
          maxLength={400}
          value={input.question}
          onChange={(e) => setInput({ ...input, question: e.target.value })}
        />
        <div className="grid grid-cols-2 gap-4">
          <Input
            label="Day"
            type="date"
            value={input.day}
            onChange={(e) => setInput({ ...input, day: e.target.value })}
          />
          <Input
            label="Time (UAE)"
            type="time"
            value={input.time}
            onChange={(e) => setInput({ ...input, time: e.target.value })}
          />
        </div>
      </div>
    </Dialog>
  );
}
