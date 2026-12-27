/* One slice of the browser's API surface. Composed in ./index.ts. */
import type {
  EInvoiceDocumentType,
  EInvoiceDto,
  EInvoiceListItemDto,
  EInvoiceSettingsDto,
  EInvoiceSettingsPayload,
  EInvoiceStateDto,
  EInvoiceStatus,
  PrepareEInvoicePayload,
} from '@saas/shared';
import { apiFetch, apiFetchBlob } from '../client';

export const eInvoicesEndpoints = {
  eInvoices: {
    list: () => apiFetch<EInvoiceListItemDto[]>('/e-invoices'),
    settings: () => apiFetch<EInvoiceSettingsDto | null>('/e-invoices/settings'),
    saveSettings: (input: EInvoiceSettingsPayload) =>
      apiFetch<EInvoiceSettingsDto>('/e-invoices/settings', { method: 'PUT', body: input }),
    document: (type: EInvoiceDocumentType, id: string) =>
      apiFetch<EInvoiceStateDto>('/e-invoices/document', { query: { type, id } }),
    prepare: (input: PrepareEInvoicePayload) =>
      apiFetch<EInvoiceDto>('/e-invoices', { method: 'POST', body: input }),
    setStatus: (id: string, input: { status: EInvoiceStatus; reference?: string; message?: string }) =>
      apiFetch<EInvoiceDto>(`/e-invoices/${id}/status`, { method: 'POST', body: input }),
    xml: (id: string) => apiFetchBlob(`/e-invoices/${id}/xml`),
  },
};

export const eInvoicesKeys = {
  eInvoices: ['e-invoices'] as const,
  eInvoiceSettings: ['e-invoices', 'settings'] as const,
  eInvoiceDocument: (type: EInvoiceDocumentType, id: string) => ['e-invoices', 'document', type, id] as const,
};
