'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import {
  createCustomerSchema,
  defaultVatStatus,
  DOCUMENT_LANGUAGE_LABELS,
  DOCUMENT_LANGUAGES,
  EMIRATE_NAMES,
  EMIRATES,
  isUaeCountry,
  type CustomerDto,
} from '@saas/shared';
import { useCreateCustomer, useUpdateCustomer } from '@/hooks/use-customers';
import { useOrganization } from '@/hooks/use-organization';
import { ApiError } from '@/lib/api/client';
import { LEGAL_ID_OPTIONS } from '@/components/e-invoices/e-invoicing-card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/field';
import { CountrySelect } from '@/components/ui/country-select';

interface CustomerFormDialogProps {
  open: boolean;
  onClose: () => void;
  /** Present when editing; absent when creating. */
  customer?: CustomerDto | null;
  /** Prefills a new customer, e.g. from a contact. Keep the object stable between renders. */
  defaults?: Partial<FormValues>;
  /** Called with the saved customer before the dialog closes. */
  onSaved?: (customer: CustomerDto) => void | Promise<void>;
}

/**
 * The schema normalises as it validates (`''` → `null`, defaults filled in), so
 * what the fields hold and what the API receives are different shapes. React
 * Hook Form models that with a third generic for the transformed output.
 */
type FormValues = z.input<typeof createCustomerSchema>;
type SubmitValues = z.output<typeof createCustomerSchema>;

const EMPTY: FormValues = {
  companyName: '',
  companyNameAr: '',
  contactName: '',
  email: '',
  phone: '',
  addressLine1: '',
  addressLine2: '',
  addressAr: '',
  city: '',
  postalCode: '',
  country: '',
  taxId: '',
  legalIdType: null,
  legalId: '',
  legalIdAuthority: '',
  emirate: null,
  vatStatus: 'NOT_REGISTERED',
  currency: '',
  paymentTermsDays: 30,
  notes: '',
  documentLanguage: null,
};

/** What stays in view. Everything else sits under "More details". */
const MAIN_FIELDS = ['companyName', 'contactName', 'email', 'phone', 'country'];

const VAT_STATUS_OPTIONS = [
  { value: 'REGISTERED', label: 'Registered in the UAE' },
  { value: 'NOT_REGISTERED', label: 'Not registered' },
  { value: 'OUTSIDE_UAE', label: 'Outside the UAE' },
];

const EMIRATE_OPTIONS = EMIRATES.map((code) => ({ value: code, label: EMIRATE_NAMES[code] }));

