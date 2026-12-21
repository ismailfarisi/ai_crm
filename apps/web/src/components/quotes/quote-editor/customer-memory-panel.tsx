'use client';

import { useEffect, useState } from 'react';
import { customerMemorySchema, type CustomerMemory, type CustomerMemoryInput } from '@saas/shared';
import { apiFetch } from '@/lib/api/client';
import { formatDate, formatMoney } from '@/lib/utils';

interface Props {
  customerId: string;
  currency: string;
  total: number;
  canEdit: boolean;
}

const inputStyle = 'mt-1 block w-full rounded-md border bg-transparent px-3 py-2';
const buttonStyle = 'rounded-md border px-3 py-2 font-medium disabled:opacity-50';

export function CustomerMemoryPanel({ customerId, currency, total, canEdit }: Props) {
  const path = `/customers/${customerId}/memory`;
  const [data, setData] = useState<CustomerMemory>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    let active = true;
    apiFetch<CustomerMemory>(path, { cache: 'no-store' }).then(
      result => { if (active) setData(result); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [path, retry]);

  function reload() {
    setData(undefined);
    setFailed(false);
    setError('');
    setConflict(false);
    setEditing(false);
    setRetry(n => n + 1);
  }

  async function save(body: CustomerMemoryInput) {
    setSaving(true);
    setError('');
    try {
      await apiFetch(path, { method: 'PUT', body });
      reload();
    } catch (e) {
      const stale = (e as { status?: number }).status === 409;
      setConflict(stale);
      setError(stale ? 'Someone edited this memory. Copy your changes before reloading.' : 'Could not save memory. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  if (failed) return <p role="alert">Customer memory unavailable. <button type="button" onClick={reload}>Retry</button></p>;
  if (!data) return <p role="status" className="text-xs text-ink-muted">Loading customer memory…</p>;
  const { confirmed, history } = data;
  const { budget } = confirmed;
  const over = budget && currency === budget.currency && Math.round(total * 100) > Math.round(budget.amount * 100);

  return (
    <section aria-label="Customer memory" className="space-y-3 rounded-lg border p-4 text-sm text-ink">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Customer memory · {data.companyName}</h2>
        {canEdit && !editing && <button type="button" className={buttonStyle} onClick={() => setEditing(true)}>Edit memory</button>}
      </div>
      <p className="text-xs text-ink-muted">Internal only. Changes apply to this customer across quotes.
        {data.savedAt && ` Last saved ${formatDate(data.savedAt)}.`}
      </p>
      {editing && canEdit ? (
        <div className="space-y-2">
          <MemoryEditor initial={confirmed} currency={currency} disabled={saving || conflict} save={save}
            cancel={() => { setEditing(false); setError(''); }} />
          {error && <p role="alert">{error}</p>}
          {conflict && <button type="button" className={buttonStyle} onClick={reload}>Discard edits and reload</button>}
        </div>
      ) : (
        <div className="space-y-1 whitespace-pre-wrap break-words">
          {confirmed.preferences && <p><strong>Preferences</strong> · {confirmed.preferences}</p>}
          {confirmed.requirements && <p><strong>Recurring requirements</strong> · {confirmed.requirements}</p>}
          {budget && <p><strong>Budget per quote</strong> · {formatMoney(budget.amount, budget.currency)}
            {budget.currency !== currency && ' · Different currency, no comparison'}
            {over && <span role="status" className="font-semibold"> · Over budget by {formatMoney(total - budget.amount, currency)}</span>}
          </p>}
          {!budget && !confirmed.preferences && !confirmed.requirements && <p>No confirmed details yet.</p>}
        </div>
      )}
      {history && history.orders.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          {history.suggestions.length > 0 && <>
            <h3 className="font-medium">Past products to consider</h3>
            {history.suggestions.map((item, i) => (
              <p key={i} className="break-words">{item.description} · {item.orderCount} {item.orderCount === 1 ? 'order' : 'orders'}
                {item.matchesPreferences && ' · Similar to saved details'} · <a className="underline" href={`/orders/${item.orderId}`} target="_blank" rel="noopener noreferrer">{item.orderNumber}</a>
              </p>
            ))}
            <p className="text-xs text-ink-muted">Suggestions use up to 50 lines per recent order. Confirm with the customer before quoting.</p>
          </>}
          <details>
            <summary className="cursor-pointer">Recent orders ({history.orders.length})</summary>
            {history.orders.map(o => <p key={o.id} className="mt-1">
              <a className="underline" href={`/orders/${o.id}`} target="_blank" rel="noopener noreferrer">{o.number}</a>
              {' · '}{formatDate(o.date)} · {formatMoney(o.total, o.currency)}
            </p>)}
          </details>
        </div>
      )}
    </section>
  );
}

function MemoryEditor({ initial, currency, disabled, save, cancel }: {
  initial: CustomerMemoryInput; currency: string; disabled: boolean;
  save: (body: CustomerMemoryInput) => void; cancel: () => void;
}) {
  const [preferences, setPreferences] = useState(initial.preferences);
  const [requirements, setRequirements] = useState(initial.requirements);
  const [amount, setAmount] = useState(initial.budget?.amount.toString() ?? '');
  const [code, setCode] = useState(initial.budget?.currency ?? currency);
  const body = customerMemorySchema.safeParse({
    revision: initial.revision, preferences, requirements,
    budget: amount.trim() ? { amount: /^[0-9]+([.][0-9]{1,2})?$/.test(amount.trim()) ? Number(amount) : NaN, currency: code } : null,
  });
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <label className="block">Preferences<textarea className={inputStyle} maxLength={1000} value={preferences} onChange={e => setPreferences(e.target.value)} /></label>
      <label className="block">Recurring requirements<textarea className={inputStyle} maxLength={1000} value={requirements} onChange={e => setRequirements(e.target.value)} /></label>
      <div className="flex gap-2">
        <label className="min-w-0 flex-1">Budget per quote<input className={inputStyle} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label className="w-24">Currency<input className={inputStyle} maxLength={3} value={code} onChange={e => setCode(e.target.value.toUpperCase())} /></label>
      </div>
      {!body.success && <p role="alert">Enter a positive budget with up to two decimals and a three-letter currency, or leave the budget empty.</p>}
      <div className="flex gap-2">
        <button type="button" className={buttonStyle} disabled={!body.success} onClick={() => body.success && save(body.data)}>Save memory</button>
        <button type="button" className={buttonStyle} onClick={cancel}>Cancel</button>
      </div>
    </fieldset>
  );
}
