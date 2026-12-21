import { Controller, Get, Header, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import {
  PERMISSIONS,
  type AiControlReport,
  type AiReportPeriod,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodQuery } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';

const querySchema = z
  .object({ period: z.enum(['month', '7d', '30d']).default('month') })
  .strict();

export function reportStart(period: AiReportPeriod, now: Date) {
  return period === 'month'
    ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    : new Date(now.getTime() - (period === '7d' ? 7 : 30) * 86400000);
}

@Controller('ai')
export class AiControlController {
  constructor(private readonly db: DataSource) {}

  @Get('control')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(PERMISSIONS.AI_MANAGE)
  async report(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(querySchema)) query: z.infer<typeof querySchema>,
  ): Promise<AiControlReport> {
    const end = new Date();
    const start = reportStart(query.period, end);
    const args = [user.organizationId, start, end];
    // Compute percentiles across individual logged attempts, never averages of feature percentiles.
    const rows = await this.db.query<AiControlReport['breakdown']>(
      `
 SELECT feature,provider,model,count(*)::int AS calls,
 (count(*) FILTER (WHERE NOT success))::int AS failed,
 coalesce(sum("estimatedCostUsd"),0)::float8 AS "estimatedUsd",
 coalesce(sum("inputTokens"),0)::float8 AS "inputTokens",
 coalesce(sum("outputTokens"),0)::float8 AS "outputTokens",
 coalesce(sum("cacheReadInputTokens"),0)::float8 AS "cachedTokens",
 percentile_disc(0.95) WITHIN GROUP (ORDER BY "durationMs") AS "p95Ms"
 FROM ai_usage_logs WHERE "organizationId"=$1 AND "createdAt">=$2 AND "createdAt"<$3
 GROUP BY GROUPING SETS ((),(feature,provider,model))
 ORDER BY grouping(feature) DESC,"estimatedUsd" DESC,calls DESC,feature,provider,model`,
      args,
    );
    const [summary, ...breakdown] = rows;
    const {
      calls,
      failed,
      estimatedUsd,
      inputTokens,
      outputTokens,
      cachedTokens,
      p95Ms,
    } = summary;
    const totals = {
      calls,
      failed,
      estimatedUsd,
      inputTokens,
      outputTokens,
      cachedTokens,
      p95Ms,
    };
    let quotes: AiControlReport['quotes'] = null;
    if (user.permissions.includes(PERMISSIONS.QUOTE_READ)) {
      // Queue is live. Corrections reflect retained staff selections in the window,
      // including edits to older quotes. Never return prices, actors or prompts.
      const [result] = await this.db.query<
        NonNullable<AiControlReport['quotes']>[]
      >(
        `
 WITH active AS (
 SELECT id,quote_number,updated_at,status,ai_corrections FROM quotes
 WHERE tenant_id=$1 AND "createdBy"='AI' AND superseded_at IS NULL
 ), pending AS (
 SELECT id,quote_number AS reference,updated_at AS "updatedAt" FROM active
 WHERE status='AWAITING_APPROVAL' ORDER BY updated_at,id LIMIT 5
 ), edits AS (
 SELECT id,quote_number AS reference,e->>'field' AS field,(e->>'recordedAt')::timestamptz AS "recordedAt"
 FROM active CROSS JOIN LATERAL jsonb_array_elements(ai_corrections) e
 WHERE (e->>'recordedAt')::timestamptz >= $2 AND (e->>'recordedAt')::timestamptz < $3
 ), recent AS (
 SELECT * FROM edits ORDER BY "recordedAt" DESC,id,field LIMIT 5
 )
 SELECT (SELECT count(*)::int FROM active WHERE status='DRAFT') AS drafts,
 (SELECT count(*)::int FROM active WHERE status='AWAITING_APPROVAL') AS pending,
 coalesce((SELECT jsonb_agg(pending ORDER BY "updatedAt",id) FROM pending),'[]') AS queue,
 jsonb_build_object('quantity',count(*) FILTER (WHERE field='quantity'),
 'unitPrice',count(*) FILTER (WHERE field='unitPrice'),
 'discount',count(*) FILTER (WHERE field='discount')) AS corrections,
 coalesce((SELECT jsonb_agg(recent ORDER BY "recordedAt" DESC,id,field) FROM recent),'[]') AS recent
 FROM edits`,
        args,
      );
      quotes = result;
    }
    return {
      start: start.toISOString(),
      end: end.toISOString(),
      totals,
      breakdown,
      quotes,
    };
  }
}
