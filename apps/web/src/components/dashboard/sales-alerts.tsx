import Link from 'next/link';
import type { SalesAlert, SalesAlertKind } from '@saas/shared';
import { formatDate, formatMoney } from '@/lib/utils';

const groups = {
  EXPIRING: ['Quotes expiring within 72 hours', 'quotes'],
  PAYMENT_DUE: ['Overdue payments', 'invoices'],
  FOLLOW_UP: ['Follow up after 3 days', 'quotes'],
  REORDER: ['Possible repeat orders', 'orders'],
} as const;

function detail(alert: SalesAlert) {
  const date = formatDate(alert.date);
  switch (alert.kind) {
    case 'EXPIRING': return 'Acceptance link expires ' + date;
    case 'FOLLOW_UP': return 'Sent ' + date + ' · No response recorded on the quote';
    case 'PAYMENT_DUE': return 'Due ' + date + ' · ' + formatMoney(alert.balance!, alert.currency) + ' outstanding';
    case 'REORDER': return alert.product + ' · Roughly every ' + alert.intervalDays + ' days · Estimated around ' + date;
  }
}

export function SalesAlerts({ alerts }: { alerts: SalesAlert[] | null }) {
  return (
    <section id="sales-alerts" className="scroll-mt-20 rounded-xl border border-border-control bg-surface p-5">
      <h2 className="font-semibold text-ink">Sales follow-ups</h2>
      {!alerts ? <p role="alert" className="mt-2 text-sm">Could not load sales alerts. Refresh to try again.</p>
        : !alerts.length ? <p className="mt-1 text-sm text-ink-muted">No open sales alerts.</p>
        : <>
          <p className="mt-1 text-xs text-ink-muted">Up to five per category. Check the latest conversation before contacting a customer.</p>
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(Object.keys(groups) as SalesAlertKind[]).map(kind => {
              const items = alerts.filter(a => a.kind === kind);
              if (!items.length) return null;
              const [label, route] = groups[kind];
              return (
                <details key={kind} open className="min-w-0 rounded-lg border p-3">
                  <summary className="cursor-pointer text-sm font-medium text-ink">{label} ({items.length})</summary>
                  <ul className="divide-y">
                    {items.map((a, index) => (
                      <li key={a.id + index}>
                        <Link href={`/${route}/${a.id}`} className="block break-words py-2 text-sm hover:underline">
                          <span className="font-medium">{a.reference} · {a.customer}</span>
                          <span className="block text-xs text-ink-muted">{detail(a)}</span>
                          {a.purchaseDates && <span className="block text-xs text-ink-muted">
                            Previous orders · {a.purchaseDates.map(d => formatDate(d)).join(' · ')}
                          </span>}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </div>
        </>}
    </section>
  );
}
