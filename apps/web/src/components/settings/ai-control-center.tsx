'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { PERMISSIONS, type AiControlReport, type AiReportPeriod } from '@saas/shared';
import { apiFetch } from '@/lib/api/client';
import { useSession } from '@/lib/session-context';
import { formatDateTime } from '@/lib/utils';
import { useAiBudgetStatus } from '@/hooks/use-ai';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const labels = { quantity: 'Quantity', unitPrice: 'Unit price', discount: 'Discount' };
const card = 'min-w-0 rounded-xl border border-border/50 bg-surface p-4';
const muted = 'text-xs text-ink-muted';
const link = 'font-medium underline underline-offset-4';
const duration = (ms: number | null) => ms === null ? '—' : ms.toLocaleString('en-US') + ' ms';

export function AiControlCenter() {
  const [period, setPeriod] = useState<AiReportPeriod>('month');
  const { session, can } = useSession();
  const budget = useAiBudgetStatus();
  const report = useQuery({
    queryKey: ['ai', 'control', session.organization.id, session.user.id, can(PERMISSIONS.QUOTE_READ), period],
    queryFn: ({ signal }) => apiFetch<AiControlReport>('/ai/control', { query: { period }, signal, cache: 'no-store' }),
    enabled: can(PERMISSIONS.AI_MANAGE),
    retry: false,
  });
  const status = budget.data;
  const cap = status?.budget;
  return (
    <section aria-label="AI control center" className="space-y-4 text-sm text-ink">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">AI control center</h1>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Reporting period" className="h-10 rounded-xl border border-border-control bg-surface px-3"
            value={period} onChange={e => setPeriod(e.target.value as AiReportPeriod)}>
            <option value="month">This month (UTC)</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>
          <button type="button" disabled={report.isFetching || budget.isFetching}
            className="h-10 rounded-full border border-border-strong bg-surface px-4 font-medium hover:bg-surface-muted disabled:opacity-50"
            onClick={() => { void report.refetch(); void budget.refetch(); }}>Refresh</button>
        </div>
      </div>
      <nav aria-label="AI controls" className="flex flex-wrap gap-4">
        <a className={link} href="#providers">Providers and models</a>
        <a className={link} href="#agents">Manage agents</a>
        <a className={link} href="#budget">Budget and email permissions</a>
      </nav>
      <div className={card}>
        <h2 className="font-semibold">Current month · UTC</h2>
        {budget.isError ? <p role="alert">Budget status unavailable.</p> : !status ? <p>Checking budget…</p> : <>
          <div className="mt-2 flex flex-wrap justify-between gap-2">
            <span>{usd.format(status.currentSpendUsd)} estimated spend {cap && 'of ' + usd.format(cap.monthlyBudgetUsd)}</span>
            <span>{!cap ? 'No cap set' : !cap.isEnabled ? 'Guard disabled' : status.isOverBudget ? 'Cap reached' : status.isNearLimit ? 'Near cap' : 'Guard enabled'}</span>
            <span>AI-written automation emails to customers · {status.automationAiEmailToCustomers ? 'Allowed' : 'Disabled'}</span>
          </div>
          {cap && <progress aria-label="Monthly budget used" className="mt-3 h-2 w-full" max={100} value={Math.min(100, status.percentage ?? 0)} />}
        </>}
      </div>
      {report.isError ? <p role="alert">Could not load the report. Refresh to retry.</p> : report.data ?
        <AiReport report={report.data} /> : <p role="status">Loading AI activity…</p>}
    </section>
  );
}

export function AiReport({ report }: { report: AiControlReport }) {
  const { totals: t, breakdown, quotes } = report;
  const metrics = [
    ['Logged attempts', t.calls.toLocaleString('en-US'), t.failed + ' failed'],
    ['Estimated spend', usd.format(t.estimatedUsd), 'USD · provider usage'],
    ['Call success', t.calls ? ((1 - t.failed / t.calls) * 100).toFixed(1) + '%' : '—', 'Share of logged attempts that succeeded'],
    ['95th percentile', duration(t.p95Ms), 'Duration of timed attempts'],
  ];
  return (
    <div className="space-y-4">
      <p className={muted}>{formatDateTime(report.start)} – {formatDateTime(report.end)} · Call success measures whether a request completed.</p>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(([title, value, detail]) => <div key={title} className={card}>
          <dt className={muted}>{title}</dt>
          <dd className="my-1 break-words text-xl font-semibold tabular-nums">{value}</dd>
          <dd className={muted}>{detail}</dd>
        </div>)}
      </dl>
      <div className={card}>
        <h2 className="font-semibold">Usage by feature and model</h2>
        {!t.calls ? <p className="mt-2">No AI calls logged in this period.</p> : <>
          <p className="my-2 text-xs text-ink-muted">Input tokens {t.inputTokens.toLocaleString('en-US')} · Output {t.outputTokens.toLocaleString('en-US')} · Cache reads {t.cachedTokens.toLocaleString('en-US')}</p>
          <div className="max-h-80 overflow-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="sticky top-0 bg-surface"><tr>{['Feature', 'Provider / model', 'Calls', 'Failed', 'P95', 'Est. USD'].map(h => <th className="py-2 pr-4" key={h}>{h}</th>)}</tr></thead>
              <tbody>{breakdown.map((r,i) => <tr key={i} className="border-t border-border/40">
                <td className="py-3 pr-4">{r.feature}</td><td className="pr-4">{r.provider} / {r.model}</td>
                <td className="pr-4">{r.calls}</td><td className={r.failed ? 'pr-4 font-semibold text-danger' : 'pr-4'}>{r.failed}</td>
                <td className="whitespace-nowrap pr-4">{duration(r.p95Ms)}</td><td>{usd.format(r.estimatedUsd)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>}
      </div>
      {quotes && <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className={card}>
          <h2 className="font-semibold">AI quotes awaiting review · Live</h2>
          <p className="my-2">{quotes.drafts} drafts · {quotes.pending} awaiting approval</p>
          {quotes.queue.length > 0 && <p className={muted}>Oldest updates first · Up to five quotes</p>}
          {quotes.queue.map(q => <Link key={q.id} className="mt-2 flex flex-wrap justify-between gap-1" href={`/quotes/${q.id}`}>
            <span className={link}>{q.reference || 'Open quote'}</span><span>{formatDateTime(q.updatedAt)}</span>
          </Link>)}
        </div>
        <div className={card}>
          <h2 className="font-semibold">Saved corrections · Selected period</h2>
          <p className="my-2">Quantity {quotes.corrections.quantity} · Unit price {quotes.corrections.unitPrice} · Discount {quotes.corrections.discount}</p>
          <p className={muted}>Staff-selected changes still saved on current quote versions. Only approved quotes inform suggestions.</p>
          {quotes.recent.map((q,i) => <Link key={i} className="mt-2 flex flex-wrap justify-between gap-1" href={`/quotes/${q.id}`}>
            <span className={link}>{q.reference || 'Open quote'} · {labels[q.field]}</span><span>{formatDateTime(q.recordedAt)}</span>
          </Link>)}
        </div>
      </div>}
    </div>
  );
}
