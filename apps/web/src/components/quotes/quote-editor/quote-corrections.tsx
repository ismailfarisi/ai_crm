'use client';

import { useEffect, useState } from 'react';
import { correctionProduct, correctionValue, quoteLineSubtotal, type QuoteCorrection, type QuoteLineItem, type QuoteSuggestion } from '@saas/shared';
import { apiFetch } from '@/lib/api/client';
import { formatMoney, formatUnitPrice } from '@/lib/utils';

const names = { quantity: 'Quantity', unitPrice: 'Unit price', discount: 'Discount' };

export function correctionKey(edit: QuoteCorrection) {
  return JSON.stringify([edit.lineId, edit.field, edit.from, edit.to]);
}

interface Props {
  id: string;
  currency: string;
  items: QuoteLineItem[];
  original: QuoteLineItem[];
  edits: QuoteCorrection[];
  selected: string[];
  select: (keys: string[]) => void;
  onChange: (items: QuoteLineItem[]) => void;
}

export function QuoteCorrections({ id, currency, items, original, edits, selected, select, onChange }: Props) {
  const [suggestions, setSuggestions] = useState<QuoteSuggestion[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    apiFetch<QuoteSuggestion[]>(`/quotes/${id}/corrections`, { cache: 'no-store' }).then(
      data => { if (active) setSuggestions(data); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [id]);

  const visible = suggestions.filter(s => {
    const line = items.find(item => item.id === s.lineId);
    const prior = original.find(item => item.id === s.lineId);
    return line && prior && correctionProduct(line) === correctionProduct(prior) &&
      correctionValue(line, s.field) === s.from && (s.field === 'quantity' || line.quantity === prior.quantity);
  });

  function describe(edit: QuoteCorrection) {
    const display = (n: number) => edit.field === 'unitPrice' ? formatUnitPrice(n, currency)
      : edit.field === 'discount' ? n + '%' : String(n);
    const index = items.findIndex(item => item.id === edit.lineId);
    return `Line ${index + 1} · ${items[index]?.description} · ${names[edit.field]} ${display(edit.from)} → ${display(edit.to)}`;
  }

  function apply(s: QuoteSuggestion) {
    onChange(items.map(item => {
      if (item.id !== s.lineId) return item;
      const next = { ...item, [s.field]: s.to };
      return { ...next, subtotal: quoteLineSubtotal(next) };
    }));
  }

  if (!visible.length && !edits.length && !failed) return null;
  return (
    <section aria-label="AI quote corrections" className="space-y-3 rounded-lg border p-4 text-sm text-ink">
      {failed && <p>Past corrections are unavailable. You can still edit this quote.</p>}
      {visible.length > 0 && <>
        <h3 className="font-semibold">Corrections from approved quotes</h3>
        <p className="text-xs text-ink-muted">Check the current request before applying a change. Review the draft before saving.</p>
        {visible.map(s => (
          <div key={correctionKey(s)} className="flex flex-wrap items-center gap-2">
            <span>{describe(s)}</span>
            <a className="underline" target="_blank" rel="noopener noreferrer" href={`/quotes/${s.quoteId}`}>{s.quoteNumber || 'View source'}</a>
            {s.support > 1 && <span>Seen on {s.support} quotes</span>}
            <button type="button" className="rounded-md border px-3 py-1" onClick={() => apply(s)}>Apply to draft</button>
          </div>
        ))}
      </>}
      {edits.length > 0 && <>
        <h3 className="font-semibold">Remember corrections on save</h3>
        <p className="text-xs text-ink-muted">Select only repeatable fixes. After approval, staff can reuse them for this customer and product. Leave one-time changes unchecked.</p>
        {edits.map(edit => {
          const key = correctionKey(edit);
          const checked = selected.includes(key);
          return <label className="flex items-center gap-2" key={key}>
            <input type="checkbox" checked={checked} disabled={!checked && selected.length >= 50}
              onChange={() => select(checked ? selected.filter(k => k !== key) : [...selected, key])} />
            {describe(edit)}
          </label>;
        })}
      </>}
    </section>
  );
}
