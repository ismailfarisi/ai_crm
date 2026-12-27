'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  createCompanySchema,
  CURRENCY_OPTIONS,
  currencyLongLabel,
  type CompanySummaryDto,
  type CreateCompanyPayload,
  type OwnerInviteDto,
} from '@saas/shared';
import { useCompanyChange } from '@/hooks/use-companies';
import { ApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import { formatDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { Dialog } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/field';
import { Alert } from '@/components/ui/primitives';

const CURRENCIES = CURRENCY_OPTIONS.map(({ code }) => ({ value: code, label: currencyLongLabel(code) }));

type FormInput = z.input<typeof createCompanySchema>;

/** Sets up a new company, or, given one nobody has joined, invites its owner again. */
export function OwnerInviteDialog({
  company,
  onClose,
  onInvited,
}: {
  company?: CompanySummaryDto;
  onClose: () => void;
  onInvited: (invite: OwnerInviteDto) => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const save = useCompanyChange((values: CreateCompanyPayload) =>
    company
      ? api.companies.inviteOwner(company.id, {
          firstName: values.firstName,
          lastName: values.lastName,
          email: values.email,
        })
      : api.companies.create(values),
  );
  const [firstName = '', ...rest] = (company?.owner?.name ?? '').split(' ');
  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors },
  } = useForm<FormInput, unknown, CreateCompanyPayload>({
    resolver: zodResolver(createCompanySchema),
    defaultValues: {
      organizationName: company?.name ?? '',
      firstName,
      lastName: rest.join(' '),
      email: company?.owner?.email ?? '',
      baseCurrency: 'AED',
      country: company ? (company.country ?? '') : 'AE',
    },
  });

  const submit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      onInvited(await save.mutateAsync(values));
    } catch (error) {
      if (error instanceof ApiError) {
        for (const [field, message] of Object.entries(error.fieldErrors)) {
          setError(field as keyof FormInput, { message });
        }
      }
      setFormError(error instanceof Error ? error.message : 'That did not go through. Try again.');
    }
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={company ? `Invite the owner of ${company.name}` : 'New company'}
      description={
        company
          ? 'The earlier link stops working.'
          : 'It starts on a free trial. The owner sets their own password and invites the rest of their team.'
      }
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="owner-invite" loading={save.isPending}>
            {company ? 'Make a new invite' : 'Create company'}
          </Button>
        </>
      }
    >
      <form id="owner-invite" onSubmit={submit} className="space-y-4" noValidate>
        {formError && <Alert>{formError}</Alert>}
        {!company && (
          <>
            <Input label="Company name" error={errors.organizationName?.message} {...register('organizationName')} />
            <div className="grid gap-3 sm:grid-cols-2">
              <CountrySelect
                label="Country"
                value={watch('country') ?? ''}
                error={errors.country?.message}
                {...register('country')}
              />
              <Select
                label="Base currency"
                hint="Cannot be changed once their books have entries."
                options={CURRENCIES}
                error={errors.baseCurrency?.message}
                {...register('baseCurrency')}
              />
            </div>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Owner’s first name" error={errors.firstName?.message} {...register('firstName')} />
          <Input label="Owner’s last name" error={errors.lastName?.message} {...register('lastName')} />
        </div>
        <Input label="Owner’s email" type="email" error={errors.email?.message} {...register('email')} />
      </form>
    </Dialog>
  );
}

/** The link is only ever shown here: the server keeps a hash of it. */
export function OwnerLinkDialog({ invite, onClose }: { invite: OwnerInviteDto; onClose: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite.acceptUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Invite ready"
      description={
        invite.emailSent
          ? `We emailed ${invite.email}. You can also send them this link yourself.`
          : `No email was sent. Send this link to ${invite.email} yourself.`
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
          <Button onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Button>
        </>
      }
    >
      <Input
        label="Invite link"
        readOnly
        value={invite.acceptUrl}
        onFocus={(e) => e.target.select()}
        hint={`Works once, until ${formatDate(invite.expiresAt)}. It is not shown again.`}
        error={copied === false ? 'Could not copy. Select the link and copy it by hand.' : undefined}
      />
    </Dialog>
  );
}
