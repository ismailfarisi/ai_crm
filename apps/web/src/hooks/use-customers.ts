'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CreateCustomerPayload, UpdateCustomerPayload } from '@saas/shared';
import { api, queryKeys, type CustomerListParams } from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';

export function useCustomers(params: CustomerListParams, options: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: queryKeys.customers(params),
    queryFn: () => api.customers.list(params),
    // Keeps the previous page on screen while the next one loads, so the table
    // doesn't collapse to a spinner on every keystroke or page change.
    placeholderData: (previous) => previous,
  });
}

/** The first few customers whose name, contact, email or city match, A to Z. */
export function customerSearchParams(search: string, limit = 8): CustomerListParams {
  return { limit, search: search.trim() || undefined, sortBy: 'companyName', sortOrder: 'ASC' };
}

/**
 * Finding a customer by typing, for pickers. The API searches every customer,
 * so a picker built on it is not limited to whichever page was loaded.
 */
export function useCustomerSearch(search: string, options: { enabled?: boolean; limit?: number } = {}) {
  const params = customerSearchParams(search, options.limit);
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: queryKeys.customers(params),
    queryFn: () => api.customers.list(params),
    placeholderData: (previous) => previous,
  });
}

export function useCustomer(id: string) {
  return useQuery({
    queryKey: queryKeys.customer(id),
    queryFn: () => api.customers.get(id),
  });
}

/** Everything this customer has quoted, ordered, been invoiced and still owes. */
export function useCustomerOverview(id: string) {
  return useQuery({
    queryKey: queryKeys.customerOverview(id),
    queryFn: () => api.customers.overview(id),
  });
}

/**
 * The reusable tooling a customer already owns. Off without a customer or
 * without `customer:read`; a refusal reads as owning nothing, so the quote
 * editor still works and staff tick a die by hand.
 */
export function useCustomerTooling(id: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.customerTooling(id ?? ''),
    queryFn: () => api.customers.tooling(id as string),
    enabled: Boolean(id) && enabled,
    retry: false,
  });
}

/** Invalidating the `customers` prefix covers every filter/page combination. */
function useInvalidateCustomers() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['customers'] });
}

export function useCreateCustomer() {
  const invalidate = useInvalidateCustomers();

  return useMutation({
    mutationFn: (input: CreateCustomerPayload) => api.customers.create(input),
    onSuccess: async (customer) => {
      await invalidate();
      toast.success(`${customer.companyName} added`);
    },
    onError: (error) => toast.error(describe(error, 'Could not create the customer')),
  });
}

export function useUpdateCustomer() {
  const invalidate = useInvalidateCustomers();

  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateCustomerPayload }) =>
      api.customers.update(id, input),
    onSuccess: async (customer) => {
      await invalidate();
      toast.success(`${customer.companyName} updated`);
    },
    onError: (error) => toast.error(describe(error, 'Could not save the customer')),
  });
}

export function useDeleteCustomer() {
  const invalidate = useInvalidateCustomers();

  return useMutation({
    mutationFn: (id: string) => api.customers.remove(id),
    onSuccess: async () => {
      await invalidate();
      toast.success('Customer deleted');
    },
    onError: (error) => toast.error(describe(error, 'Could not delete the customer')),
  });
}

function describe(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.isForbidden ? "You don't have permission to do that" : error.message;
  }
  return fallback;
}
