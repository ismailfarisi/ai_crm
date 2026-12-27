'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { EInvoiceDocumentType, EInvoiceSettingsPayload, EInvoiceStatus, PrepareEInvoicePayload } from '@saas/shared';
import { api, queryKeys } from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';

const describe = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.message ? error.message : fallback;

export function useEInvoiceSettings() {
  return useQuery({ queryKey: queryKeys.eInvoiceSettings, queryFn: api.eInvoices.settings });
}

export function useEInvoiceList(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.eInvoices, queryFn: api.eInvoices.list, enabled });
}

export function useEInvoiceState(type: EInvoiceDocumentType, id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.eInvoiceDocument(type, id),
    queryFn: () => api.eInvoices.document(type, id),
    enabled,
    // What is missing is fixed on another page (often another tab): look again
    // on the way back rather than showing a stale list.
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
}

export function useSaveEInvoiceSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EInvoiceSettingsPayload) => api.eInvoices.saveSettings(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.eInvoices });
      toast.success('E-invoicing settings saved');
    },
  });
}

export function useEInvoiceAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      action:
        | ({ kind: 'prepare' } & PrepareEInvoicePayload)
        | { kind: 'status'; id: string; status: EInvoiceStatus; reference?: string; message?: string }
        | { kind: 'download'; id: string; number: string },
    ) => {
      switch (action.kind) {
        case 'prepare': {
          const { documentType, documentId, creditReason } = action;
          await api.eInvoices.prepare({ documentType, documentId, creditReason });
          return;
        }
        case 'status':
          await api.eInvoices.setStatus(action.id, {
            status: action.status,
            reference: action.reference,
            message: action.message,
          });
          return;
        case 'download': {
          const url = URL.createObjectURL(await api.eInvoices.xml(action.id));
          const link = document.createElement('a');
          link.href = url;
          link.download = `${action.number}.xml`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          URL.revokeObjectURL(url);
        }
      }
    },
    onSuccess: async (_, action) => {
      if (action.kind === 'download') return;
      await queryClient.invalidateQueries({ queryKey: queryKeys.eInvoices });
      if (action.kind === 'prepare') toast.success('E-invoice file ready');
    },
    onError: (error) => toast.error(describe(error, 'That did not go through')),
  });
}
