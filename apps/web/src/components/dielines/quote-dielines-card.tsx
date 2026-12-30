'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Scissors } from 'lucide-react';
import { PERMISSIONS, type DielineListItemDto, type QuoteLineItem } from '@saas/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select } from '@/components/ui/field';
import { Badge, Card, CardBody, CardHeader, CardTitle } from '@/components/ui/primitives';
import { useMakeDielines, useQuoteDielines, useRedrawDieline } from '@/hooks/use-dielines';
import { useCan } from '@/lib/session-context';
import { formatMoney } from '@/lib/utils';
import { DielineStatusBadge } from './dieline-status';

/** What the quote editor lets the card do to a line's cost. Absent when it is read only or cost is hidden. */
export interface DielineCosting {
  link: (lineId: string, dielineId: string | null) => void;
  usePrice: (lineId: string, unitPrice: number) => void;
  recosting: ReadonlySet<string>;
  /** The price each template gives at its line's latest cost. */
  templatePrices: Readonly<Record<string, number>>;
}

interface QuoteDielinesCardProps {
  quoteId: string;
  lines: QuoteLineItem[];
  unsaved?: boolean;
  currency?: string;
  costing?: DielineCosting;
}

/**
 * The die lines of a quote, one press to draw the box a costed line is for,
 * and the choice to take that line's material cost from the drawing.
 */
