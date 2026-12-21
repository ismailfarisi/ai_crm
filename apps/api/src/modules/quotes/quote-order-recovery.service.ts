import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { Quote } from './entities/quote.entity';
import { QuotesService } from './quotes.service';

interface Claim {
  id: string;
  tenant_id: string;
  order_retry_count: number;
}

@Injectable()
export class QuoteOrderRecoveryService {
  private readonly logger = new Logger(QuoteOrderRecoveryService.name);

  constructor(
    @InjectRepository(Quote) private readonly quotes: Repository<Quote>,
    private readonly orders: QuotesService,
    private readonly context: TenantContextService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'quote-order-recovery',
    waitForCompletion: true,
  })
  async recover(): Promise<void> {
    // Claim a bounded batch across replicas. Advancing the deadline before
    // processing means even a crashed worker will be retried, at most 1h later.
    const claims: Claim[] = await this.context.runAsSystem(() =>
      this.quotes.query(`
        WITH due AS (
          SELECT id FROM quotes
          WHERE order_retry_at <= now() AND accepted_at IS NOT NULL
            AND status = 'APPROVED' AND superseded_at IS NULL
          ORDER BY order_retry_at, id
          LIMIT 25 FOR UPDATE SKIP LOCKED
        ), claimed AS (
          UPDATE quotes AS q
          SET order_retry_at = now() + interval '1 minute' *
                least(60, 2 ^ least(q.order_retry_count + 1, 6)),
              order_retry_count = q.order_retry_count + 1
          FROM due WHERE q.id = due.id
          RETURNING q.id, q.tenant_id, q.order_retry_count
        ) SELECT * FROM claimed
      `),
    );
    for (const claim of claims) {
      try {
        await this.context.runWithTenant(claim.tenant_id, () =>
          this.orders.provisionAcceptedQuote(claim.tenant_id, claim.id),
        );
      } catch {
        this.logger.error(
          `Order recovery failed for tenant ${claim.tenant_id}, quote ${claim.id}, retry ${claim.order_retry_count}. Check provisioning before replay.`,
        );
      }
    }
  }
}