export function CustomerFormDialog({ open, onClose, customer, defaults, onSaved }: CustomerFormDialogProps) {
  const isEditing = Boolean(customer);

  const create = useCreateCustomer();
  const update = useUpdateCustomer();
  // VAT status, emirate and TRN are UAE VAT ideas; elsewhere the form is the
  // plain one, and the API picks the status.
  const { data: organization } = useOrganization();
  const orgIsUae = organization?.country === 'AE';
  // Most customers are invoiced in the currency the business keeps its books in.
  const baseCurrency = organization?.baseCurrency ?? '';

  const {
    register,
    handleSubmit,
    reset,
    setError,
    watch,
    getValues,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues, unknown, SubmitValues>({
    resolver: zodResolver(createCustomerSchema),
    defaultValues: EMPTY,
  });

  const [detailsOpen, setDetailsOpen] = useState(false);

  // Once the user picks a status themselves, country and TRN stop steering it.
  const statusTouched = useRef(false);
  const followDefaultStatus = () => {
    if (statusTouched.current) return;
    const { country, taxId } = getValues();
    setValue('vatStatus', defaultVatStatus(country ?? null, taxId ?? null));
  };

  // Repopulate whenever the dialog opens for a different customer.
  useEffect(() => {
    if (!open) return;
    statusTouched.current = false;
    // Open when there is something in there to see: an existing record, or a
    // field filled in from a contact.
    setDetailsOpen(
      Boolean(customer) ||
        Object.entries(defaults ?? {}).some(([field, value]) => !MAIN_FIELDS.includes(field) && Boolean(value)),
    );

    reset(
      customer
        ? {
            companyName: customer.companyName,
            contactName: customer.contactName ?? '',
            email: customer.email ?? '',
            phone: customer.phone ?? '',
            addressLine1: customer.addressLine1 ?? '',
            addressLine2: customer.addressLine2 ?? '',
            companyNameAr: customer.companyNameAr ?? '',
            addressAr: customer.addressAr ?? '',
            documentLanguage: customer.documentLanguage ?? null,
            city: customer.city ?? '',
            postalCode: customer.postalCode ?? '',
            country: customer.country ?? '',
            taxId: customer.taxId ?? '',
            emirate: customer.emirate,
            // The stored status, not a recomputed one: opening a record must not change it.
            vatStatus: customer.vatStatus ?? defaultVatStatus(customer.country, customer.taxId),
            legalIdType: customer.legalIdType,
            legalId: customer.legalId ?? '',
            legalIdAuthority: customer.legalIdAuthority ?? '',
            currency: customer.currency ?? baseCurrency,
            paymentTermsDays: customer.paymentTermsDays ?? 30,
            notes: customer.notes ?? '',
          }
        : { ...EMPTY, currency: baseCurrency, ...defaults },
    );
    // The base currency is read once per opening; it arriving late is handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer, defaults, reset]);

  // The organisation can still be loading when the dialog opens. Fill the
  // currency once it arrives, unless someone has already typed one.
  useEffect(() => {
    if (open && baseCurrency && !getValues('currency')) setValue('currency', baseCurrency);
  }, [open, baseCurrency, getValues, setValue]);

  /** A refused field nobody can see would look like a dead button. */
  const showHiddenErrors = (fields: string[]) => {
    if (fields.some((field) => !MAIN_FIELDS.includes(field))) setDetailsOpen(true);
  };

  const onSubmit = handleSubmit(async (values) => {
    try {
      if (orgIsUae) {
        const saved = customer
          ? await update.mutateAsync({ id: customer.id, input: values })
          : await create.mutateAsync(values);
        await onSaved?.(saved);
      } else {
        // Outside the UAE, or while the organisation is loading or cannot be
        // read (the fields stay hidden then): an update never sends the VAT
        // status or emirate, so the API keeps what is stored, re-deriving the
        // status only when the country or tax ID changes. A new customer
        // sends null and the API picks the status.
        const { vatStatus: _vatStatus, emirate: _emirate, ...rest } = values;
        const saved = customer
          ? await update.mutateAsync({ id: customer.id, input: rest })
          : await create.mutateAsync({ ...rest, vatStatus: null, emirate: null });
        await onSaved?.(saved);
      }
      onClose();
    } catch (error) {
      if (error instanceof ApiError) {
        for (const [field, message] of Object.entries(error.fieldErrors)) {
          setError(field as keyof FormValues, { message });
        }
        showHiddenErrors(Object.keys(error.fieldErrors));
      }
    }
  }, (invalid) => showHiddenErrors(Object.keys(invalid)));

  const isUae = orgIsUae && isUaeCountry(watch('country'));
  const vatStatus = watch('vatStatus');
  const taxId = watch('taxId');
  const legalIdType = watch('legalIdType');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={isEditing ? 'Edit customer' : 'New customer'}
      description={
        isEditing ? undefined : 'Add a company you sell to. Only a company name is required.'
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose} type="button">
            Cancel
          </Button>
          <Button type="submit" form="customer-form" loading={isSubmitting}>
            {isEditing ? 'Save changes' : 'Create customer'}
          </Button>
        </>
      }
    >
      <form id="customer-form" onSubmit={onSubmit} className="space-y-4" noValidate>
        <Input
          label="Company name"
          required
          error={errors.companyName?.message}
          {...register('companyName')}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Contact name"
            error={errors.contactName?.message}
            {...register('contactName')}
          />
          <Input label="Email" type="email" error={errors.email?.message} {...register('email')} />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input label="Phone" type="tel" error={errors.phone?.message} {...register('phone')} />
          {/*
            `value` is watched rather than left to `register`, so a country
            typed before this was a picker stays visible instead of reading as
            blank the next time the record is opened.
          */}
          <CountrySelect
            label="Country"
            value={watch('country') ?? ''}
            hint="Tax rules match on the country code, so this is a list rather than a box."
            error={errors.country?.message}
            {...register('country', { onChange: followDefaultStatus })}
          />
        </div>

        {/* Everything a quote or invoice may need later. Closed for a new
            customer, so adding one is five boxes; open to edit one. */}
        <details
          open={detailsOpen}
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
          className="group rounded-2xl border border-border"
        >
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-sm font-medium text-ink">
            <span>
              More details
              <span className="block text-xs font-normal text-ink-muted">
                Address, tax number, currency, payment terms, Arabic and notes
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-ink-subtle transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="space-y-4 border-t border-border p-4">
            <Input
              label="Address line 1"
              error={errors.addressLine1?.message}
              {...register('addressLine1')}
            />
            <Input
              label="Address line 2"
              error={errors.addressLine2?.message}
              {...register('addressLine2')}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Name in Arabic"
                dir="auto"
                lang="ar"
                hint="Printed on Arabic and bilingual documents."
                error={errors.companyNameAr?.message}
                {...register('companyNameAr')}
              />
              <Select
                label="Document language"
                hint="Quotes and invoices print in this language."
                options={[
                  { value: '', label: 'Use the template default' },
                  ...DOCUMENT_LANGUAGES.map((value) => ({ value, label: DOCUMENT_LANGUAGE_LABELS[value] })),
                ]}
                error={errors.documentLanguage?.message}
                {...register('documentLanguage', { setValueAs: (v) => v || null })}
              />
            </div>
            <Input
              label="Address in Arabic"
              dir="auto"
              lang="ar"
              error={errors.addressAr?.message}
              {...register('addressAr')}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input label="City" error={errors.city?.message} {...register('city')} />
              <Input
                label="Postal code"
                error={errors.postalCode?.message}
                {...register('postalCode')}
              />
            </div>

            <Input
              label={isUae ? 'TRN' : orgIsUae ? 'Tax ID' : 'Tax ID / VAT'}
              hint={isUae ? '15 digits, as on the FTA certificate' : undefined}
              error={errors.taxId?.message}
              {...register('taxId', { onChange: followDefaultStatus })}
            />
            {orgIsUae && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Select
                  label="VAT status"
                  options={VAT_STATUS_OPTIONS}
                  error={errors.vatStatus?.message}
                  {...register('vatStatus', {
                    onChange: () => {
                      statusTouched.current = true;
                    },
                  })}
                />
                {isUae && (
                  <Select
                    label="Emirate"
                    placeholder="Select an emirate"
                    options={EMIRATE_OPTIONS}
                    error={errors.emirate?.message}
                    {...register('emirate', { setValueAs: (v) => v || null })}
                  />
                )}
              </div>
            )}
            {orgIsUae && vatStatus === 'REGISTERED' && !(taxId ?? '').trim() && (
              <p role="alert" className="text-sm text-amber-600 dark:text-amber-400">
                Add their TRN: tax invoices to a registered customer must show it, and it will be missing until you do.
              </p>
            )}
            {orgIsUae && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Input
                  label="Trade licence number"
                  hint="Needed on a UAE e-invoice."
                  error={errors.legalId?.message}
                  {...register('legalId')}
                />
                <Select
                  label="Number is from a"
                  placeholder="Choose one"
                  options={LEGAL_ID_OPTIONS}
                  error={errors.legalIdType?.message}
                  {...register('legalIdType', { setValueAs: (v) => v || null })}
                />
                <Input
                  label={legalIdType === 'PAS' ? 'Passport country' : 'Issued by'}
                  hint={legalIdType === 'PAS' ? 'Two letters, such as IN' : 'Such as Dubai Economy and Tourism'}
                  error={errors.legalIdAuthority?.message}
                  {...register('legalIdAuthority')}
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Currency"
                placeholder={baseCurrency || undefined}
                hint="3-letter ISO code, used when invoicing this customer."
                error={errors.currency?.message}
                {...register('currency')}
              />
              <Input
                label="Payment terms"
                type="number"
                hint="Days until payment is due. Used when invoicing."
                error={errors.paymentTermsDays?.message}
                {...register('paymentTermsDays')}
              />
            </div>

            <Textarea
              label="Notes"
              placeholder="Context, contact details, anything worth remembering."
              error={errors.notes?.message}
              {...register('notes')}
            />
          </div>
        </details>
      </form>
    </Dialog>
  );
}
