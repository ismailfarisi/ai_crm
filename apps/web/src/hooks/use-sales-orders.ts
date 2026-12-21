'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SalesOrderStatus } from '@saas/shared';
import { api, queryKeys, type SalesOrderListParams } from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';

export function useSalesOrders(params: SalesOrderListParams) {
  return useQuery({
    queryKey: queryKeys.salesOrders(params),
    queryFn: () => api.salesOrders.list(params),
    placeholderData: (previous) => previous,
  });
}

export function useSalesOrder(id: string | null) {
  return useQuery({
    queryKey: queryKeys.salesOrder(id ?? ''),
    queryFn: () => api.salesOrders.get(id as string),
    enabled: Boolean(id),
  });
}

/** Quoted against actual cost; only asked for by people who can see cost. */
export function useSalesOrderCosts(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.salesOrderCosts(id ?? ''),
    queryFn: () => api.salesOrders.costs(id as string),
    enabled: Boolean(id) && enabled,
  });
}

export function useQuoteSalesOrder(quoteId: string | undefined, enabled: boolean, recovering = false) {
  return useQuery({
    queryKey: queryKeys.quoteSalesOrder(quoteId ?? ''),
    queryFn: () => api.salesOrders.forQuote(quoteId as string),
    enabled: Boolean(quoteId) && enabled,
    refetchInterval: (query) => recovering && !query.state.data?.order ? 30_000 : false,
  });
}

/** Raising an invoice moves receivables, so the invoice and finance views go stale too. */
function useInvalidateOrders() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['invoices'] }),
      queryClient.invalidateQueries({ queryKey: ['finance'] }),
    ]);
}

export function useInvoiceStage() {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: ({ id, stageId }: { id: string; stageId: string }) =>
      api.salesOrders.invoiceStage(id, stageId),
    onSuccess: async ({ order, invoiceId, isNew }) => {
      await invalidate();
      const stage = order.billingSchedule.find((s) => s.invoiceId === invoiceId);
      toast.success(
        isNew
          ? `${stage?.invoiceNumber ?? 'Invoice'} raised for “${stage?.label ?? 'this stage'}”`
          : `“${stage?.label ?? 'This stage'}” was already invoiced`,
      );
    },
    // Refusals say which stage comes first; show them verbatim.
    onError: (error) => toast.error(describe(error, 'Could not raise the invoice')),
  });
}

export function useSalesOrderAction() {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: ({
      id,
      status,
      cancelReason,
    }: {
      id: string;
      status: SalesOrderStatus;
      cancelReason?: string | null;
    }) =>
      status === 'CANCELLED'
        ? api.salesOrders.cancel(id, cancelReason ?? null)
        : api.salesOrders.setStatus(id, status),
    onSuccess: async (order) => {
      await invalidate();
      toast.success(`${order.orderNumber} is now ${order.status.toLowerCase().replace('_', ' ')}`);
    },
    onError: (error) => toast.error(describe(error, 'Could not update the order')),
  });
}

function describe(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * Marks which customer order a purchase order or a bill is for. The job's
 * cost card reads it, so that is refreshed too.
 */
export function useSetJobLink(kind: 'purchaseOrder' | 'bill') {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, salesOrderId }: { id: string; salesOrderId: string | null }) => {
      if (kind === 'purchaseOrder') await api.purchaseOrders.setJob(id, salesOrderId);
      else await api.bills.setJob(id, salesOrderId);
    },
    onSuccess: (_data, { salesOrderId }) => {
      toast.success(salesOrderId ? 'Cost now counts against that order' : 'Taken off the order');
      void queryClient.invalidateQueries({
        queryKey: [kind === 'purchaseOrder' ? 'purchase-orders' : 'bills'],
      });
      void queryClient.invalidateQueries({ queryKey: ['sales-orders'] });
    },
    onError: (error) =>
      toast.error(error instanceof ApiError ? error.message : 'Could not change the order'),
  });
}
