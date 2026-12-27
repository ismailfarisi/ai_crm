'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CompanyQueryInput } from '@saas/shared';
import { api, queryKeys } from '@/lib/api/endpoints';

export function useCompanies(query: CompanyQueryInput) {
  return useQuery({
    queryKey: queryKeys.companies(query),
    queryFn: () => api.companies.list(query),
    placeholderData: (previous) => previous,
  });
}

export function useCompany(id: string) {
  return useQuery({ queryKey: queryKeys.company(id), queryFn: () => api.companies.get(id) });
}

/**
 * Any change to a company. Errors are left to the dialog that asked, because
 * a toast would sit behind it unseen.
 */
export function useCompanyChange<Input, Result>(change: (input: Input) => Promise<Result>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['companies'] }),
  });
}
