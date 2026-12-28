'use client';

import { useMemo, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  DIELINE_LAYERS,
  dielineSvg,
  usedDielineLines,
  type DielineDrawing,
  type DielineLine,
} from '@saas/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const ZOOMS = [1, 1.5, 2, 3, 4, 6];

/** The drawing on screen: every piece or one of them, with each kind of line switched on or off. */
export function DielineSheet({ drawing }: { drawing: DielineDrawing }) {
  const [part, setPart] = useState<string | null>(null);
  const [hidden, setHidden] = useState<DielineLine[]>([]);
  const [zoom, setZoom] = useState(0);
  const only = drawing.parts.some((p) => p.id === part) ? part : null;
  const lines = usedDielineLines(only ? drawing.parts.filter((p) => p.id === only) : drawing.parts);
  // Built from numbers by our own code, and every word in it is escaped there.
  const svg = useMemo(
    () => dielineSvg(drawing, { hide: hidden }, only ?? undefined),
    [drawing, hidden, only],
  );
  if (!drawing.parts.length) return null;

  const tab = (id: string | null, label: string) => (
    <button
      key={id ?? 'all'}
      type="button"
      aria-pressed={only === id}
      onClick={() => setPart(id)}
      className={cn(
        'min-h-10 shrink-0 rounded-full border px-3 text-xs font-medium transition sm:min-h-8',
        only === id
          ? 'border-charcoal bg-charcoal text-on-charcoal'
          : 'border-border-strong bg-surface text-ink hover:bg-surface-muted',
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      <div role="group" aria-label="Pieces" className="flex gap-1.5 overflow-x-auto pb-1">
        {tab(null, `All ${drawing.parts.length === 1 ? 'on one sheet' : `${drawing.parts.length} pieces`}`)}
        {drawing.parts.length > 1 && drawing.parts.map((p) => tab(p.id, p.name))}
      </div>
      <div className="relative overflow-hidden rounded-xl border border-border bg-surface">
        <div className="max-h-[70vh] min-h-64 overflow-auto p-3 text-ink" data-testid="dieline-drawing">
          <div
            style={{ width: `${ZOOMS[zoom] * 100}%` }}
            className="[&_svg]:h-auto [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
        <div className="absolute end-3 top-3 flex gap-1 rounded-full border border-border bg-surface p-1">
          <Button variant="ghost" size="icon" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
            <Minus className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
            <Plus className="size-4" />
          </Button>
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="sr-only">Lines to show</legend>
        {lines.concat(hidden.filter((l) => !lines.includes(l))).map((l) => (
          <label key={l} className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-xs text-ink-muted" title={DIELINE_LAYERS[l].meaning}>
            <input
              type="checkbox"
              checked={!hidden.includes(l)}
              onChange={() => setHidden(hidden.includes(l) ? hidden.filter((x) => x !== l) : [...hidden, l])}
            />
            <svg width="22" height="4" aria-hidden>
              <line
                x1="0"
                x2="22"
                y1="2"
                y2="2"
                stroke={`rgb(${DIELINE_LAYERS[l].rgb.join(',')})`}
                strokeWidth="2"
                strokeDasharray={DIELINE_LAYERS[l].dash.join(' ') || undefined}
              />
            </svg>
            {DIELINE_LAYERS[l].label}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
