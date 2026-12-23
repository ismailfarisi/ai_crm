'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { PERMISSIONS } from '@saas/shared';
import { Can } from '@/components/auth/can';
import { useSession } from '@/lib/session-context';
import { apiFetch } from '@/lib/api/client';

type Plan = { steps: string[]; search: string; unread: boolean; today: boolean };
type Item = { id: string; name: string; plan: Plan };
type State = {
  memories: { id: string; note: string }[];
  routines: (Item & { cadence: string; next_run: string | null; failures: number })[];
  runs: (Item & { ok: boolean; rating: boolean | null; source: string; created_at: string })[];
  metrics: { runs: number; failed: number; helpful: number; poor: number; averageMs: number };
};
const button =
  'h-10 rounded-full border border-border-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-muted disabled:opacity-50';
const panel = 'rounded-xl border border-border bg-surface p-5 space-y-3';
const field = 'h-10 rounded-xl border border-border-control bg-surface px-3 text-sm text-ink min-w-0';
const choices = {
  gmail: 'Gmail',
  sales: 'Quote follow-ups',
  payments: 'Overdue payments',
  pricing: 'Accepted prices',
  summary: 'Summarize mail',
  reply: 'Draft a reply',
  quote: 'Draft a quote',
};
const initial: Plan = { steps: ['gmail'], search: '', unread: true, today: false };

