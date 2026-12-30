'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { dielineFilename, type DielineCostSetup, type DielineDto, type DielineFormat, type DielineListItemDto, type DielineSpec } from '@saas/shared';
import { api, queryKeys } from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';

const describe = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.message ? error.message : fallback;

export const useDielines = (enabled = true) => useQuery({ queryKey: queryKeys.dielines, queryFn: () => api.dielines.list(), enabled });

export const useQuoteDielines = (quoteId: string, enabled: boolean) =>
  useQuery({ queryKey: queryKeys.quoteDielines(quoteId), queryFn: () => api.dielines.list(quoteId), enabled });

export const useDieline = (id: string) =>
  useQuery({ queryKey: queryKeys.dieline(id), queryFn: () => api.dielines.get(id) });

/** What a die line's material is costed from. Asked for only by people who may see cost. */
export const useDielineMaterialCost = (id: string, revision: number, enabled: boolean) =>
  useQuery({
    // A new revision can have other layers, so it starts again.
    queryKey: [...queryKeys.dielineMaterialCost(id), revision],
    queryFn: () => api.dielines.materialCost(id),
    enabled,
  });

export function useSaveDielineMaterialCost(id: string, revision: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (setup: DielineCostSetup) => api.dielines.saveMaterialCost(id, setup),
    onSuccess: (next) => {
      queryClient.setQueryData([...queryKeys.dielineMaterialCost(id), revision], next);
      toast.success('Saved. Quote lines costed from this die line use it when they are next costed.');
    },
    onError: (error) => toast.error(describe(error, 'Could not save the material cost')),
  });
}

export function useRedrawDieline() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...line }: { id: string; quoteId: string; lineId: string }) => api.dielines.redrawForLine(id, line),
    onSuccess: async (next) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.dielines });
      toast.success(`${next.number} is drawn at this line's size, as revision ${next.revision}`);
    },
    onError: (error) => toast.error(describe(error, 'Could not redraw it')),
  });
}

/** Anything that makes new die lines: a request, a starting box, or a costed quote line. */
export function useMakeDielines() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      from:
        | { kind: 'request'; request: string; quoteId?: string; file?: File | null }
        | { kind: 'spec'; spec: DielineSpec; quoteId?: string }
        | { kind: 'line'; quoteId: string; lineId: string },
    ): Promise<DielineListItemDto[]> => {
      if (from.kind === 'request') return api.dielines.read(from);
      if (from.kind === 'line') return [await api.dielines.fromQuoteLine({ quoteId: from.quoteId, lineId: from.lineId })];
      return [await api.dielines.create({ spec: from.spec, quoteId: from.quoteId })];
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.dielines }),
    onError: (error) => toast.error(describe(error, 'Could not draw that')),
  });
}

export function useDielineActions(id: string) {
  const queryClient = useQueryClient();
  const keep = async (next: DielineDto) => {
    queryClient.setQueryData(queryKeys.dieline(id), next);
    await queryClient.invalidateQueries({ queryKey: queryKeys.dielines, predicate: (q) => q.queryKey[1] !== id });
  };
  const save = useMutation({
    mutationFn: (spec: DielineSpec) => api.dielines.update(id, spec),
    onSuccess: async (next) => {
      await keep(next);
      toast.success('Saved');
    },
    onError: (error) => toast.error(describe(error, 'Could not save the die line')),
  });
  const propose = useMutation({
    mutationFn: (change: string) => api.dielines.propose(id, change),
    onError: (error) => toast.error(describe(error, 'Could not make that change')),
  });
  // Errors from these two show inside their dialog.
  const approve = useMutation({
    mutationFn: (input: { revision: number; sizesConfirmed: boolean }) => api.dielines.approve(id, input),
    onSuccess: keep,
  });
  const remove = useMutation({
    mutationFn: () => api.dielines.remove(id),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: queryKeys.dieline(id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.dielines });
    },
  });
  return { save, propose, approve, remove };
}

export function useDownloadDieline() {
  return useMutation({
    mutationFn: async ({ dieline, format }: { dieline: DielineDto; format: DielineFormat }) => {
      const url = URL.createObjectURL(await api.dielines.file(dieline.id, format));
      const link = document.createElement('a');
      link.href = url;
      link.download = dielineFilename(dieline, format);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    },
    onError: (error) => toast.error(describe(error, 'Could not download the file')),
  });
}
