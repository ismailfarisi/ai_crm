'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { eInvoiceSettingsSchema, LEGAL_ID_TYPE_LABELS, LEGAL_ID_TYPES, PERMISSIONS } from '@saas/shared';
import { useEInvoiceList, useEInvoiceSettings, useSaveEInvoiceSettings } from '@/hooks/use-e-invoices';
import { ApiError } from '@/lib/api/client';
import { useCan } from '@/lib/session-context';
import { formatDate, formatMoney } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { Alert, Badge } from '@/components/ui/primitives';
import { E_INVOICE_STATUS } from './e-invoice-panel';

type FormValues = z.input<typeof eInvoiceSettingsSchema>;
type SubmitValues = z.output<typeof eInvoiceSettingsSchema>;

export const LEGAL_ID_OPTIONS = LEGAL_ID_TYPES.map((value) => ({ value, label: LEGAL_ID_TYPE_LABELS[value] }));

/** UAE e-invoicing on Finance → Tax: the settings, and what still has to go out. */
export function EInvoicingCard() {
  const { data: settings, isSuccess } = useEInvoiceSettings();
  const { data: documents = [] } = useEInvoiceList(Boolean(settings));
  const canManage = useCan({ permission: PERMISSIONS.TAX_MANAGE });
  const save = useSaveEInvoiceSettings();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues, unknown, SubmitValues>({ resolver: zodResolver(eInvoiceSettingsSchema) });

  useEffect(() => {
    reset({
      legalIdType: settings?.legalIdType ?? 'TL',
      legalIdAuthority: settings?.legalIdAuthority ?? '',
      startDate: settings?.startDate ?? '',
      providerName: settings?.providerName ?? '',
    });
  }, [settings, reset]);

  if (!isSuccess) return null;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await save.mutateAsync(values);
    } catch (error) {
      setServerError(error instanceof ApiError && error.message ? error.message : 'Could not save e-invoicing settings');
    }
  });

  const open = documents.filter((d) => d.status !== 'ACCEPTED');

  return (
    <section aria-labelledby="e-invoicing-heading" className="rounded border border-line bg-surface">
      <h2 id="e-invoicing-heading" className="border-b border-line px-4 py-3 text-sm font-medium text-ink">
        E-invoicing
      </h2>
      <form onSubmit={onSubmit} noValidate className="space-y-4 p-4">
        <p className="text-sm text-ink-muted">
          Kerf makes the file the UAE requires (Peppol PINT AE) for each invoice and credit note. You upload it to your
          accredited service provider and record the answer.
        </p>
        <fieldset disabled={!canManage} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Input label="E-invoicing starts" type="date" error={errors.startDate?.message} {...register('startDate')} />
          <Input label="Service provider" error={errors.providerName?.message} {...register('providerName')} />
          <Select
            label="Company number is from a"
            options={LEGAL_ID_OPTIONS}
            error={errors.legalIdType?.message}
            {...register('legalIdType')}
          />
          <Input
            label={watch('legalIdType') === 'PAS' ? 'Passport country (two letters)' : 'Issued by'}
            placeholder="Dubai Economy and Tourism"
            error={errors.legalIdAuthority?.message}
            {...register('legalIdAuthority')}
          />
        </fieldset>
        {serverError && <Alert>{serverError}</Alert>}
        {canManage && (
          <div className="flex justify-end">
            <Button type="submit" loading={isSubmitting}>
              Save e-invoicing settings
            </Button>
          </div>
        )}
      </form>
      {settings && (
        <div className="border-t border-line">
          <h3 className="px-4 pt-3 text-sm font-medium text-ink">
            {open.length === 0
              ? documents.length === 0
                ? `Nothing issued since ${formatDate(settings.startDate)}`
                : 'Every document has been accepted'
              : `${open.length} to finish`}
          </h3>
          <ul className="divide-y divide-line px-4 pb-1">
            {open.map((d) => (
              <li key={d.documentId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <Link href={`/invoices/${d.invoiceId}`} className="min-w-0 text-ink hover:underline">
                  <span className="font-mono">{d.documentNumber}</span> · {d.customerName}
                </Link>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums text-ink-muted">{formatMoney(d.amount, d.currency)}</span>
                  <span className="text-ink-subtle">{formatDate(d.issuedAt)}</span>
                  <Badge tone={d.status ? E_INVOICE_STATUS[d.status].tone : 'neutral'}>
                    {d.status ? E_INVOICE_STATUS[d.status].label : 'Not made yet'}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
