'use client';

import { useState } from 'react';
import type { SampleRun } from '@/lib/sample-job';
import { SceneFrame } from '../ui';

/** The hero's rigid-box quote. Figures come from the costing engine, as props. */
export function CostPanel({ runs }: { runs: SampleRun[] }) {
  const [qty, setQty] = useState(runs[runs.length - 1].quantity);
  const run = runs.find((r) => r.quantity === qty)!;

  return (
    <SceneFrame title="Q-1042 · Rigid box 200×150×60 · Al Noor Sweets">
      <div className="p-5">
        <div className="flex items-center justify-between">
          <p className="text-sm text-ink-muted">Quantity</p>
          <div role="radiogroup" aria-label="Quantity" className="flex rounded-xl bg-paper p-1">
            {runs.map(({ quantity: q }) => (
              <button
                key={q}
                type="button"
                role="radio"
                aria-checked={qty === q}
                onClick={() => setQty(q)}
                className={`rounded-lg px-3 py-1.5 font-mono text-sm transition ${
                  qty === q ? 'bg-white shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {q.toLocaleString('en-US')}
              </button>
            ))}
          </div>
        </div>

        <p className="mt-4 text-xs text-ink-subtle">
          Bases {run.basePerSheet}-up, lids {run.lidPerSheet}-up on 1000×700 greyboard ·{' '}
          {run.sheets.toLocaleString('en-US')} sheets
        </p>

        <table className="mt-3 w-full text-sm">
          <tbody>
            {run.lines.map(([label, value]) => (
              <tr key={label} className="border-b border-line">
                <td className="py-2.5 text-ink-muted">{label}</td>
                <td className="w-1/2 px-4 py-2.5">
                  <div className="h-1.5 rounded-full bg-paper">
                    <div
                      className="h-1.5 rounded-full bg-ink/70 transition-all duration-500"
                      style={{ width: `${(value / run.unitCost) * 100}%` }}
                    />
                  </div>
                </td>
                <td className="py-2.5 text-right font-mono">{value.toFixed(2)}</td>
              </tr>
            ))}
            <tr>
              <td className="pt-3 font-medium">Unit cost</td>
              <td />
              <td className="pt-3 text-right font-mono font-medium">AED {run.unitCost.toFixed(2)}</td>
            </tr>
            <tr>
              <td className="pt-1.5 font-medium">Unit price</td>
              <td />
              <td className="pt-1.5 text-right font-mono font-medium">AED {run.unitPrice.toFixed(2)}</td>
            </tr>
          </tbody>
        </table>

        <div className="mt-4 flex items-center justify-between rounded-xl bg-good-soft px-4 py-3">
          <span className="text-sm font-medium">Margin {run.marginPct}%</span>
          <span className="text-xs text-ink-muted">Floor 25% · passes</span>
        </div>
      </div>
    </SceneFrame>
  );
}
