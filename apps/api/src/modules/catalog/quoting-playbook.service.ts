import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import {
  DEFAULT_COSTING_POLICY,
  kindForTemplateKey,
  resolveQuotingPlaybook,
  type PriceBenchmark,
  type QuotingPlaybook,
  type UpdateQuotingPlaybookPayload,
} from '@saas/shared';
import { CostingPolicy } from './entities/costing-policy.entity';
import { ProductTemplate } from './entities/product-template.entity';
import { Quote, QuoteStatus } from '../quotes/entities/quote.entity';

/** How far back an approved quote still counts as a price the market has seen. */
const BENCHMARK_LOOKBACK_DAYS = 365;

/**
 * A shop's own way of quoting: rules, past prices, reply terms, bought-in
 * parts and inbox addresses. Stored on the costing policy row.
 */
@Injectable()
export class QuotingPlaybookService {
  constructor(
    @InjectRepository(CostingPolicy)
    private readonly policies: Repository<CostingPolicy>,
    @InjectRepository(Quote)
    private readonly quotes: Repository<Quote>,
    @InjectRepository(ProductTemplate)
    private readonly templates: Repository<ProductTemplate>,
  ) {}

  async get(tenantId: string): Promise<QuotingPlaybook> {
    const row = await this.policies.findOne({ where: { tenantId } });
    return resolveQuotingPlaybook(row?.quotingPlaybook ?? null);
  }

  /** Each section given replaces that section whole; the rest stay as they are. */
  async update(
    tenantId: string,
    patch: UpdateQuotingPlaybookPayload,
  ): Promise<QuotingPlaybook> {
    const row =
      (await this.policies.findOne({ where: { tenantId } })) ??
      this.policies.create({ tenantId, ...DEFAULT_COSTING_POLICY });
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    row.quotingPlaybook = { ...(row.quotingPlaybook ?? {}), ...defined };
    const saved = await this.policies.save(row);
    return resolveQuotingPlaybook(saved.quotingPlaybook);
  }

  /**
   * Every price to check a new one against: past quotes the shop entered,
   * plus each templated line on a quote approved in the last year.
   */
  async benchmarks(
    tenantId: string,
    playbook?: QuotingPlaybook,
    now: Date = new Date(),
  ): Promise<PriceBenchmark[]> {
    const stored = (playbook ?? (await this.get(tenantId))).benchmarks;
    const since = new Date(
      now.getTime() - BENCHMARK_LOOKBACK_DAYS * 86_400_000,
    );
    const approved = await this.quotes.find({
      where: {
        tenantId,
        status: QuoteStatus.APPROVED,
        updatedAt: MoreThanOrEqual(since),
      },
      order: { updatedAt: 'DESC' },
      take: 200,
    });

    const templateIds = [
      ...new Set(
        approved.flatMap((q) =>
          (q.items ?? [])
            .map((i) => i.templateId)
            .filter((id): id is string => !!id),
        ),
      ),
    ];
    if (!templateIds.length) return stored;
    const templates = await this.templates.find({
      where: { tenantId, id: In(templateIds) },
    });
    const keyById = new Map(templates.map((t) => [t.id, t.templateKey]));
    const starterKey = (key: string | undefined) => key?.replace(/-\d+$/, '');

    const fromQuotes: PriceBenchmark[] = [];
    for (const quote of approved) {
      for (const [index, item] of (quote.items ?? []).entries()) {
        const kind = kindForTemplateKey(
          starterKey(keyById.get(item.templateId ?? '')),
        );
        const quantity = Number(item.quantity);
        const unitPrice =
          Number(item.unitPrice) * (1 - (Number(item.discount) || 0) / 100);
        if (!kind || !(quantity > 0) || !(unitPrice > 0)) continue;
        fromQuotes.push({
          id: `quote-${quote.id}-${index}`,
          label: item.description || 'Quoted line',
          kind,
          customer: quote.customerName || null,
          date: quote.updatedAt.toISOString().slice(0, 7),
          currency: quote.currency,
          points: [{ quantity, unitPrice }],
          comparable: true,
          source: `Quote ${quote.quoteNumber ?? quote.id}`,
        });
      }
    }
    return [...stored, ...fromQuotes];
  }
}
