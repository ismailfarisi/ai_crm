'use client';

import { useState } from 'react';
import type { QuoteHistoryResults } from '@saas/shared';
import { apiFetch } from '@/lib/api/client';
import { formatDate, formatUnitPrice } from '@/lib/utils';

const reasons = { sku: 'Exact SKU', phrase: 'Exact description', terms: 'Matching words', related: 'Related terms', semantic: 'Similar meaning' };

export function QuoteHistory({ excludeQuoteId, canUseAi }: { excludeQuoteId?: string; canUseAi: boolean }) {
  const [query, setQuery] = useState('');
  const [expand, setExpand] = useState(false);
  const [result, setResult] = useState<QuoteHistoryResults>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function search() {
    if (pending || query.trim().length < 2) return;
    setPending(true);
    setFailed(false);
    setResult(undefined);
    try {
      setResult(await apiFetch<QuoteHistoryResults>('/quotes/history-search', {
        method: 'POST', body: { query: query.trim(), excludeQuoteId, expand: canUseAi && expand },
      }));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="rounded-lg border p-4 text-sm text-ink">
      <summary className="cursor-pointer font-semibold">Find similar accepted quotes</summary>
      <p className="mt-2 text-xs text-ink-muted">Historical prices are for reference only. Searching leaves this quote unchanged.</p>
      <div className="my-3 flex gap-2">
        <input aria-label="Product description or SKU" placeholder="Product description or SKU"
          className="min-w-0 flex-1 h-10 rounded-xl border border-border-control bg-surface px-3"
          disabled={pending} value={query} maxLength={200}
          onChange={e => { setQuery(e.target.value); setResult(undefined); setFailed(false); }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void search(); }
          }} />
        <button type="button" className="h-10 rounded-full border border-border-strong bg-surface px-4 font-medium hover:bg-surface-muted disabled:opacity-50"
          disabled={pending || query.trim().length < 2} onClick={search}>{pending ? 'Searching…' : 'Search'}</button>
      </div>
      {canUseAi && <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={expand} disabled={pending}
          onChange={e => { setExpand(e.target.checked); setResult(undefined); setFailed(false); }} />
        Send this search text to your AI provider for related terms
      </label>}
      <div aria-live="polite" className="space-y-2">
        {failed && <p>Search failed. Try again.</p>}
        {result?.expansion === 'unavailable' && <p>AI suggestions unavailable. Showing local results.</p>}
        {result?.matches.length === 0 && <p>No matches in accepted quotes.</p>}
        {result?.matches.map(m => (
          <div key={m.quoteId} className="mt-3 border-t pt-3">
            <a href={`/quotes/${m.quoteId}`} target="_blank" rel="noopener noreferrer" className="font-medium underline">
              {m.quoteNumber || 'Open quote'} · v{m.version}
            </a>
            <span className="text-xs text-ink-muted"> · Accepted {formatDate(m.acceptedAt)} · {reasons[m.reason]}</span>
            <p className="break-words">{m.description}{m.sku && ` · ${m.sku}`}</p>
            <p className="text-xs text-ink-muted">
              Qty {m.quantity ?? '—'} {m.uom} · Unit price {m.unitPrice == null ? '—' : formatUnitPrice(m.unitPrice, m.currency)}
              {m.discount != null && m.discount > 0 && ` before ${m.discount}% discount`}
            </p>
          </div>
        ))}
      </div>
    </details>
  );
}
