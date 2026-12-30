/* One slice of the browser's API surface. Composed in ./index.ts. */
import type {
  ApproveDielinePayload,
  CreateDielinePayload,
  DielineCostSetup,
  DielineDto,
  DielineFormat,
  DielineListItemDto,
  DielineMaterialCostDto,
  DielineProposalDto,
  DielineSpec,
} from '@saas/shared';
import { apiFetch, apiFetchBlob, apiUpload } from '../client';

export const dielinesEndpoints = {
  dielines: {
    list: (quoteId?: string) => apiFetch<DielineListItemDto[]>('/dielines', { query: { quoteId } }),
    get: (id: string) => apiFetch<DielineDto>(`/dielines/${id}`),
    create: (input: CreateDielinePayload) => apiFetch<DielineDto>('/dielines', { method: 'POST', body: input }),
    read: (input: { request: string; quoteId?: string; file?: File | null }) => {
      const fields = { request: input.request, ...(input.quoteId ? { quoteId: input.quoteId } : {}) };
      return input.file
        ? apiUpload<DielineListItemDto[]>('/dielines/read', input.file, { fields })
        : apiFetch<DielineListItemDto[]>('/dielines/read', { method: 'POST', body: fields });
    },
    fromQuoteLine: (input: { quoteId: string; lineId: string }) =>
      apiFetch<DielineDto>('/dielines/from-quote-line', { method: 'POST', body: input }),
    update: (id: string, spec: DielineSpec) =>
      apiFetch<DielineDto>(`/dielines/${id}`, { method: 'PUT', body: { spec } }),
    propose: (id: string, change: string) =>
      apiFetch<DielineProposalDto>(`/dielines/${id}/propose`, { method: 'POST', body: { change } }),
    approve: (id: string, input: ApproveDielinePayload) =>
      apiFetch<DielineDto>(`/dielines/${id}/approve`, { method: 'POST', body: input }),
    redrawForLine: (id: string, input: { quoteId: string; lineId: string }) =>
      apiFetch<DielineDto>(`/dielines/${id}/redraw-for-line`, { method: 'POST', body: input }),
    materialCost: (id: string) => apiFetch<DielineMaterialCostDto>(`/dielines/${id}/material-cost`),
    saveMaterialCost: (id: string, setup: DielineCostSetup) =>
      apiFetch<DielineMaterialCostDto>(`/dielines/${id}/material-cost`, { method: 'PUT', body: setup }),
    remove: (id: string) => apiFetch<void>(`/dielines/${id}`, { method: 'DELETE' }),
    file: (id: string, format: DielineFormat, part?: string) =>
      apiFetchBlob(`/dielines/${id}/file`, { query: { format, part } }),
  },
};

export const dielinesKeys = {
  dielines: ['dielines'] as const,
  dieline: (id: string) => ['dielines', id] as const,
  dielineMaterialCost: (id: string) => ['dielines', id, 'material-cost'] as const,
  quoteDielines: (quoteId: string) => ['dielines', 'quote', quoteId] as const,
};
