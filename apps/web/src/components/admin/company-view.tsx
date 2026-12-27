'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import {
  addCalendarDays,
  companySubscriptionSchema,
  countryName,
  formatDisplayDate,
  todayInDubai,
  type CompanyDetailDto,
  type CompanyEventDto,
  type OwnerInviteDto,
} from '@saas/shared';
import { useCompany, useCompanyChange } from '@/hooks/use-companies';
import { api } from '@/lib/api/endpoints';
import { formatDate, formatDateTime, formatMoney, formatRelative } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input, Select, Textarea } from '@/components/ui/field';
import { Alert, Badge, Card, CardBody, CardHeader, CardTitle, EmptyState, PageHeader, Skeleton } from '@/components/ui/primitives';
import { CompanyStatusBadge, planText } from './company-status';
import { OwnerInviteDialog, OwnerLinkDialog } from './owner-invite-dialog';

export function CompanyView({ id }: { id: string }) {
  const { data: company, isPending, isError, error } = useCompany(id);
  const [dialog, setDialog] = useState<'suspend' | 'reactivate' | 'billing' | 'invite' | null>(null);
  const [invite, setInvite] = useState<OwnerInviteDto | null>(null);
  const close = () => setDialog(null);

  if (isPending) return <Skeleton className="h-64" />;
  if (isError) {
    return (
      <EmptyState
        title="Couldn't load this company"
        description={error instanceof Error ? error.message : 'Please try again.'}
        action={<Back />}
      />
    );
  }

  const waiting = company.users.length === 0;
  return (
    <div className="space-y-6">
      <Back />
      <PageHeader
        title={company.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <CompanyStatusBadge company={company} />
            {company.country && countryName(company.country)} · Joined {formatDate(company.createdAt)}
          </span>
        }
        actions={
          <>
            {waiting && !company.suspendedAt && (
              <Button variant="outline" onClick={() => setDialog('invite')}>
                New owner invite
              </Button>
            )}
            {company.suspendedAt ? (
              <Button onClick={() => setDialog('reactivate')}>Reactivate</Button>
            ) : (
              <Button variant="outline" onClick={() => setDialog('suspend')}>
                Suspend
              </Button>
            )}
          </>
        }
      />

      {company.suspendedAt && (
        <Alert tone="warning">
          Suspended since {formatDateTime(company.suspendedAt)}. Nobody there can sign in. Their data is kept.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex items-center justify-between gap-3">
            <CardTitle>Plan</CardTitle>
            {!company.billingManagedByProvider && (
              <Button size="sm" variant="outline" onClick={() => setDialog('billing')}>
                Change
              </Button>
            )}
          </CardHeader>
          <CardBody className="space-y-2">
            <p className="text-lg font-semibold text-ink">{planText(company.billing)}</p>
            <p className="text-sm text-ink-muted">
              {company.billingManagedByProvider
                ? 'Paid through Stripe. Change it there.'
                : company.billing?.status === 'ACTIVE'
                  ? 'Stays on until you change it here.'
                  : company.billingEnforced
                    ? 'When a trial ends, the company can look but not change anything until it has a plan.'
                    : 'Billing is switched off on this server, so nothing happens when a trial ends.'}
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Use</CardTitle>
          </CardHeader>
          <CardBody>
            <dl className="grid grid-cols-3 gap-4 text-sm">
              <Fact label="Active users" value={String(company.activeUsers)} />
              <Fact label="Last sign-in" value={company.lastSignInAt ? formatRelative(company.lastSignInAt) : 'Never'} />
              <Fact label="AI this month" value={formatMoney(company.aiCostUsd, 'USD')} />
            </dl>
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>People</CardTitle>
        </CardHeader>
        {waiting ? (
          <CardBody className="text-sm text-ink-muted">
            {company.owner
              ? `${company.owner.name} (${company.owner.email}) has been invited and has not joined yet.`
              : 'Nobody has been invited.'}
          </CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {company.users.map((user) => (
              <li key={user.id} className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{user.name}</p>
                  <p className="break-all text-xs text-ink-subtle">{user.email}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-ink-muted">
                  {user.roles.join(', ')}
                  {!user.isActive && <Badge>Deactivated</Badge>}
                  <span className="text-xs">{user.lastSignInAt ? formatRelative(user.lastSignInAt) : 'Never signed in'}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Admin history</CardTitle>
        </CardHeader>
        {company.history.length === 0 ? (
          <CardBody className="text-sm text-ink-muted">No admin has changed anything here.</CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {company.history.map((event) => (
              <li key={event.id} className="px-6 py-3 text-sm">
                <p className="text-ink">{describeEvent(event, company)}</p>
                <p className="text-xs text-ink-subtle">
                  {event.actorName} · {formatDateTime(event.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {dialog === 'suspend' && <SuspendDialog company={company} onClose={close} />}
      {dialog === 'reactivate' && <ReactivateDialog company={company} onClose={close} />}
      {dialog === 'billing' && <PlanDialog company={company} onClose={close} />}
      {dialog === 'invite' && (
        <OwnerInviteDialog
          company={company}
          onClose={close}
          onInvited={(result) => {
            close();
            setInvite(result);
          }}
        />
      )}
      {invite && <OwnerLinkDialog invite={invite} onClose={() => setInvite(null)} />}
    </div>
  );
}

function Back() {
  return (
    <Link href="/admin/companies" className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink">
      <ArrowLeft className="size-4" aria-hidden /> Companies
    </Link>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-subtle">{label}</dt>
      <dd className="font-medium tabular-nums text-ink">{value}</dd>
    </div>
  );
}

function describeEvent({ action, details }: CompanyEventDto, company: CompanyDetailDto): string {
  const text = (key: string) => (typeof details?.[key] === 'string' ? details[key] : '');
  switch (action) {
    case 'platform.companies':
      return `Set up the company and invited ${text('email')}`;
    case 'platform.owner_invite':
      return `Made a new owner invite for ${text('email')}`;
    case 'platform.suspend':
      return `Suspended: ${text('reason')}`;
    case 'platform.reactivate':
      return 'Reactivated';
    case 'platform.subscription':
      return text('status') === 'TRIALING'
        ? `Set the free trial to end on ${formatDisplayDate(text('trialLastDay'))}`
        : `Put on ${company.plans.find((p) => p.code === text('planCode'))?.name ?? text('planCode')}`;
    default:
      return action;
  }
}

function SuspendDialog({ company, onClose }: { company: CompanyDetailDto; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const suspend = useCompanyChange(() => api.companies.suspend(company.id, { reason: reason.trim() }));
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Suspend ${company.name}?`}
      description="Everyone there is signed out, and their AI, chat and automations stop. Their data is kept, and links their customers already have still work."
      confirmLabel="Suspend company"
      tone="danger"
      onConfirm={async () => {
        if (!reason.trim()) throw new Error('Say why, so it is in the history.');
        await suspend.mutateAsync(undefined);
        toast.success(`${company.name} is suspended`);
      }}
    >
      <Textarea
        label="Reason"
        hint="Only platform admins see this."
        rows={2}
        maxLength={300}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </ConfirmDialog>
  );
}

function ReactivateDialog({ company, onClose }: { company: CompanyDetailDto; onClose: () => void }) {
  const reactivate = useCompanyChange(() => api.companies.reactivate(company.id));
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Reactivate ${company.name}?`}
      description="Its people can sign in again, and its AI, chat and automations start again."
      confirmLabel="Reactivate company"
      onConfirm={async () => {
        await reactivate.mutateAsync(undefined);
        toast.success(`${company.name} is active again`);
      }}
    />
  );
}

function PlanDialog({ company, onClose }: { company: CompanyDetailDto; onClose: () => void }) {
  const today = todayInDubai();
  const current = company.plans.find((p) => p.name === company.billing?.planName);
  const [choice, setChoice] = useState(company.billing?.status === 'ACTIVE' && current ? current.code : 'TRIALING');
  const [trialLastDay, setTrialLastDay] = useState(addCalendarDays(today, 14));
  const change = useCompanyChange(() =>
    api.companies.setSubscription(
      company.id,
      companySubscriptionSchema.parse(
        choice === 'TRIALING' ? { status: 'TRIALING', trialLastDay } : { status: 'ACTIVE', planCode: choice },
      ),
    ),
  );
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Plan for ${company.name}`}
      description="For companies that pay you directly. No card is charged."
      confirmLabel="Save plan"
      onConfirm={async () => {
        if (choice === 'TRIALING' && !(trialLastDay >= today)) throw new Error('Pick today or a later day.');
        await change.mutateAsync(undefined);
        toast.success('Plan saved');
      }}
    >
      <div className="space-y-4">
        <Select
          label="Plan"
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          options={[
            { value: 'TRIALING', label: 'Free trial' },
            ...company.plans.map((plan) => ({
              value: plan.code,
              label: `${plan.name} (${formatMoney(plan.pricePerSeat, plan.currency)} a user, each ${plan.interval === 'YEAR' ? 'year' : 'month'})`,
            })),
          ]}
          hint={choice === 'TRIALING' ? undefined : 'Stays on until you change it here.'}
        />
        {choice === 'TRIALING' && (
          <Input
            label="Last day of the trial"
            type="date"
            min={today}
            value={trialLastDay}
            onChange={(e) => setTrialLastDay(e.target.value)}
          />
        )}
      </div>
    </ConfirmDialog>
  );
}
