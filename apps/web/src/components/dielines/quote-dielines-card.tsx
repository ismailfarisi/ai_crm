'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Scissors } from 'lucide-react';
import { PERMISSIONS, type QuoteLineItem } from '@saas/shared';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/primitives';
import { useMakeDielines, useQuoteDielines } from '@/hooks/use-dielines';
import { useCan } from '@/lib/session-context';
import { DielineStatusBadge } from './dieline-status';

/**
 * The die lines of a quote, and one press to draw the box a costed line is
 * for. The drawing uses the sizes the line was priced with.
 */
export function QuoteDielinesCard({ quoteId, lines, unsaved = false }: { quoteId: string; lines: QuoteLineItem[]; unsaved?: boolean }) {
  const router = useRouter();
  const canRead = useCan({ permission: PERMISSIONS.DIELINE_READ });
  const canManage = useCan({ permission: PERMISSIONS.DIELINE_MANAGE });
  const { data = [] } = useQuoteDielines(quoteId, canRead);
  const make = useMakeDielines();
  const costed = lines.filter((line) => line.templateId && line.parameters && !line.toolingForLineId);
  if (!canRead || (!data.length && !(canManage && costed.length))) return null;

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
