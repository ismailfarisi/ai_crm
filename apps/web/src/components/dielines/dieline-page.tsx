'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, Sparkles, Trash2, XCircle } from 'lucide-react';
import {
  buildDieline,
  dielineBlanks,
  dielineProblems,
  dieMakerChecklist,
  dielineSpecSchema,
  PERMISSIONS,
  type DielineDrawing,
  type DielineDto,
  type DielineSpec,
} from '@saas/shared';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Textarea } from '@/components/ui/field';
import { Alert, Card, CardBody, CardHeader, CardTitle, EmptyState, PageHeader, Skeleton } from '@/components/ui/primitives';
import { ActivityTimeline } from '@/components/platform/activity-timeline';
import { useDieline, useDielineActions, useDownloadDieline } from '@/hooks/use-dielines';
import { useCan } from '@/lib/session-context';
import { formatDate } from '@/lib/utils';
import { DielineSheet } from './dieline-sheet';
import { MaterialCostCard } from './material-cost-card';
import { DielineStatusBadge } from './dieline-status';
import { SpecForm } from './spec-form';

export function DielinePage({ id }: { id: string }) {
  const { data, isPending, isError, error } = useDieline(id);
  if (isPending) return <Skeleton className="h-96 w-full" />;
  if (isError || !data) {
    return <EmptyState title="Couldn't open this die line" description={error instanceof Error ? error.message : 'Please try again.'} />;
  }
  // A new revision starts the form again from what was saved.
  return <Workbench key={`${data.id}-${data.revision}-${data.status}`} dieline={data} />;
}

