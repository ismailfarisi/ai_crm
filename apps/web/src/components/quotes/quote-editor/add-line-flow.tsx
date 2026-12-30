'use client';

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { isTradingTemplate, PERMISSIONS, type ProductTemplateDto, type QuoteLineItem } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { useLineResolver } from '@/hooks/use-catalog';
import { useCustomerTooling } from '@/hooks/use-customers';
import { useCan } from '@/lib/session-context';
import { ModalShell } from '@/components/ui/modal-shell';
import { CatalogPicker, type PickerChoice } from './catalog-picker';
import { TemplateConfigurator, type ConfiguredLine } from './template-configurator';

interface AddLineFlowProps {
  open: boolean;
  onClose: () => void;
  onAddLines: (lines: QuoteLineItem[]) => void;
  currency?: string;
  /** Catalog prices are kept in this one and converted when a line is added. */
  baseCurrency?: string;
  /** The quote's customer: tooling they already own starts ticked. */
  customerId?: string | null;
  /** Opens the buy and resell form, which the trading template now stands for. Only given with `quote:view_cost`. */
  onTrade?: () => void;
  /** The lines already on the quote, so delivery is not charged twice. */
  quoteLines?: QuoteLineItem[];
}

/**
 * Picker → configurator → resolved line.
 *
 * A flat catalog item is added straight away; a template goes through the
 * configurator first. Either way the finished line comes back from
 * `/catalog/resolve-lines`, so the browser never invents a price or a cost.
 */
export function AddLineFlow({ open, onClose, onAddLines, currency, baseCurrency, customerId, onTrade, quoteLines }: AddLineFlowProps) {
  const [template, setTemplate] = useState<ProductTemplateDto | null>(null);
  const canReadCustomer = useCan({ permission: PERMISSIONS.CUSTOMER_READ });
  const { data: ownedTooling } = useCustomerTooling(customerId, open && canReadCustomer);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState(false);
  const { resolve, isResolving } = useLineResolver();

  const close = useCallback(() => {
    setTemplate(null);
    onClose();
  }, [onClose]);

  const handleChoose = useCallback(
    async (choice: PickerChoice) => {
      if (choice.kind === 'TEMPLATE') {
        if (onTrade && isTradingTemplate(choice.template.templateKey)) {
          close();
          onTrade();
          return;
        }
        // The list response omits the cost model for actors without
        // `quote:view_cost`; refetching the single template keeps the
        // configurator working off whatever that actor is allowed to see.
        setIsLoadingTemplate(true);
        try {
          setTemplate(await api.catalog.getTemplate(choice.template.id));
        } catch {
          setTemplate(choice.template);
        } finally {
          setIsLoadingTemplate(false);
        }
        return;
      }

      const resolved = await resolve({
        currency,
        lines: [
          {
            kind: 'CATALOG_ITEM',
            catalogItemId: choice.item.id,
            quantity: 1,
            discount: 0,
          },
        ],
      });

      if (resolved) {
        onAddLines(resolved.lines);
        toast.success(`Added ${choice.item.name}`);
        close();
      }
    },
    [resolve, onAddLines, close, currency, onTrade],
  );

  const handleAddConfigured = useCallback(
    async (input: ConfiguredLine) => {
      if (!template) return;

      const resolved = await resolve({
        currency,
        lines: [
          {
            kind: 'TEMPLATE',
            templateId: template.id,
            ...(input.name ? { name: input.name } : {}),
            quantity: input.quantity,
            parameters: input.parameters,
            toolingAlreadyOwned: input.toolingAlreadyOwned,
            ...(input.operations ? { operations: input.operations } : {}),
            discount: 0,
          },
        ],
      });

      if (resolved) {
        onAddLines(resolved.lines);
        for (const warning of resolved.warnings) toast.warning(warning);
        toast.success(`Added ${input.quantity.toLocaleString()} × ${input.name || template.name}`);
        close();
      }
    },
    [template, resolve, onAddLines, close, currency],
  );

  if (!open) return null;

  if (template) {
    return (
      <ModalShell open onClose={close} label={`Configure ${template.name}`} className="max-w-3xl">
        <TemplateConfigurator
          template={template}
          currency={currency}
          baseCurrency={baseCurrency}
          ownedTooling={ownedTooling ?? []}
          deliveryCharged={quoteLines?.some((line) => line.templateId && line.parameters?.delivery === true)}
          onBack={() => setTemplate(null)}
          onAdd={handleAddConfigured}
          isAdding={isResolving}
        />
      </ModalShell>
    );
  }

  return (
    <CatalogPicker
      open={open && !isLoadingTemplate}
      onClose={close}
      onChoose={handleChoose}
      currency={baseCurrency ?? currency}
    />
  );
}
