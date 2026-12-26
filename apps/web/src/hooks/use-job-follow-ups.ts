'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { EditJobFollowUpInput, JobFollowUpDto } from '@saas/shared';
import { ApiError } from '@/lib/api/client';
import { api, queryKeys } from '@/lib/api/endpoints';

export function useJobFollowUps() {
  return useQuery({
    queryKey: queryKeys.jobFollowUps,
    queryFn: api.jobFollowUps.list,
    refetchInterval: 30_000,
  });
}

export type JobFollowUpAction =
  | { kind: 'ask'; id: string }
  | { kind: 'skip'; id: string }
  | { kind: 'edit'; id: string; input: EditJobFollowUpInput };

const DONE = {
  ask: (row: JobFollowUpDto) => `Asked ${row.person ?? 'staff'} about ${row.woNumber}`,
  skip: (row: JobFollowUpDto) => `Skipped the question about ${row.woNumber}`,
  edit: (row: JobFollowUpDto) => `Saved the question about ${row.woNumber}`,
};

export function useJobFollowUpAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: JobFollowUpAction) =>
      action.kind === 'edit'
        ? api.jobFollowUps.edit(action.id, action.input)
        : api.jobFollowUps[action.kind](action.id),
    onSuccess: (row, action) => toast.success(DONE[action.kind](row)),
    onError: (error) =>
      toast.error(error instanceof ApiError && error.message ? error.message : 'That did not go through'),
    // Also after a failure: usually someone or the AI got there first.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.jobFollowUps }),
  });
}
