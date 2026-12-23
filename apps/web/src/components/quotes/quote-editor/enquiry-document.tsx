'use client';

import { useState } from 'react';
import type { RfqItemSpec, QuoteLineItem } from '@saas/shared';
import { apiUpload } from '@/lib/api/client';
import { Button } from '@/components/ui/button';

type Reading = Pick<RfqItemSpec, 'description' | 'quantity' | 'length_mm' | 'width_mm' | 'height_mm' | 'diameter_mm'>;
type Row = { description: string; quantity: string; price: string };

function toRow(item: Reading): Row {
  const dimensions = [
    ['L', item.length_mm], ['W', item.width_mm], ['H', item.height_mm], ['Ø', item.diameter_mm],
  ].filter(([, value]) => value != null).map(([label, value]) => `${label} ${value} mm`);
  return {
    description: [item.description, ...dimensions].join(' · '),
    quantity: String(item.quantity ?? ''),
    price: '',
  };
}

export function EnquiryDocument({ currency, onReview }: {
  currency: string;
  onReview: (lines: QuoteLineItem[]) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function read() {
    if (!file) return;
    setBusy(true);
    setError('');
    setRows([]);
    try {
      const result = await apiUpload<Reading[]>('/quotes/read-enquiry', file);
      if (!result.length) setError('No clear items found. Enter the request manually below.');
      setRows(result.map(toRow));
    } catch {
      setError('Could not read this file. Check the format and AI configuration or enter the request below.');
    } finally {
      setBusy(false);
    }
  }

  function review() {
    const lines: QuoteLineItem[] = [];
    for (const row of rows) {
      const quantity = Number(row.quantity);
      const unitPrice = Number(row.price);
      if (!row.description.trim() || !Number.isSafeInteger(quantity) || quantity < 1 ||
          !/^\d+(\.\d{1,4})?$/.test(row.price) || !(unitPrice > 0) || !Number.isFinite(quantity * unitPrice)) {
        setError('Check each description, whole quantity and positive unit price.');
        return;
      }
      lines.push({
        id: crypto.randomUUID(), type: 'product', description: row.description.trim(),
        quantity, unitPrice, subtotal: Number((quantity * unitPrice).toFixed(2)),
      });
    }
    setError('');
    onReview(lines);
  }

  return (
    <section aria-label="Read an RFQ" className="space-y-3 rounded-xl border border-border p-4">
      <h3 className="text-sm font-semibold">Read a PDF or photo</h3>
      <p className="text-xs text-ink-muted">Reading sends the file to your configured AI provider. PDF, PNG or JPEG up to 5 MB.</p>
      <input type="file" aria-label="RFQ file" className="w-full text-xs" disabled={busy}
        accept="application/pdf,image/png,image/jpeg" onChange={(event) => {
          const next = event.target.files?.[0];
          setRows([]);
          const valid = next && next.size > 0 && next.size <= 5 * 1024 * 1024;
          setFile(valid ? next : null);
          setError(next && !valid ? 'Choose a non-empty file up to 5 MB.' : '');
        }} />
      <Button type="button" variant="outline" disabled={!file || busy} onClick={read}>
        {busy ? 'Reading…' : 'Read document'}
      </Button>
      {rows.length > 0 && (
        <>
          <p className="text-xs text-ink-muted">Compare every line with the original. Correct dimensions and quantities, then enter your selling prices.</p>
          {rows.map((row, index) => (
            <fieldset key={index} className="grid grid-cols-2 gap-2">
              {(['description', 'quantity', 'price'] as const).map((key) => (
                <label key={key} className={key === 'description' ? 'col-span-2 text-xs' : 'text-xs'}>
                  {key === 'price' ? `Unit price (${currency})` : key === 'quantity' ? 'Pieces' : 'Description and dimensions'}
                  <input className="mt-1 w-full rounded-xl border border-border-control bg-surface p-2 text-sm"
                    inputMode={key === 'price' ? 'decimal' : key === 'quantity' ? 'numeric' : 'text'}
                    value={row[key]} onChange={(event) => {
                      const value = event.target.value;
                      setRows(rows.map((r, i) => i === index ? { ...r, [key]: value } : r));
                    }} />
                </label>
              ))}
              <button type="button" className="text-left text-xs underline" onClick={() => setRows(rows.filter((_, i) => i !== index))}>Remove line</button>
            </fieldset>
          ))}
          <Button type="button" onClick={review}>Preview document lines</Button>
        </>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </section>
  );
}