export function QuoteDielinesCard({ quoteId, lines, unsaved = false, currency, costing }: QuoteDielinesCardProps) {
  const router = useRouter();
  const canRead = useCan({ permission: PERMISSIONS.DIELINE_READ });
  const canManage = useCan({ permission: PERMISSIONS.DIELINE_MANAGE });
  const { data = [] } = useQuoteDielines(quoteId, canRead);
  const make = useMakeDielines();
  const costed = lines.filter((line) => line.templateId && line.parameters && !line.toolingForLineId);
  const linkable = costing && (data.length > 0 || costed.some((line) => line.dielineId)) ? costed : [];
  if (!canRead || (!data.length && !linkable.length && !(canManage && costed.length))) return null;

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <Scissors className="h-4 w-4" aria-hidden /> Die lines
        </CardTitle>
        {canManage && (
          <Button variant="outline" size="sm" onClick={() => router.push(`/dielines/new?quote=${quoteId}`)}>
            Read from a request
          </Button>
        )}
      </CardHeader>
      <CardBody className="space-y-4">
        {data.length > 0 && (
          <ul className="space-y-2">
            {data.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <Link href={`/dielines/${d.id}`} className="text-ink underline underline-offset-2">
                  {d.number} {d.title}
                </Link>
                <span className="flex items-center gap-2 text-ink-muted">
                  {d.sizeLabel}
                  <DielineStatusBadge dieline={d} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {costing && linkable.length > 0 && (
          <div>
            <h3 className="text-sm font-medium text-ink">Material cost from a die line</h3>
            <p className="text-xs text-ink-muted">
              The material is measured from the drawing at the line&apos;s own size and quantity. Labour, printing, overhead and margin stay as the template has them.
            </p>
            <ul className="mt-2 divide-y divide-border/60">
              {linkable.map((line) => (
                <CostedLine key={line.id} quoteId={quoteId} line={line} dielines={data} unsaved={unsaved} canManage={canManage} currency={currency} costing={costing} />
              ))}
            </ul>
          </div>
        )}
        {canManage && costed.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-ink-muted">
              {unsaved ? 'Save the quote first: a drawing is made from the saved line.' : 'Draw a costed line, with the sizes it was priced with:'}
            </p>
            <div className="flex flex-wrap gap-2">
              {costed.map((line) => (
                <Button
                  key={line.id}
                  variant="outline"
                  size="sm"
                  className="max-w-full"
                  disabled={unsaved}
                  loading={make.isPending && make.variables?.kind === 'line' && make.variables.lineId === line.id}
                  onClick={() =>
                    make.mutate({ kind: 'line', quoteId, lineId: line.id }, { onSuccess: ([made]) => router.push(`/dielines/${made.id}`) })
                  }
                >
                  <span className="truncate">{line.description || 'Costed line'}</span>
                </Button>
              ))}
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function CostedLine({
  quoteId,
  line,
  dielines,
  unsaved,
  canManage,
  currency,
  costing,
}: {
  quoteId: string;
  line: QuoteLineItem;
  dielines: DielineListItemDto[];
  unsaved: boolean;
  canManage: boolean;
  currency?: string;
  costing: DielineCosting;
}) {
  const redraw = useRedrawDieline();
  const [confirming, setConfirming] = useState(false);
  const note = line.dielineId ? line.cost?.dieline : undefined;
  const linked = dielines.find((d) => d.id === line.dielineId);
  const busy = costing.recosting.has(line.id);
  const price = costing.templatePrices[line.id];
  const money = (n: number) => formatMoney(n, currency);
  const name = line.description || 'Costed line';

  const redrawNow = async () => {
    await redraw.mutateAsync({ id: line.dielineId as string, quoteId, lineId: line.id });
    costing.link(line.id, line.dielineId as string);
  };

  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_16rem]">
        <span className="min-w-0 text-ink">{name}</span>
        <Select
          aria-label={`Material cost of ${name}`}
          options={[
            { value: '', label: 'The template’s estimate' },
            ...dielines.map((d) => ({ value: d.id, label: `${d.number} ${d.title}` })),
            // A deleted die line, or one kept on another quote.
            ...(line.dielineId && !linked ? [{ value: line.dielineId, label: note?.number || 'A die line not on this quote' }] : []),
          ]}
          value={line.dielineId ?? ''}
          onChange={(e) => costing.link(line.id, e.target.value || null)}
        />
      </div>
      <div aria-live="polite" className="space-y-1 text-ink-muted">
        {busy ? (
          <p>Working out the cost…</p>
        ) : (
          note && (
            <>
              {note.used ? (
                <p className="flex flex-wrap items-center gap-2 tabular-nums">
                  Material {money(line.cost?.materialCost ?? 0)} for {Number(line.quantity ?? 1).toLocaleString('en-GB')}, measured from {note.number}.
                  {note.estimates.length > 0 && <Badge tone="warning">Estimate</Badge>}
                </p>
              ) : (
                <p className="text-warning">
                  Still the template&apos;s estimate. {note.problem}{' '}
                  {linked && (
                    <Link href={`/dielines/${linked.id}`} className="underline underline-offset-2">
                      Open {linked.number}
                    </Link>
                  )}
                </p>
              )}
              {note.estimates.length > 0 && <p>Prices no supplier has confirmed: {note.estimates.join(', ')}.</p>}
              {note.used && note.redrawnAt && (
                <p>
                  Costed at this line&apos;s size, {note.redrawnAt}. The saved drawing is another size.{' '}
                  {canManage && linked && (
                    <button
                      type="button"
                      disabled={unsaved || redraw.isPending}
                      title={unsaved ? 'Save the quote first' : undefined}
                      onClick={() => (linked.status === 'APPROVED' ? setConfirming(true) : void redrawNow().catch(() => undefined))}
                      className="min-h-8 text-ink underline underline-offset-2 disabled:no-underline disabled:opacity-60"
                    >
                      Redraw it at this size
                    </button>
                  )}
                </p>
              )}
            </>
          )
        )}
        {!busy && price !== undefined && Math.abs(price - Number(line.unitPrice ?? 0)) >= 0.005 && (
          <p className="flex flex-wrap items-center gap-2 tabular-nums">
            The template&apos;s own price at this cost is {money(price)} each. The line says {money(Number(line.unitPrice ?? 0))}.
            <Button variant="outline" size="sm" onClick={() => costing.usePrice(line.id, price)}>
              Use {money(price)}
            </Button>
          </p>
        )}
      </div>
      {linked && (
        <ConfirmDialog
          open={confirming}
          onClose={() => setConfirming(false)}
          onConfirm={redrawNow}
          title={`Redraw ${linked.number} at this size?`}
          description="It is approved for cutting. A new size makes it a draft again, so it has to be approved again before it is cut."
          confirmLabel="Redraw it"
        />
      )}
    </li>
  );
}