export default function Page({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const { run } = use(searchParams);
  return (
    <Can permission={PERMISSIONS.ASSISTANT_USE} fallback={<p>Assistant access required.</p>}>
      <Workspace selected={run} />
    </Can>
  );
}

function Workspace({ selected }: { selected?: string }) {
  const { session } = useSession();
  const state = useQuery({
    queryKey: ['business-agent', session.organization.id, session.user.id],
    queryFn: () => apiFetch<State>('/business-agent'),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [plan, setPlan] = useState(initial);
  const [cadence, setCadence] = useState('manual');
  const [output, setOutput] = useState('');
  const action = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ text?: string }>('/business-agent', { method: 'POST', body }),
    onSuccess: async (result, body) => {
      setOutput(result.text || 'Changes saved.');
      if (body.op === 'ask') setMessage('');
      await state.refetch();
    },
  });
  const submit = action.mutate;
  const data = state.data;
  if (!data) return <p>{state.isError ? 'Unable to load your routines.' : 'Loading routines…'}</p>;
  const m = data.metrics;
  const manual = plan.steps.some((s) => s === 'summary' || s === 'reply' || s === 'quote');
  const selectedRoutine = data.routines.find((r) => r.id === selected);
  function edit(item: Item) {
    setName(item.name);
    setPlan(item.plan);
    setCadence('manual');
    document.getElementById('routine-name')?.focus();
  }
  return (
    <fieldset disabled={action.isPending} className="mx-auto max-w-5xl min-w-0 space-y-5 pb-12 text-ink">
      <Link className="text-sm underline" href="/assistant">
        ← Assistant
      </Link>
      <h1 className="text-2xl font-semibold">Business routines</h1>
      {selectedRoutine && (
        <button className={button} onClick={() => submit({ op: 'run', plan: selectedRoutine.plan })}>
          Review current results for {selectedRoutine.name}
        </button>
      )}
      <div className={panel}>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit({ op: 'ask', message });
          }}
        >
          <input
            required
            maxLength={500}
            aria-label="Business request"
            value={message}
            className={field + ' flex-1 basis-64'}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Check Gmail from AHS Properties and draft a reply"
          />
          <button className={button}>Ask</button>
        </form>
        <div className="flex flex-wrap gap-2">
          {['Morning briefing', 'Check unread Gmail', 'Overdue payments', 'Repeat last check'].map((q) => (
            <button className={button} key={q} onClick={() => submit({ op: 'ask', message: q })}>
              {q}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-muted">
          Uses your synced Gmail inbox. AI drafts use the latest matching email and your saved preferences.
          Review drafts before copying them. Nothing is sent.
        </p>
        <div role="status" className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-sm">
          {action.isPending ? 'Working…' : action.error?.message || output}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <section className={panel}>
          <h2 className="font-semibold">Build a routine</h2>
          <input
            className={field + ' w-full'}
            id="routine-name"
            aria-label="Routine name"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name your routine"
          />
          <div className="grid grid-cols-2 gap-3">
            {Object.entries(choices).map(([key, label]) => (
              <label key={key} className="text-sm">
                <input
                  type="checkbox"
                  checked={plan.steps.includes(key)}
                  onChange={(e) => {
                    if (e.target.checked && ['summary', 'reply', 'quote'].includes(key)) setCadence('manual');
                    setPlan({
                      ...plan,
                      steps: e.target.checked ? [...plan.steps, key] : plan.steps.filter((s) => s !== key),
                    });
                  }}
                />{' '}
                {label}
              </label>
            ))}
          </div>
          <input
            aria-label="Mail and pricing search"
            className={field + ' w-full'}
            placeholder="Sender, subject or pricing search"
            value={plan.search}
            maxLength={100}
            onChange={(e) => setPlan({ ...plan, search: e.target.value })}
          />
          <div className="flex gap-4 text-sm">
            {(['unread', 'today'] as const).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={plan[k]}
                  onChange={(e) => setPlan({ ...plan, [k]: e.target.checked })}
                />{' '}
                {k === 'today' ? 'Today’s mail' : 'Unread mail'}
              </label>
            ))}
          </div>
          <select
            className={field + ' w-full'}
            value={cadence}
            onChange={(e) => setCadence(e.target.value)}
            aria-label="Schedule"
          >
            <option value="manual">Run on request</option>
            {!manual && (
              <>
                <option value="daily">Daily at 8 AM Dubai time</option>
                <option value="heartbeat">Check every 15 minutes for changes</option>
              </>
            )}
          </select>
          <p className="text-xs text-ink-muted">
            Scheduled checks notify you in the CRM bell. Summaries and drafts run on request only. Saving the
            same steps and filters updates the existing routine.
          </p>
          <div className="flex gap-2">
            <button
              className={button}
              disabled={!plan.steps.length}
              onClick={() => submit({ op: 'run', plan })}
            >
              Try now
            </button>
            <button
              className={button}
              disabled={!plan.steps.length}
              onClick={() => submit({ op: 'save', name, plan, cadence })}
            >
              Save routine
            </button>
          </div>
        </section>
        <section className={panel}>
          <h2 className="font-semibold">Saved and suggested</h2>
          <p className="text-sm text-ink-muted">
            Three successful requests in 30 days suggest a routine. Review it before scheduling. Say “Run
            routine” followed by its name in your linked chat.
          </p>
          {data.routines.map((r) => (
            <div key={r.id} className="space-y-2 border-t border-border pt-3 text-sm">
              <strong>{r.name}</strong> · {r.cadence}
              <p>
                {r.plan.steps.join(' + ')} {r.plan.search} {r.plan.unread ? ' · unread' : ''}{' '}
                {r.plan.today ? ' · today' : ''}
              </p>
              {r.failures > 0 && <p>{r.failures} failed checks. Review access and settings.</p>}
              <div className="flex flex-wrap gap-2">
                <button className={button} onClick={() => edit(r)}>
                  Review
                </button>
                <button className={button} onClick={() => submit({ op: 'run', plan: r.plan })}>
                  Run
                </button>
                {['daily', 'heartbeat'].includes(r.cadence) && (
                  <button
                    className={button}
                    onClick={() => submit({ op: 'save', name: r.name, plan: r.plan, cadence: 'paused' })}
                  >
                    Pause
                  </button>
                )}
                <button
                  className={button}
                  onClick={() => submit({ op: 'remove', kind: 'routine', id: r.id })}
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </section>
      </div>
      <section className={panel}>
        <h2 className="font-semibold">Private memory</h2>
        <p className="text-sm text-ink-muted">
          Type “Remember I prefer concise replies” above. Drafts use your eight newest notes. Never save
          passwords or secrets.
        </p>
        {data.memories.map((note) => (
          <div className="flex items-center justify-between gap-2 text-sm" key={note.id}>
            <span className="break-words">{note.note}</span>
            <button className={button} onClick={() => submit({ op: 'remove', kind: 'memory', id: note.id })}>
              Forget
            </button>
          </div>
        ))}
      </section>
      <section className={panel}>
        <h2 className="font-semibold">Performance · latest 50 runs</h2>
        <p className="text-sm">
          {m.runs} runs · {m.failed} failed · {m.averageMs} ms average · {m.helpful} helpful · {m.poor}{' '}
          unhelpful
        </p>
        <p className="text-xs text-ink-muted">
          Two unhelpful ratings within 30 days or three consecutive scheduled failures pause a schedule.
        </p>
        {data.runs.slice(0, 10).map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-sm">
            <span className="min-w-0 flex-1 basis-48">
              {r.name} · {r.source} · {r.ok ? 'Completed' : 'Failed'}
            </span>
            <button className={button} onClick={() => edit(r)}>
              Reuse
            </button>
            {[true, false].map((value) => (
              <button
                className={button}
                key={String(value)}
                disabled={r.rating === value}
                onClick={() => submit({ op: 'rate', id: r.id, helpful: value })}
              >
                {value ? 'Helpful' : 'Unhelpful'}
              </button>
            ))}
          </div>
        ))}
      </section>
    </fieldset>
  );
}
