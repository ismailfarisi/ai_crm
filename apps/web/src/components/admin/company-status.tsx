import type { CompanySummaryDto } from '@saas/shared';
import { Badge } from '@/components/ui/primitives';
import { formatDate } from '@/lib/utils';

/** Whether the company can be used at all; its plan is said separately. */
export function CompanyStatusBadge({ company }: { company: CompanySummaryDto }) {
  if (company.suspendedAt) return <Badge tone="danger">Suspended</Badge>;
  if (company.owner && !company.owner.joined) return <Badge tone="warning">Waiting for owner</Badge>;
  return <Badge tone="success">Active</Badge>;
}

/** The day before `trialEndsAt`'s instant: a trial runs to the end of its last day. */
const lastDay = (iso: string) => formatDate(new Date(new Date(iso).getTime() - 1));

export function planText(billing: CompanySummaryDto['billing']): string {
  if (!billing) return 'No plan';
  switch (billing.status) {
    case 'TRIALING': {
      if (!billing.trialEndsAt) return 'Free trial';
      const ended = new Date(billing.trialEndsAt) <= new Date();
      return `${ended ? 'Trial ended' : 'Free trial to'} ${lastDay(billing.trialEndsAt)}`;
    }
    case 'ACTIVE':
      return billing.planName ?? 'Paid';
    case 'PAST_DUE':
      return `${billing.planName ?? 'Paid'}, payment failed`;
    case 'CANCELED':
      return 'Cancelled';
    case 'INCOMPLETE':
      return 'Awaiting payment';
  }
}
