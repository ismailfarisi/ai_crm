'use client';

import { ClipboardCheck } from 'lucide-react';

/**
 * What the AI wants checked on a quote it drafted: house rules, prices below
 * past quotes, bought-in parts not in the line price, cheaper builds to offer.
 * Only for people who can see costs, and never printed on the quote.
 */
export function QuoteReviewNotes({ notes }: { notes: string }) {
  return (
    <section
      aria-label="Before you send"
      className="rounded-2xl border border-warning/30 bg-warning-soft/60 p-4 shadow-2xs"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <ClipboardCheck className="size-4 text-warning" aria-hidden />
        Before you send
      </h2>
      <p className="mt-0.5 text-xs text-ink-muted">
        Left by the AI when it drafted this quote. Only people who can see costs see this, and it is not
        printed.
      </p>
      <div className="mt-3 whitespace-pre-line text-sm text-ink">{notes}</div>
    </section>
  );
}
