import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { createWorkCenterSchema, PERMISSIONS, type OperationsPer } from '@saas/shared';
import { api, queryKeys } from '@/lib/api/endpoints';
import { useCan } from '@/lib/session-context';

/**
 * The shop's own list of operations, which is its work centres, and a way to
 * put a new one on it. Without `catalog:manage` the list can be picked from
 * and not added to.
 */
export function useShopOperations() {
  const queryClient = useQueryClient();
  const canSave = useCan({ permission: PERMISSIONS.CATALOG_MANAGE });
  const { data } = useQuery({
    queryKey: queryKeys.quickCostOptions,
    queryFn: api.catalog.quickCostOptions,
    staleTime: 60_000,
  });
  const save = useMutation({
    mutationFn: (row: { name: string; amount: number; per: OperationsPer }) =>
      api.catalog.createWorkCenter(createWorkCenterSchema.parse({ name: row.name, usualCost: row.amount, usualCostPer: row.per })),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ['catalog'] });
      toast.success(`${saved.name} is on your list. Pick it on the next box.`);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not save the operation'),
  });
  return { list: data?.workCenters ?? [], canSave, save };
}
