/* The platform admin area: the companies using Kerf. Composed in ./index.ts. */
import type {
  CompanyDetailDto,
  CompanyQueryInput,
  CompanySubscriptionPayload,
  CompanySummaryDto,
  CreateCompanyPayload,
  OwnerInviteDto,
  OwnerInvitePayload,
  PaginatedResult,
  SuspendCompanyPayload,
} from '@saas/shared';
import { apiFetch } from '../client';

const path = '/platform/companies';

export const adminEndpoints = {
  companies: {
    list: (query: CompanyQueryInput) => apiFetch<PaginatedResult<CompanySummaryDto>>(path, { query }),
    get: (id: string) => apiFetch<CompanyDetailDto>(`${path}/${id}`),
    create: (body: CreateCompanyPayload) => apiFetch<OwnerInviteDto>(path, { method: 'POST', body }),
    inviteOwner: (id: string, body: OwnerInvitePayload) =>
      apiFetch<OwnerInviteDto>(`${path}/${id}/owner-invite`, { method: 'POST', body }),
    suspend: (id: string, body: SuspendCompanyPayload) =>
      apiFetch<void>(`${path}/${id}/suspend`, { method: 'POST', body }),
    reactivate: (id: string) => apiFetch<void>(`${path}/${id}/reactivate`, { method: 'POST' }),
    setSubscription: (id: string, body: CompanySubscriptionPayload) =>
      apiFetch<void>(`${path}/${id}/subscription`, { method: 'PUT', body }),
  },
};

export const adminKeys = {
  companies: (query: CompanyQueryInput) => ['companies', 'list', query] as const,
  company: (id: string) => ['companies', 'one', id] as const,
};