function Workbench({ dieline }: { dieline: DielineDto }) {
  const router = useRouter();
  const canManage = useCan({ permission: PERMISSIONS.DIELINE_MANAGE });
  const canSeeCost = useCan({ permission: PERMISSIONS.QUOTE_VIEW_COST });
  const canApprove = useCan({ permission: PERMISSIONS.DIELINE_APPROVE });
  const { save, propose, approve, remove } = useDielineActions(dieline.id);
  const download = useDownloadDieline();
  const [spec, setSpec] = useState<DielineSpec>(dieline.spec);
  const [change, setChange] = useState('');
  const [changeNotes, setChangeNotes] = useState<string[]>([]);
  const [asking, setAsking] = useState<'approve' | 'delete' | null>(null);
  const [sizesChecked, setSizesChecked] = useState(false);

  const dirty = useMemo(() => JSON.stringify(spec) !== JSON.stringify(dieline.spec), [spec, dieline.spec]);
  const valid = useMemo(() => dielineSpecSchema.safeParse(spec), [spec]);
  const drawing: DielineDrawing = useMemo(
    () => (dirty && valid.success ? buildDieline(valid.data) : dieline.drawing),
    [dirty, valid, dieline.drawing],
  );
  const approved = dieline.status === 'APPROVED' && !dirty;
  const problems = dielineProblems(drawing.checks);
  const passed = drawing.checks.filter((c) => c.status === 'pass');
  const notCovered = [...new Set([...dieline.notCovered, ...changeNotes])];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dielines" className="mb-2 inline-flex min-h-8 items-center gap-1 text-sm text-ink-muted hover:text-ink">
          <ArrowLeft className="size-4" aria-hidden />
          Die lines
        </Link>
        <PageHeader
          title={spec.title || dieline.title}
          description={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                {dieline.number}, revision {dieline.revision}
              </span>
              <DielineStatusBadge dieline={dirty ? { status: 'DRAFT', ready: drawing.ok } : dieline} />
              {drawing.sizeLabel && <span className="tabular-nums">{drawing.sizeLabel}</span>}
              {dieline.quoteId && (
                <Link href={`/quotes/${dieline.quoteId}`} className="underline underline-offset-2">
                  {dieline.quoteNumber ?? 'Quote'}
                </Link>
              )}
            </span>
          }
          actions={
            <>
              {(['dxf', 'pdf', 'svg'] as const).map((format) => (
                <Button
                  key={format}
                  variant="outline"
                  size="sm"
                  disabled={dirty || !drawing.parts.length}
                  title={dirty ? 'Save first: files are made from what is saved' : undefined}
                  loading={download.isPending && download.variables?.format === format}
                  onClick={() => download.mutate({ dieline, format })}
                >
                  <Download className="size-4" aria-hidden />
                  {format.toUpperCase()}
                </Button>
              ))}
              {canApprove && dieline.status === 'DRAFT' && (
                <Button size="sm" disabled={dirty || !drawing.ok} onClick={() => setAsking('approve')}>
                  Approve for cutting
                </Button>
              )}
            </>
          }
        />
      </div>

      {approved ? (
        <Alert tone="success">
          Approved by {dieline.approvedBy} on {formatDate(dieline.approvedAt)}. Changing anything makes it a draft again.
        </Alert>
      ) : (
        dieline.unconfirmedSizes.length > 0 && (
          <Alert tone="warning">
            Check with the customer: {dieline.unconfirmedSizes.join(', ')}. The request does not give{' '}
            {dieline.unconfirmedSizes.length === 1 ? 'it' : 'them'} in so many words.
          </Alert>
        )
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardBody>
              {drawing.parts.length ? (
                <DielineSheet drawing={drawing} />
              ) : (
                <EmptyState title="Nothing to draw yet" description={problems[0]?.message} />
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Checks</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              {problems.length > 0 && (
                <ul className="space-y-2">
                  {problems.map((c) => (
                    <li key={c.id} className="flex items-start gap-2 text-sm text-ink">
                      {c.status === 'fail' ? (
                        <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Has to be fixed" />
                      ) : (
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Look at this" />
                      )}
                      {c.message}
                    </li>
                  ))}
                </ul>
              )}
              {passed.length > 0 && (
                <details className="text-sm text-ink-muted" open={!problems.length && passed.length <= 6}>
                  <summary className="flex min-h-8 cursor-pointer items-center gap-2">
                    <CheckCircle2 className="size-4 text-success" aria-hidden />
                    {passed.length} {passed.length === 1 ? 'check' : 'checks'} passed
                  </summary>
                  <ul className="mt-1 space-y-1 ps-6">
                    {passed.map((c) => (
                      <li key={c.id}>{c.message}</li>
                    ))}
                  </ul>
                </details>
              )}
            </CardBody>
          </Card>

          {drawing.parts.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Pieces for one box</CardTitle>
              </CardHeader>
              <CardBody className="overflow-x-auto">
                <table className="w-full min-w-[34rem] text-left text-sm">
                  <thead className="text-xs text-ink-muted">
                    <tr>
                      <th className="py-1 pe-3 font-medium">Piece</th>
                      <th className="py-1 pe-3 font-medium">Material</th>
                      <th className="py-1 pe-3 text-right font-medium">Each box</th>
                      <th className="py-1 pe-3 text-right font-medium">Flat size (mm)</th>
                      <th className="py-1 text-right font-medium">On 1000 x 700</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {dielineBlanks(drawing).map((b) => (
                      <tr key={b.partId}>
                        <td className="py-2 pe-3 text-ink">{b.name}</td>
                        <td className="py-2 pe-3 text-ink-muted">{b.material}</td>
                        <td className="py-2 pe-3 text-right tabular-nums">{b.perBox}</td>
                        <td className="py-2 pe-3 text-right tabular-nums whitespace-nowrap">
                          {b.widthMm} x {b.heightMm}
                        </td>
                        <td className="py-2 text-right tabular-nums">{b.perSheet || 'Too big'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardBody>
            </Card>
          )}

          {canSeeCost && drawing.parts.length > 0 && (
            <MaterialCostCard
              dielineId={dieline.id}
              revision={dieline.revision}
              spec={dirty && valid.success ? valid.data : dieline.spec}
              drawing={drawing}
              canManage={canManage}
              unsavedBox={dirty}
            />
          )}

          <Card>
            <CardHeader>
              <CardTitle>What a person still has to check</CardTitle>
            </CardHeader>
            <CardBody className="space-y-4 text-sm text-ink">
              {notCovered.length > 0 && <Notes title="Asked for, but not on this drawing" items={notCovered} />}
              {drawing.assumptions.length > 0 && <Notes title="Assumed" items={drawing.assumptions} />}
              <Notes title="Before cutting" items={dieMakerChecklist(drawing)} />
              {dieline.request && (
                <details>
                  <summary className="min-h-8 cursor-pointer font-medium">The request it was read from</summary>
                  <p className="mt-1 whitespace-pre-wrap text-ink-muted">{dieline.request}</p>
                </details>
              )}
            </CardBody>
          </Card>
          <ActivityTimeline subjectType="DIELINE" subjectId={dieline.id} />
        </div>

        {canManage && (
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Change it in words</CardTitle>
              </CardHeader>
              <CardBody>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    propose.mutate(change.trim(), {
                      onSuccess: (next) => {
                        setSpec(next.spec);
                        setChangeNotes(next.notCovered);
                        setChange('');
                      },
                    });
                  }}
                >
                  <Textarea
                    aria-label="The change to make"
                    rows={3}
                    maxLength={2000}
                    value={change}
                    onChange={(event) => setChange(event.target.value)}
                    placeholder="Make the lid 5 mm deeper and add a round window on it"
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    loading={propose.isPending}
                    disabled={change.trim().length < 3 || dirty}
                    title={dirty ? 'Save or undo the change you have first' : undefined}
                  >
                    <Sparkles className="size-4" aria-hidden />
                    Show me the change
                  </Button>
                </form>
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Sizes and build</CardTitle>
              </CardHeader>
              <CardBody className="space-y-5">
                <SpecForm spec={spec} onChange={setSpec} />
                {!valid.success && (
                  <Alert tone="warning">Something here is out of range, so the drawing has not changed yet.</Alert>
                )}
                <div className="sticky bottom-0 -mx-6 -mb-5 flex flex-wrap items-center gap-2 rounded-b-2xl border-t border-border bg-surface px-6 py-3">
                  <Button size="sm" loading={save.isPending} disabled={!dirty || !valid.success} onClick={() => valid.success && save.mutate(valid.data)}>
                    Save as revision {dieline.revision + 1}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!dirty}
                    onClick={() => {
                      setSpec(dieline.spec);
                      setChangeNotes([]);
                    }}
                  >
                    Undo changes
                  </Button>
                  {dieline.status === 'DRAFT' && (
                    <Button variant="ghost" size="sm" className="ms-auto" onClick={() => setAsking('delete')}>
                      <Trash2 className="size-4" aria-hidden />
                      Delete
                    </Button>
                  )}
                </div>
              </CardBody>
            </Card>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={asking === 'approve'}
        onClose={() => {
          setAsking(null);
          setSizesChecked(false);
        }}
        onConfirm={() => approve.mutateAsync({ revision: dieline.revision, sizesConfirmed: sizesChecked })}
        title={`Approve ${dieline.number} revision ${dieline.revision} for cutting?`}
        description="Its files stop saying DRAFT and carry your name in the history. The die maker still sets knives, creases and nicks, and a white sample still comes first."
        confirmLabel="Approve for cutting"
      >
        <p className="text-sm text-ink">{drawing.sizeLabel}</p>
        {dieline.unconfirmedSizes.length > 0 && (
          <label className="mt-3 flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" className="mt-1" checked={sizesChecked} onChange={(e) => setSizesChecked(e.target.checked)} />
            These sizes are right: {dieline.unconfirmedSizes.join(', ')}.
          </label>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          await remove.mutateAsync();
          router.push('/dielines');
        }}
        title={`Delete ${dieline.number}?`}
        description="The drawing and the request it came from are removed for good."
        confirmLabel="Delete draft"
        tone="danger"
      />
    </div>
  );
}

function Notes({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="font-medium">{title}</h3>
      <ul className="mt-1 list-disc space-y-1 ps-5 text-ink-muted">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
