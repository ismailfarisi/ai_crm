'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  CircleSlash,
  FilePlus2,
  PackageCheck,
  PhoneCall,
  Send,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react';
import { PERMISSIONS, canTransition, type PurchaseOrderStatus } from '@saas/shared';
import {
  usePurchaseOrder,
  usePurchaseOrderAction,
  usePurchaseOrderGuardrails,
} from '@/hooks/use-purchase-orders';
import { useSupplier } from '@/hooks/use-suppliers';
import { Can } from '@/components/auth/can';
import { JobLinkControl } from '@/components/orders/job-link-control';
import { useCan } from '@/lib/session-context';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, PageHeader } from '@/components/ui/primitives';
import { Textarea } from '@/components/ui/field';
import { StatusPill } from './purchase-orders-view';
import { ReceiveDialog } from '@/components/inventory/receive-dialog';
import { EnterBillDialog } from '@/components/payables/enter-bill-dialog';
import { AttachmentsPanel } from '@/components/platform/attachments-panel';
import { ActivityTimeline } from '@/components/platform/activity-timeline';

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);

export function PurchaseOrderDetail({ id }: { id: string }) {
  const { data: order, isPending, isError, error } = usePurchaseOrder(id);
  const canSetJob = useCan({ permission: PERMISSIONS.PURCHASE_ORDER_CREATE });
  const { data: violations = [] } = usePurchaseOrderGuardrails(id);
  const act = usePurchaseOrderAction();
  const [cancelling, setCancelling] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [billing, setBilling] = useState(false);
  const [sending, setSending] = useState(false);
  const [marking, setMarking] = useState(false);
  const [closingShort, setClosingShort] = useState(false);
  const [reason, setReason] = useState('');
  // Only needed to show who the email goes to, so only fetched once asked.
  const { data: supplier, isPending: supplierPending } = useSupplier(
    sending && order ? order.supplierId : null,
  );

  if (isPending) return <p className="text-ink-muted">Loading…</p>;
  if (isError || !order) {
    return (
      <EmptyState
        title="Couldn't load this order"
        description={error instanceof Error ? error.message : 'Please try again.'}
      />
    );
  }

  const status = order.status as PurchaseOrderStatus;
  const can = (to: PurchaseOrderStatus) => canTransition(status, to);
  const outstandingLines = (order.lines ?? [])
    .map((line) => ({ ...line, outstanding: Math.max(0, line.qtyOrdered - line.qtyReceived) }))
    .filter((line) => line.outstanding > 0);
  const noEmail = sending && supplier != null && !supplier.email;

  return (
    <>
      <PageHeader
        title={order.poNumber}
        description={`${order.supplierName} · ${money(order.totalAmount, order.currency)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={status} />

            {can('AWAITING_APPROVAL') && (
              <Can permission={PERMISSIONS.PURCHASE_ORDER_UPDATE}>
                <Button
                  loading={act.isPending}
                  onClick={() => act.mutate({ id, action: 'submit' })}
                >
                  Send for approval
                </Button>
              </Can>
            )}

            {status === 'AWAITING_APPROVAL' && (
              <>
                <Can permission={PERMISSIONS.PURCHASE_ORDER_APPROVE}>
                  <Button
                    loading={act.isPending}
                    onClick={() => act.mutate({ id, action: 'approve' })}
                  >
                    <ShieldCheck className="size-4" />
                    Approve
                  </Button>
                </Can>
                <Can permission={PERMISSIONS.PURCHASE_ORDER_UPDATE}>
                  <Button
                    variant="secondary"
                    loading={act.isPending}
                    onClick={() => act.mutate({ id, action: 'reopen' })}
                  >
                    <Undo2 className="size-4" />
                    Reopen
                  </Button>
                </Can>
              </>
            )}

            {can('SENT') && (
              <Can permission={PERMISSIONS.PURCHASE_ORDER_UPDATE}>
                <Button onClick={() => setSending(true)}>
                  <Send className="size-4" />
                  Email to supplier
                </Button>
                <Button
                  variant="secondary"
                  title="Ordered by phone, WhatsApp or in person: moves the order on without an email"
                  onClick={() => setMarking(true)}
                >
                  <PhoneCall className="size-4" />
                  Mark as ordered
                </Button>
              </Can>
            )}

            {/* The goods can turn up whether or not the order was emailed from here. */}
            {(status === 'APPROVED' || status === 'SENT' || status === 'PARTIALLY_RECEIVED') && (
              <Can permission={PERMISSIONS.GOODS_RECEIPT_CREATE}>
                <Button
                  variant={status === 'APPROVED' ? 'secondary' : 'primary'}
                  onClick={() => setReceiving(true)}
                >
                  <PackageCheck className="size-4" />
                  Book in delivery
                </Button>
              </Can>
            )}

            {(status === 'PARTIALLY_RECEIVED' || status === 'RECEIVED') && (
              <Can permission={PERMISSIONS.BILL_CREATE}>
                <Button variant="secondary" onClick={() => setBilling(true)}>
                  <FilePlus2 className="size-4" />
                  Enter bill
                </Button>
              </Can>
            )}

            {status === 'PARTIALLY_RECEIVED' && (
              <Can permission={PERMISSIONS.PURCHASE_ORDER_UPDATE}>
                <Button
                  variant="secondary"
                  title="The balance is not coming — close the order and release it from stock on order"
                  onClick={() => setClosingShort(true)}
                >
                  <CircleSlash className="size-4" />
                  Close short
                </Button>
              </Can>
            )}

            {can('CANCELLED') && (
              <Can permission={PERMISSIONS.PURCHASE_ORDER_DELETE}>
                <Button variant="secondary" onClick={() => setCancelling(true)}>
                  <X className="size-4" />
                  Cancel
                </Button>
              </Can>
            )}
          </div>
        }
      />

      {violations.length > 0 && (
        <div className="mb-6 rounded border border-warning/40 bg-warning-soft/40 p-4">
          <p className="mb-2 flex items-center gap-2 text-sm font-medium text-warning">
            <AlertTriangle className="size-4" />
            {violations.length === 1 ? 'One thing to check' : `${violations.length} things to check`}
          </p>
          <ul className="space-y-1 text-sm text-ink-muted">
            {violations.map((violation) => (
              <li key={`${violation.code}-${violation.lineId ?? 'order'}`}>
                {violation.message}
                {violation.overridable && (
                  <span className="text-ink-subtle">
                    {' '}
                    — needs an approver with a higher limit.
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <JobLinkControl
        kind="purchaseOrder"
        id={order.id}
        salesOrderId={order.salesOrderId}
        canEdit={canSetJob && order.status !== 'CANCELLED'}
      />

      <div className="overflow-x-auto rounded border border-line bg-surface">
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="border-b border-line bg-surface-sunk text-left">
              <th className="px-4 py-2 font-medium text-ink-muted">Description</th>
              <th className="px-4 py-2 text-right font-medium text-ink-muted">Qty</th>
              <th className="px-4 py-2 text-right font-medium text-ink-muted">Unit</th>
              <th className="px-4 py-2 text-right font-medium text-ink-muted">Total</th>
            </tr>
          </thead>
          <tbody>
            {(order.lines ?? []).map((line) => (
              <tr key={line.id} className="border-b border-line/50 last:border-0">
                <td className="px-4 py-2 text-ink">{line.description}</td>
                <td className="px-4 py-2 text-right tabular-nums text-ink-muted">
                  {line.qtyOrdered} {line.uom.toLowerCase()}
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-ink-muted">
                  {line.unitCost.toFixed(4)}
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-ink">
                  {money(line.lineTotal, order.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Can permission={PERMISSIONS.PURCHASE_ORDER_UPDATE}>
          {(allowed) => (
            <AttachmentsPanel ownerType="PURCHASE_ORDER" ownerId={order.id} canEdit={allowed} />
          )}
        </Can>
        <ActivityTimeline subjectType="PURCHASE_ORDER" subjectId={order.id} />
      </div>

      <ReceiveDialog open={receiving} order={order} onClose={() => setReceiving(false)} />
      <EnterBillDialog open={billing} order={order} onClose={() => setBilling(false)} />

      {/* It cannot be emailed from here afterwards, so it is not a one-click step. */}
      <ConfirmDialog
        open={marking}
        onClose={() => setMarking(false)}
        onConfirm={() => act.mutateAsync({ id, action: 'markOrdered' })}
        title={`Mark ${order.poNumber} as ordered?`}
        description="For an order placed by phone, WhatsApp or in person. Nobody is emailed, and it cannot be emailed from here afterwards."
        confirmLabel="Mark as ordered"
      />

      {noEmail ? (
        <Dialog
          open
          onClose={() => setSending(false)}
          size="sm"
          title={`${order.supplierName} has no email address`}
          description="Add one to the supplier to email the order from here. If you order another way, mark it as ordered instead."
          footer={
            <>
              <Button variant="outline" onClick={() => setSending(false)}>
                Close
              </Button>
              <Button
                loading={act.isPending}
                onClick={async () => {
                  await act.mutateAsync({ id, action: 'markOrdered' });
                  setSending(false);
                }}
              >
                Mark as ordered
              </Button>
            </>
          }
        >
          <p className="text-sm text-ink-muted">Nothing has been sent.</p>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={sending}
          onClose={() => setSending(false)}
          onConfirm={() => act.mutateAsync({ id, action: 'send' })}
          title={`Email ${order.poNumber} to ${order.supplierName}?`}
          description="The order goes as a PDF attachment, and it is marked sent."
          confirmLabel="Email order"
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-ink-muted">To</dt>
            <dd className="min-w-0 break-words text-ink">
              {supplier?.email
                ? supplier.contactName
                  ? `${supplier.contactName} <${supplier.email}>`
                  : supplier.email
                : supplierPending
                  ? 'Looking up their email address…'
                  : `The email address on ${order.supplierName}’s record`}
            </dd>
            <dt className="text-ink-muted">Order total</dt>
            <dd className="font-medium tabular-nums text-ink">
              {money(order.totalAmount, order.currency)}
            </dd>
          </dl>
        </ConfirmDialog>
      )}

      <ConfirmDialog
        open={closingShort}
        onClose={() => setClosingShort(false)}
        onConfirm={() => act.mutateAsync({ id, action: 'closeShort' })}
        title={`Close ${order.poNumber} short?`}
        description="The order is closed with these quantities still to come. They stop counting as stock on order, and nothing more can be booked in against it."
        confirmLabel="Close short"
      >
        {outstandingLines.length > 0 ? (
          <ul className="divide-y divide-border rounded-xl border border-border text-sm">
            {outstandingLines.map((line) => (
              <li key={line.id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                <span className="min-w-0 text-ink">{line.description}</span>
                <span className="shrink-0 tabular-nums text-ink-muted">
                  {line.outstanding} {line.uom.toLowerCase()} not received
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">Every line has been received in full.</p>
        )}
      </ConfirmDialog>

      <Dialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        size="sm"
        title={`Cancel ${order.poNumber}`}
        description="The supplier is not notified automatically — tell them separately if it was already sent."
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelling(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={act.isPending}
              onClick={async () => {
                await act.mutateAsync({ id, action: 'cancel', reason: reason || null });
                setCancelling(false);
                setReason('');
              }}
            >
              Cancel order
            </Button>
          </>
        }
      >
        <Textarea
          id="cancel-reason"
          label="Reason"
          placeholder="Supplier out of stock, ordered in error…"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Dialog>
    </>
  );
}
