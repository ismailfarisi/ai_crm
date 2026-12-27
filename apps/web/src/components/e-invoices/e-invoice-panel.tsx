'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Download, FileCode2 } from 'lucide-react';
import {
  CREDIT_REASON_CODES,
  CREDIT_REASON_LABELS,
  PERMISSIONS,
  type CreditReasonCode,
  type EInvoiceDocumentType,
  type EInvoiceProblem,
  type EInvoiceStatus,
} from '@saas/shared';
import { useEInvoiceAction, useEInvoiceState } from '@/hooks/use-e-invoices';
import { useCan } from '@/lib/session-context';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { Badge } from '@/components/ui/primitives';

export const E_INVOICE_STATUS: Record<EInvoiceStatus, { label: string; tone: 'neutral' | 'info' | 'success' | 'danger' }> = {
  READY: { label: 'Ready to send', tone: 'info' },
  SENT: { label: 'Sent to provider', tone: 'info' },
  ACCEPTED: { label: 'Accepted', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
};

const REASONS = CREDIT_REASON_CODES.map((value) => ({ value, label: CREDIT_REASON_LABELS[value] }));

/** What is missing, each group with the page that fixes it. */
export function EInvoiceProblems({ problems, customerId }: { problems: EInvoiceProblem[]; customerId?: string | null }) {
  const groups = [
    { where: 'COMPANY', links: [
      { href: '/settings/company', label: 'Company settings' },
      { href: '/settings/branches', label: 'Branches' },
      { href: '/finance/tax', label: 'E-invoicing settings' },
    ] },
    { where: 'CUSTOMER', links: customerId ? [{ href: `/customers/${customerId}`, label: 'Open the customer' }] : [] },
    { where: 'DOCUMENT', links: [] },
  ] as const;
  return (
    <div className="space-y-3 text-sm">
      {groups.map(({ where, links }) => {
        const mine = problems.filter((p) => p.where === where);
        if (!mine.length) return null;
        return (
          <div key={where}>
            <ul className="list-disc space-y-1 ps-5 text-ink">
              {mine.map((p) => (
                <li key={p.message}>{p.message}</li>
              ))}
            </ul>
            {links.length > 0 && (
              <p className="mt-1 flex flex-wrap gap-x-3 ps-5">
                {links.map((l) => (
                  <Link key={l.href} href={l.href} className="text-ink-muted underline underline-offset-2 hover:text-ink">
                    {l.label}
                  </Link>
                ))}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * One document's UAE e-invoice: what is missing, the file, and what the
 * provider said. Renders nothing for a business outside the UAE.
 */
export function EInvoicePanel({
  documentType,
  documentId,
  customerId,
}: {
  documentType: EInvoiceDocumentType;
  documentId: string;
  customerId?: string | null;
}) {
  const { data } = useEInvoiceState(documentType, documentId);
  const canManage = useCan({ permission: PERMISSIONS.INVOICE_MANAGE });
  const act = useEInvoiceAction();
  const [reason, setReason] = useState<CreditReasonCode | ''>('');
  const [reference, setReference] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [message, setMessage] = useState('');

  if (!data?.applies) return null;
  const { eInvoice, problems, warnings } = data;
  const status = eInvoice?.status;
  const isCredit = documentType === 'CREDIT_NOTE';
  const chosen = reason || eInvoice?.creditReason || '';
  const canPrepare = canManage && problems.length === 0 && (!status || status === 'READY' || status === 'REJECTED');

  const prepare = () =>
    act.mutate({ kind: 'prepare', documentType, documentId, creditReason: isCredit ? chosen || null : null });
  const mark = (next: EInvoiceStatus) =>
    eInvoice &&
    act.mutate(
      { kind: 'status', id: eInvoice.id, status: next, reference: reference || undefined, message: message || undefined },
      { onSuccess: () => { setRejecting(false); setMessage(''); setReference(''); } },
    );

  return (
    <section aria-label="E-invoice" className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">E-invoice</h2>
        {status ? (
          <Badge tone={E_INVOICE_STATUS[status].tone}>{E_INVOICE_STATUS[status].label}</Badge>
        ) : (
          <Badge tone="neutral">{problems.length ? 'Details missing' : 'Not made yet'}</Badge>
        )}
      </div>

      {eInvoice?.reference && <p className="text-sm text-ink-muted">Provider reference: {eInvoice.reference}</p>}
      {eInvoice?.message && <p className="whitespace-pre-line text-sm text-ink-muted">{eInvoice.message}</p>}

      {problems.length > 0 && (
        <>
          <p className="text-sm text-ink-muted">Before the e-invoice can be made:</p>
          <EInvoiceProblems problems={problems} customerId={customerId} />
        </>
      )}
      {warnings.map((w) => (
        <p key={w} className="text-sm text-amber-700 dark:text-amber-400">
          {w}
        </p>
      ))}

      {isCredit && canPrepare && (
        <Select
          label="Reason for the credit note"
          placeholder="Choose a reason"
          options={REASONS}
          value={chosen}
          onChange={(e) => setReason(e.target.value as CreditReasonCode)}
        />
      )}

      {canManage && status === 'SENT' && !rejecting && (
        <Input label="Provider reference (optional)" value={reference} onChange={(e) => setReference(e.target.value)} />
      )}
      {rejecting && (
        <Input label="Why was it rejected?" required value={message} onChange={(e) => setMessage(e.target.value)} />
      )}

      <div className="flex flex-wrap gap-2">
        {canPrepare && (
          <Button size="sm" variant={status === 'READY' ? 'outline' : undefined} onClick={prepare} loading={act.isPending} disabled={isCredit && !chosen}>
            <FileCode2 className="size-3.5" aria-hidden />
            {status ? 'Make it again' : 'Make e-invoice'}
          </Button>
        )}
        {eInvoice && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => act.mutate({ kind: 'download', id: eInvoice.id, number: eInvoice.documentNumber })}
          >
            <Download className="size-3.5" aria-hidden />
            Download XML
          </Button>
        )}
        {canManage && status === 'READY' && (
          <Button size="sm" onClick={() => mark('SENT')} loading={act.isPending}>
            I have sent it
          </Button>
        )}
        {canManage && status === 'SENT' && !rejecting && (
          <>
            <Button size="sm" onClick={() => mark('ACCEPTED')} loading={act.isPending}>
              Accepted
            </Button>
            <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>
              Rejected
            </Button>
            <Button size="sm" variant="ghost" onClick={() => mark('READY')}>
              Not sent after all
            </Button>
          </>
        )}
        {rejecting && (
          <>
            <Button size="sm" onClick={() => mark('REJECTED')} disabled={!message.trim()} loading={act.isPending}>
              Save rejection
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
          </>
        )}
      </div>
      {status === 'READY' && (
        <p className="text-xs text-ink-subtle">
          Upload the file to your accredited service provider, then record it here. Kerf does not send it for you yet.
        </p>
      )}
    </section>
  );
}
