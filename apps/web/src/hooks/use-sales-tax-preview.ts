'use client';

import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { QuoteLineItem, SalesTaxPreviewDto } from '@saas/shared';
import { api, queryKeys } from '@/lib/api/endpoints';

/**
 * The tax a save will put on a quote's lines for this customer. Null until
 * known, and when it cannot be read: the server decides on save either way.
 */
export function useSalesTaxPreview(
  customerId: string | null,
  items: QuoteLineItem[],
  enabled: boolean,
): SalesTaxPreviewDto | null {
  const itemIds = useMemo(
    () => [...new Set(items.flatMap((item) => (item.catalogItemId ? [item.catalogItemId] : [])))].sort().slice(0, 100),
    [items],
  );
  const { data } = useQuery({
    queryKey: queryKeys.quoteSalesTax(customerId, itemIds),
    queryFn: () => api.quotes.salesTax(customerId, itemIds),
    enabled,
    staleTime: 60_000,
    // Another line keeps the last answer on screen; another customer's tax must not show.
    placeholderData: (previous, query) => (query?.queryKey[2] === customerId ? keepPreviousData(previous) : undefined),
  });
  return enabled ? (data ?? null) : null;
}
