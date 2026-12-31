'use client';

import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { z } from 'zod';
import { createCatalogItemSchema, priceForMargin, type CatalogItemDto } from '@saas/shared';
import { useCostingPolicy } from '@/hooks/use-catalog';
import { useSaveCatalogItem } from '@/hooks/use-catalog-admin';
import { ApiError } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/field';

interface CatalogItemFormDialogProps {
  open: boolean;
  onClose: () => void;
  item?: CatalogItemDto | null;
}

type FormValues = z.input<typeof createCatalogItemSchema>;
type SubmitValues = z.output<typeof createCatalogItemSchema>;

const EMPTY: FormValues = {
  sku: '',
  name: '',
  description: '',
  descriptionAr: '',
  uom: 'Units',
  listPrice: 0,
  standardCost: 0,
  taxRate: 0,
  leadTimeDays: 0,
  isActive: true,
  showPriceToCustomers: false,
  keepInStock: false,
};

export function CatalogItemFormDialog({ open, onClose, item }: CatalogItemFormDialogProps) {
  const isEditing = Boolean(item);
  const save = useSaveCatalogItem();

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues, unknown, SubmitValues>({
    resolver: zodResolver(createCatalogItemSchema),
    defaultValues: EMPTY,
  });

  useEffect(() => {
    if (!open) return;

    reset(
      item
        ? {
            sku: item.sku,
            name: item.name,
            description: item.description ?? '',
            descriptionAr: item.descriptionAr ?? '',
            uom: item.uom,
            listPrice: item.listPrice,
            standardCost: item.standardCost,
            taxRate: item.taxRate,
            leadTimeDays: item.leadTimeDays,
            isActive: item.isActive,
            showPriceToCustomers: item.showPriceToCustomers ?? false,
            keepInStock: Boolean(item.stockMaterialId),
          }
        : EMPTY,
    );
  }, [open, item, reset]);

  const { policy } = useCostingPolicy();
  const margin = policy?.tradeMarginPct;
  const cost = Number(watch('standardCost')) || 0;
  const suggested = margin != null && cost > 0 ? priceForMargin(cost, margin) : null;

  const onSubmit = handleSubmit(async (values) => {
    try {
      await save.mutateAsync({ id: item?.id, payload: values });
      onClose();
    } catch (error) {
      if (error instanceof ApiError) {
        for (const [field, message] of Object.entries(error.fieldErrors)) {
          setError(field as keyof FormValues, { message });
        }
      }
    }
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={isEditing ? 'Edit product' : 'New product'}
      description={
        isEditing
          ? undefined
          : 'Something you sell at a standing price. Its cost is what makes the margin on a quote real.'
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose} type="button">
            Cancel
          </Button>
          <Button type="submit" form="catalog-item-form" loading={isSubmitting}>
            {isEditing ? 'Save changes' : 'Add product'}
          </Button>
        </>
      }
    >
      <form id="catalog-item-form" onSubmit={onSubmit} className="space-y-4" noValidate>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_2fr]">
          <Input label="SKU" required error={errors.sku?.message} {...register('sku')} />
          <Input label="Name" required error={errors.name?.message} {...register('name')} />
        </div>

        <Textarea
          label="Description"
          rows={2}
          hint="Shown on the quote line when this product is picked."
          error={errors.description?.message}
          {...register('description')}
        />

        <Textarea
          label="Description in Arabic"
          rows={2}
          dir="auto"
          lang="ar"
          hint="Optional. Used on Arabic and bilingual documents."
          error={errors.descriptionAr?.message}
          {...register('descriptionAr')}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Input
            label="Sold by"
            placeholder="Units"
            error={errors.uom?.message}
            {...register('uom')}
          />
          <Input
            label="List price"
            type="number"
            step="any"
            min="0"
            required
            error={errors.listPrice?.message}
            {...register('listPrice')}
          />
          <Input
            label="Standard cost"
            type="number"
            step="any"
            min="0"
            hint="What it costs you."
            error={errors.standardCost?.message}
            {...register('standardCost')}
          />
        </div>
        {suggested !== null && Number(watch('listPrice')) !== suggested && (
          <button
            type="button"
            onClick={() => setValue('listPrice', suggested, { shouldDirty: true })}
            className="text-left text-sm text-brand underline-offset-2 hover:underline"
          >
            Bought to resell? Use {suggested}, which keeps your {Number(((margin ?? 0) * 100).toFixed(1))}% margin on traded goods.
          </button>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Input
            label="Tax rate (%)"
            type="number"
            step="0.01"
            min="0"
            max="100"
            error={errors.taxRate?.message}
            {...register('taxRate')}
          />
          <Input
            label="Lead time (days)"
            type="number"
            step="1"
            min="0"
            error={errors.leadTimeDays?.message}
            {...register('leadTimeDays')}
          />
          <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink">
            <input
              type="checkbox"
              className="size-4 rounded border-border"
              {...register('isActive')}
            />
            Available for new quotes
          </label>
        <label className="flex items-start gap-2 text-sm text-ink sm:col-span-2">
          <input type="checkbox" className="mt-0.5 size-4 rounded border-border" {...register('keepInStock')} />
          <span>
            Bought in and kept in stock
            <span className="block text-xs text-ink-muted">
              Purchase orders fill its stock, and each delivery takes from it at what it cost you. Leave it off for
              what you make and for services.
            </span>
          </span>
        </label>
          <label className="flex items-start gap-2 text-sm text-ink sm:col-span-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 rounded border-border"
              {...register('showPriceToCustomers')}
            />
            <span>
              Customers may be told this price
              <span className="block text-xs text-ink-muted">
                A customer agent with the price tool can quote the list price above when asked. It
                never sees or shares the cost.
              </span>
            </span>
          </label>
        </div>
      </form>
    </Dialog>
  );
}
