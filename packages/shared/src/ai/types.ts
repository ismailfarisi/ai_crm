export interface AiBudgetDto {
  organizationId: string;
  monthlyBudgetUsd: number;
  alertThresholdPercent: number;
  isEnabled: boolean;
  automationAiEmailToCustomers: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertAiBudgetPayload {
  monthlyBudgetUsd: number;
  alertThresholdPercent?: number;
  isEnabled?: boolean;
  automationAiEmailToCustomers?: boolean;
}

/** Derived, read-only — computed on the fly server-side, never persisted as a counter. */
export interface AiBudgetStatusDto {
  /** Null when no AiBudget row exists for the org (unlimited / guard not opted in). */
  budget: AiBudgetDto | null;
  periodStart: string;
  periodEnd: string;
  currentSpendUsd: number;
  /** Null when budget is null (nothing to compare against). */
  percentage: number | null;
  isNearLimit: boolean;
  isOverBudget: boolean;
  /** False when no budget row exists. Automations may email AI-written text to customers only when true. */
  automationAiEmailToCustomers: boolean;
}

export interface AiUsageLogDto {
  id: string;
  organizationId: string;
  feature: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  estimatedCostUsd: number;
  success: boolean;
  errorMessage: string | null;
  actorUserId: string | null;
  durationMs: number | null;
  createdAt: string;
}

export type AiReportPeriod = 'month' | '7d' | '30d';

export interface AiCallMetrics {
  calls: number;
  failed: number;
  estimatedUsd: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  p95Ms: number | null;
}

export interface AiControlReport {
  start: string;
  end: string;
  totals: AiCallMetrics;
  breakdown: (AiCallMetrics & { feature: string; provider: string; model: string })[];
  quotes: {
    drafts: number;
    pending: number;
    queue: { id: string; reference: string; updatedAt: string }[];
    corrections: { quantity: number; unitPrice: number; discount: number };
    recent: { id: string; reference: string; field: 'quantity' | 'unitPrice' | 'discount'; recordedAt: string }[];
  } | null;
}
