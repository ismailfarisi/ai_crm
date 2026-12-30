'use client';

import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { describeTemplateLine, PERMISSIONS, type ProductTemplateDto, type QuoteLineItem } from '@saas/shared';
import { ModalShell } from '@/components/ui/modal-shell';
import { Alert, Skeleton } from '@/components/ui/primitives';
import { useLineResolver } from '@/hooks/use-catalog';
import { useCustomerTooling } from '@/hooks/use-customers';
import { api, queryKeys } from '@/lib/api/endpoints';
import { useCan } from '@/lib/session-context';
import { TemplateConfigurator, type ConfiguredLine } from './template-configurator';

interface EditTemplateLineProps {
  line: QuoteLineItem | null;
  currency: string;
  baseCurrency: string;
  customerId?: string | null;
  onClose: () => void;
  onSave: (line: QuoteLineItem) => void;
}

/**
 * Changes the size, options or quantity of a line that is already costed from
 * a template. The server prices and costs it again, and a line that takes its
 * material from a die line has the box drawn again at the new size.
 */
export function EditTemplateLine({ line, ...rest }: EditTemplateLineProps) {
  return line?.templateId ? <Editor key={line.id} line={line} templateId={line.templateId} {...rest} /> : null;
}

function Editor({ line, templateId, currency, baseCurrency, customerId, onClose, onSave }: EditTemplateLineProps & { line: QuoteLineItem; templateId: string }) {
  const canReadCustomer = useCan({ permission: PERMISSIONS.CUSTOMER_READ });
  const tooling = useCustomerTooling(customerId, canReadCustomer);
  const { resolve, isResolving } = useLineResolver();
  // The version the line was priced with, which never changes.
  const template = useQuery({ queryKey: queryKeys.catalogTemplate(templateId), queryFn: () => api.catalog.getTemplate(templateId) });

  const update = async (used: ProductTemplateDto, input: ConfiguredLine) => {
    const resolved = await resolve({
      currency,
      lines: [
        {
          kind: 'TEMPLATE',
          templateId,
          quantity: input.quantity,
          parameters: input.parameters,
          toolingAlreadyOwned: input.toolingAlreadyOwned,
          discount: Number(line.discount) || 0,
          ...(line.dielineId ? { dielineId: line.dielineId } : {}),
          ...(input.operations ? { operations: input.operations } : {}),
        },
      ],
    });
    const next = resolved?.lines[0];
    if (!next) return;
    // Words somebody typed are theirs; the ones the template wrote carry the size.
    const written = line.description === describeTemplateLine(used, line.parameters ?? {});
    onSave({
      ...line,
      quantity: next.quantity,
      unitPrice: next.unitPrice,
      subtotal: next.subtotal,
      parameters: next.parameters,
      toolingAlreadyOwned: next.toolingAlreadyOwned,
      operations: next.operations ?? null,
      effortMinutes: next.effortMinutes,
      cost: next.cost ?? null,
      description: written ? next.description : line.description,
    });
    for (const warning of resolved.warnings) toast.warning(warning);
    if (!written) toast.info('Check the description: it still has your own words.');
    onClose();
  };

  return (
    <ModalShell open onClose={onClose} label="Change size or options" className="max-w-3xl">
      {template.isError ? (
        <div className="p-5">
          <Alert>Could not open the template this line was costed from.</Alert>
        </div>
      ) : !template.data || (canReadCustomer && customerId && tooling.isPending) ? (
        <div className="p-5">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <TemplateConfigurator
          template={template.data}
          currency={currency}
          baseCurrency={baseCurrency}
          ownedTooling={tooling.data ?? []}
          editing={{
            quantity: Math.max(1, Math.round(Number(line.quantity) || 1)),
            parameters: line.parameters ?? {},
            toolingAlreadyOwned: line.toolingAlreadyOwned ?? [],
            dielineId: line.dielineId,
            operations: line.operations,
          }}
          onBack={onClose}
          onAdd={(input) => void update(template.data, input)}
          isAdding={isResolving}
        />
      )}
    </ModalShell>
  );
}
