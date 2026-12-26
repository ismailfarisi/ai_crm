/* One slice of the browser's API surface. Composed in ./index.ts. */
import type { AssignWorkOrderPayload, EditJobFollowUpInput, JobFollowUpDto, JobFollowUpsDto, ProductionBoardColumn, VarianceRow, WorkOrderAssigneeDto, WorkOrderDto, WorkOrderStatus } from '@saas/shared';
import { apiFetch } from '../client';

export interface WorkOrderListParams {
  status?: WorkOrderStatus;
  workCenterId?: string;
  salesOrderId?: string;
  dueBefore?: string;
}

export interface CreateWorkOrdersResultDto {
  created: WorkOrderDto[];
  skipped: { salesOrderLineId: string; description: string; reason: string }[];
}

export interface VarianceReportDto {
  rows: VarianceRow[];
  jobs: number;
  from: string | null;
  to: string | null;
}

export const productionEndpoints = {
  board: {
    getColumns: () => apiFetch<ProductionBoardColumn[]>('/production/board/columns'),
    updateColumns: (columns: ProductionBoardColumn[]) =>
      apiFetch<ProductionBoardColumn[]>('/production/board/columns', {
        method: 'PUT',
        body: { columns },
      }),
  },
  jobFollowUps: {
    list: () => apiFetch<JobFollowUpsDto>('/job-follow-ups'),
    /** Sends the day and time as typed; the API reads them in UAE time. */
    edit: (id: string, input: EditJobFollowUpInput) =>
      apiFetch<JobFollowUpDto>(`/job-follow-ups/${id}`, { method: 'PATCH', body: input }),
    skip: (id: string) => apiFetch<JobFollowUpDto>(`/job-follow-ups/${id}/skip`, { method: 'POST' }),
    ask: (id: string) => apiFetch<JobFollowUpDto>(`/job-follow-ups/${id}/ask`, { method: 'POST' }),
  },
  workOrders: {
    list: (params: WorkOrderListParams = {}) => apiFetch<WorkOrderDto[]>('/work-orders', { query: params }),
    get: (id: string) => apiFetch<WorkOrderDto>(`/work-orders/${id}`),
    variance: (params: { from?: string; to?: string } = {}) =>
      apiFetch<VarianceReportDto>('/work-orders/variance', { query: params }),
    createFromSalesOrder: (salesOrderId: string, input: { salesOrderLineIds?: string[] | null; dueDate?: string | null }) =>
      apiFetch<CreateWorkOrdersResultDto>(`/sales-orders/${salesOrderId}/work-orders`, {
        method: 'POST',
        body: input,
      }),
    release: (id: string) => apiFetch<WorkOrderDto>(`/work-orders/${id}/release`, { method: 'POST' }),
    complete: (
      id: string,
      qtyCompleted: number | null,
      columnId?: string,
      options: { backflush?: boolean; acceptShortIssue?: boolean; qtyScrapped?: number } = {},
    ) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/complete`, {
        method: 'POST',
        body: { qtyCompleted, ...(columnId ? { columnId } : {}), ...options },
      }),
    cancel: (id: string, reason: string | null) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/cancel`, { method: 'POST', body: { reason } }),
    start: (id: string, operationId: string) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/operations/${operationId}/start`, { method: 'POST' }),
    stop: (id: string, operationId: string) =>
      apiFetch<{ workOrder: WorkOrderDto; capped: boolean }>(`/work-orders/${id}/operations/${operationId}/stop`, {
        method: 'POST',
      }),
    finish: (id: string, operationId: string) =>
      apiFetch<{ workOrder: WorkOrderDto; capped: boolean }>(`/work-orders/${id}/operations/${operationId}/finish`, {
        method: 'POST',
      }),
    logTime: (id: string, operationId: string, minutes: number) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/operations/${operationId}/time`, {
        method: 'POST',
        body: { minutes },
      }),
    issue: (id: string, workOrderMaterialId: string, qty: number) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/materials`, {
        method: 'POST',
        body: { workOrderMaterialId, qty },
      }),
    assignees: () => apiFetch<WorkOrderAssigneeDto[]>('/work-orders/assignees'),
    assign: (id: string, input: AssignWorkOrderPayload) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/assignee`, { method: 'PATCH', body: input }),
    updateColumn: (id: string, columnId: string) =>
      apiFetch<WorkOrderDto>(`/work-orders/${id}/column`, {
        method: 'PATCH',
        body: { columnId },
      }),
  },
};

export const productionKeys = {
  boardColumns: () => ['production-board-columns'] as const,
  jobFollowUps: ['job-follow-ups'] as const,
  workOrders: (params: WorkOrderListParams = {}) => ['work-orders', params] as const,
  workOrder: (id: string) => ['work-orders', id] as const,
  workOrderAssignees: ['work-order-assignees'] as const,
  workOrderVariance: (params: { from?: string; to?: string } = {}) => ['work-orders', 'variance', params] as const,
};
