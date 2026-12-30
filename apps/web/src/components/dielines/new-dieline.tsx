'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { buildDieline, DIELINE_EXAMPLES, DIELINE_REQUEST_MAX, dielineSvg, type DielineListItemDto } from '@saas/shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/field';
import { Card, CardBody, CardHeader, CardTitle, PageHeader } from '@/components/ui/primitives';
import { useMakeDielines } from '@/hooks/use-dielines';
import { DielineStatusBadge } from './dieline-status';

const FILE_TYPES = 'application/pdf,image/png,image/jpeg,image/webp';
const FILE_MAX = 10 * 1024 * 1024;

/** Examples with no picture in public/dielines yet. They show their die line instead. */
export const DRAWN_EXAMPLES: ReadonlyMap<string, string> = new Map(
  DIELINE_EXAMPLES.filter((e) => ['fold-flat', 'hinged'].includes(e.key)).map((e) => [
    e.key,
    dielineSvg(buildDieline(e.spec), { labels: false, dimensions: false }),
  ]),
);

export function NewDieline({ quoteId }: { quoteId?: string }) {
  const router = useRouter();
  const make = useMakeDielines();
  const [request, setRequest] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [made, setMade] = useState<DielineListItemDto[]>([]);

  const open = (rows: DielineListItemDto[]) => {
    if (rows.length === 1) router.push(`/dielines/${rows[0].id}`);
    else setMade(rows);
  };

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={quoteId ? `/quotes/${quoteId}` : '/dielines'}
          className="mb-2 inline-flex min-h-8 items-center gap-1 text-sm text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {quoteId ? 'Back to the quote' : 'Die lines'}
        </Link>
        <PageHeader title="New die line" description="It is a draft until somebody approves it for cutting." />
      </div>

      {made.length > 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>{made.length} boxes in that request</CardTitle>
          </CardHeader>
          <CardBody>
            <ul className="divide-y divide-border">
              {made.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <Link href={`/dielines/${d.id}`} className="font-medium text-ink underline underline-offset-2">
                    {d.title}
                  </Link>
                  <span className="flex items-center gap-3 text-sm text-ink-muted">
                    {d.sizeLabel || 'Size missing'}
                    <DielineStatusBadge dieline={d} />
                  </span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Read a request</CardTitle>
            </CardHeader>
            <CardBody>
              <form
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  make.mutate({ kind: 'request', request: request.trim(), file, quoteId }, { onSuccess: open });
                }}
              >
                <Textarea
                  label="What the customer asked for"
                  hint="Paste the message as it came. Sizes that are missing are asked for, not guessed."
                  rows={6}
                  maxLength={DIELINE_REQUEST_MAX}
                  value={request}
                  onChange={(event) => setRequest(event.target.value)}
                  placeholder="Fort-shaped box 26 x 16 x 7 cm with a tower on each corner and room for 8 sweets, in PU leather…"
                />
                <label className="block text-sm font-medium text-ink">
                  Drawing or photo, if there is one
                  <input
                    type="file"
                    accept={FILE_TYPES}
                    className="mt-1.5 block w-full text-xs font-normal text-ink-muted"
                    onChange={(event) => {
                      const next = event.target.files?.[0] ?? null;
                      const ok = !next || (FILE_TYPES.split(',').includes(next.type) && next.size > 0 && next.size <= FILE_MAX);
                      setFile(ok ? next : null);
                      setFileError(ok ? '' : 'Choose a PDF, PNG, JPEG or WebP up to 10 MB.');
                    }}
                  />
                </label>
                {fileError && (
                  <p role="alert" className="text-xs text-danger">
                    {fileError}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="submit" loading={make.isPending} disabled={!request.trim() && !file}>
                    <Sparkles className="size-4" aria-hidden />
                    Read and draw
                  </Button>
                  <p className="text-xs text-ink-muted">This sends the request to your AI provider.</p>
                </div>
              </form>
            </CardBody>
          </Card>

          <section aria-labelledby="start-from">
            <h2 id="start-from" className="mb-3 text-sm font-semibold text-ink">
              Or start from a box and change it
            </h2>
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              {DIELINE_EXAMPLES.map((e) => (
                <li key={e.key}>
                  <button
                    type="button"
                    disabled={make.isPending}
                    onClick={() => make.mutate({ kind: 'spec', spec: e.spec, quoteId }, { onSuccess: open })}
                    className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-border/60 bg-surface text-start transition hover:border-border-strong focus-visible:outline-2 focus-visible:outline-brand-ring disabled:opacity-60"
                  >
                    {/* The finished box, one picture per example key. The label below names it. */}
                    {DRAWN_EXAMPLES.has(e.key) ? (
                      <span
                        aria-hidden
                        className="flex aspect-[3/2] w-full items-center justify-center overflow-hidden p-3 [&_svg]:h-full [&_svg]:w-full"
                        dangerouslySetInnerHTML={{ __html: DRAWN_EXAMPLES.get(e.key)! }}
                      />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={`/dielines/${e.key}.webp`}
                        alt=""
                        width={640}
                        height={427}
                        loading="lazy"
                        className="aspect-[3/2] w-full object-cover"
                      />
                    )}
                    <span className="p-3 text-sm font-medium text-ink">{e.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
