import {
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  COMPANY_SUSPENDED,
  isSuspended,
} from '@/modules/organizations/suspension';
import { retryIncomplete } from './generate-checked';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AiBudgetStatusDto } from '@saas/shared';
import { AiProviderType } from './entities/ai-config.entity';
import { transcribeOpus, voiceSeconds, VOICE_MODEL, VOICE_USD_PER_MINUTE } from './providers/voice-transcription';
import { getAiProvider } from './ai-provider.factory';
import {
  DEFAULT_PRICING,
  pricingFor,
  refreshOpenRouterCatalog,
} from './providers/model-catalog';
import {
  AiGenerateOptions,
  AiGenerateResult,
  AiProvider,
  AiStructuredOptions,
  AiStructuredResult,
  AiToolOptions,
  AiToolResult,
  AiUsage,
  AiNotConfiguredException,
} from './interfaces/ai-provider.interface';
import { AiUsageLog } from './entities/ai-usage-log.entity';
import { AiBudget } from './entities/ai-budget.entity';
import { AiBudgetExceededException } from './exceptions/ai-budget-exceeded.exception';
import { UpsertAiBudgetDto } from './dto/upsert-ai-budget.dto';
import { AiConfigService } from './services/ai-config.service';
import { RedisBudgetGuardService } from './services/redis-budget-guard.service';

export interface AiActor {
  organizationId: string;
  userId?: string;
}

/** Cache reads and writes, relative to the model's input rate, when no rate is listed. */
const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_MULTIPLIER = 1.25;

const unpriced = new Set<string>();

export function estimateCostUsd(model: string, usage: AiUsage): number {
  if (model === VOICE_MODEL && usage.audioSeconds !== undefined) {
    return usage.audioSeconds * VOICE_USD_PER_MINUTE / 60;
  }
  // The provider's own figure, where it gives one, is the bill itself.
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd)) {
    return usage.costUsd;
  }
  const listed = pricingFor(model);
  if (!listed && !unpriced.has(model)) {
    unpriced.add(model);
    new Logger('AiCost').warn(
      `No price is known for model "${model}"; counting it at the default rate`,
    );
  }
  const pricing = listed ?? DEFAULT_PRICING;
  const cacheRead = pricing.cacheRead ?? pricing.input * CACHE_READ_MULTIPLIER;
  const cacheWrite = pricing.cacheWrite ?? pricing.input * CACHE_WRITE_MULTIPLIER;
  return (
    (usage.inputTokens * pricing.input +
      (usage.cacheReadInputTokens ?? 0) * cacheRead +
      (usage.cacheCreationInputTokens ?? 0) * cacheWrite +
      usage.outputTokens * pricing.output) /
    1_000_000
  );
}

/** A page's extracted text plus its image, generously — reservation should overshoot, not under. */
const PDF_TOKENS_PER_PAGE = 4096;

/**
 * Pages in a base64 PDF, by counting page objects. Crude, but only feeds the
 * budget reservation, which reconciliation corrects to the real usage; a file
 * it cannot read counts as one page.
 */
export function estimatePdfPages(base64: string): number {
  const text = Buffer.from(base64, 'base64').toString('latin1');
  const pages = text.match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
  return Math.max(1, pages);
}

/** What budget reservation needs to know about any kind of call. */
type BudgetedOptions = AiGenerateOptions & {
  audioSeconds?: number;
  jsonSchema?: Record<string, unknown>;
  tools?: AiToolOptions['tools'];
};

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly aiConfigService: AiConfigService,
    @InjectRepository(AiUsageLog)
    private readonly usageLogRepo: Repository<AiUsageLog>,
    @InjectRepository(AiBudget)
    private readonly budgetRepo: Repository<AiBudget>,
    @Optional()
    private readonly redisBudgetGuard?: RedisBudgetGuardService,
  ) {}

  async isConfigured(organizationId: string): Promise<boolean> {
    try {
      await this.aiConfigService.resolveProviderConfig(organizationId);
      return true;
    } catch (err) {
      if (err instanceof AiNotConfiguredException) return false;
      throw err;
    }
  }

  async transcribeVoice(bytes: Buffer, actor: AiActor): Promise<string> {
    const audioSeconds = voiceSeconds(bytes);
    const result = await this.run(
      'channel.voice.transcription',
      { provider: AiProviderType.OPENAI, model: VOICE_MODEL, messages: [], audioSeconds },
      actor,
      (_provider, key) => {
        if (!key) throw new AiNotConfiguredException();
        return transcribeOpus(bytes, key, audioSeconds);
      },
    );
    return result.text;
  }

  async generateText(
    feature: string,
    options: AiGenerateOptions,
    actor: AiActor,
  ): Promise<AiGenerateResult> {
    return this.run(feature, options, actor, (provider) =>
      provider.generateText(options),
    );
  }

  async generateStructured<T>(
    feature: string,
    options: AiStructuredOptions,
    actor: AiActor,
  ): Promise<AiStructuredResult<T>> {
    return retryIncomplete(options, (attempt) =>
      this.run(feature, attempt, actor, (provider) =>
        provider.generateStructured<T>(attempt),
      ),
    );
  }

  /** One turn of native tool calling; the caller runs the tools and loops. */
  async generateWithTools(
    feature: string,
    options: AiToolOptions,
    actor: AiActor,
  ): Promise<AiToolResult> {
    return this.run(feature, options, actor, (provider) =>
      provider.generateWithTools(options),
    );
  }

  /** Resolves the provider, reserves budget, calls it, then reconciles and logs usage either way. */
  private async run<R extends { usage: AiUsage; model: string }>(
    feature: string,
    options: BudgetedOptions,
    actor: AiActor,
    call: (provider: AiProvider, apiKey?: string) => Promise<R>,
  ): Promise<R> {
    const started = Date.now();
    // Every AI call passes here, whichever process or schedule started it.
    if (await isSuspended(this.usageLogRepo.manager, actor.organizationId)) {
      throw new ForbiddenException(COMPANY_SUSPENDED);
    }
    const providerConfig = await this.aiConfigService.resolveForCall(
      actor.organizationId,
      feature,
      { provider: options.provider, model: options.model },
    );
    const provider = getAiProvider(providerConfig);
    // OpenRouter's own list gives the price of whatever model was picked.
    if (providerConfig.provider === 'openrouter') {
      await refreshOpenRouterCatalog();
    }
    if (!options.fallbackModels?.length && providerConfig.fallbackModels?.length) {
      options.fallbackModels = providerConfig.fallbackModels;
    }
    let reservation:
      | { reservedAmount: number; periodKey: string }
      | undefined;
    let providerCallStarted = false;
    let actualUsage: AiUsage | undefined;
    let actualModel: string | undefined;

    try {
      reservation = await this.reserveBudget(
        actor.organizationId,
        options,
        options.model || providerConfig.model,
        provider.defaultMaxTokens,
      );
      providerCallStarted = true;
      const result = await call(provider, providerConfig.apiKey);
      actualUsage = result.usage;
      actualModel = result.model;
      await this.reconcileBudget(reservation, actor.organizationId, result.model, result.usage);
      reservation = undefined;
      await this.logUsage({
        feature,
        actor,
        providerName: provider.name,
        model: result.model,
        usage: result.usage,
        durationMs: Date.now() - started,
        success: true,
      });
      return result;
    } catch (err) {
      if (!providerCallStarted) {
        await this.releaseBudget(reservation, actor.organizationId);
      }
      await this.logUsage({
        feature,
        actor,
        providerName: provider.name,
        model: actualModel || options.model || 'unknown',
        usage: actualUsage ?? { inputTokens: 0, outputTokens: 0 },
        durationMs: Date.now() - started,
        success: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private async reserveBudget(
    organizationId: string,
    options: BudgetedOptions,
    model: string,
    providerDefaultMaxTokens: number,
  ): Promise<{ reservedAmount: number; periodKey: string } | undefined> {
    const budget = await this.budgetRepo.findOne({ where: { organizationId } });
    if (!budget?.isEnabled) return undefined;
    if (!this.redisBudgetGuard) {
      throw new ServiceUnavailableException(
        'AI budget enforcement is unavailable because Redis is not configured',
      );
    }

    const currentSpendUsd = await this.sumCurrentPeriodSpend(organizationId);
    let inputCharacters =
      (options.system?.length ?? 0) +
      (options.jsonSchema ? JSON.stringify(options.jsonSchema).length : 0) +
      (options.tools ? JSON.stringify(options.tools).length : 0);
    let imageCount = 0;
    let documentPages = 0;
    for (const message of options.messages) {
      if (typeof message.content === 'string') {
        inputCharacters += message.content.length;
        continue;
      }
      for (const block of message.content) {
        if (block.type === 'text') {
          inputCharacters += block.text.length;
        } else if (block.type === 'image') {
          imageCount++;
        } else if (block.type === 'document') {
          // Each PDF page is sent as its text and as an image.
          documentPages += estimatePdfPages(block.data);
        } else if (block.type === 'tool_result') {
          inputCharacters += block.content.length;
        } else {
          inputCharacters += JSON.stringify(block.input).length;
        }
      }
    }
    const inputTokens = Math.max(
      1,
      Math.ceil(inputCharacters / 4) +
        imageCount * 4096 +
        documentPages * PDF_TOKENS_PER_PAGE,
    );
    const outputTokens = Math.max(1, options.maxTokens ?? providerDefaultMaxTokens);
    // Reserved as if nothing were cached, at the rate of the model that will
    // actually run; reconciliation charges the real mix.
    const estimatedCostUsd = estimateCostUsd(model, {
      audioSeconds: options.audioSeconds,
      inputTokens,
      outputTokens,
    });
    const reservation = await this.redisBudgetGuard.checkAndReserve(
      organizationId,
      estimatedCostUsd,
      budget.monthlyBudgetUsd,
      currentSpendUsd,
    );
    if (!reservation.allowed) {
      throw new AiBudgetExceededException(
        organizationId,
        reservation.currentSpendUsd,
        budget.monthlyBudgetUsd,
      );
    }
    return reservation;
  }

  private async reconcileBudget(
    reservation:
      | { reservedAmount: number; periodKey: string }
      | undefined,
    organizationId: string,
    model: string,
    usage: AiUsage,
  ): Promise<void> {
    if (!reservation || !this.redisBudgetGuard) return;
    await this.redisBudgetGuard.reconcile(
      organizationId,
      estimateCostUsd(model, usage),
      reservation.reservedAmount,
      reservation.periodKey,
    );
  }

  private async releaseBudget(
    reservation:
      | { reservedAmount: number; periodKey: string }
      | undefined,
    organizationId: string,
  ): Promise<void> {
    if (!reservation || !this.redisBudgetGuard) return;
    try {
      await this.redisBudgetGuard.reconcile(
        organizationId,
        0,
        reservation.reservedAmount,
        reservation.periodKey,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to release AI budget reservation: ${msg}`);
    }
  }

  async getBudgetStatus(organizationId: string): Promise<AiBudgetStatusDto> {
    const periodStart = this.startOfCurrentMonthUtc();
    const periodEnd = new Date();
    const currentSpendUsd = await this.sumCurrentPeriodSpend(organizationId);
    const budget = await this.budgetRepo.findOne({ where: { organizationId } });

    if (!budget) {
      return {
        budget: null,
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        currentSpendUsd,
        percentage: null,
        isNearLimit: false,
        isOverBudget: false,
        automationAiEmailToCustomers: false,
      };
    }

    const percentage =
      budget.monthlyBudgetUsd > 0
        ? (currentSpendUsd / budget.monthlyBudgetUsd) * 100
        : 0;
    const isOverBudget = currentSpendUsd >= budget.monthlyBudgetUsd;
    const isNearLimit =
      !isOverBudget && percentage >= budget.alertThresholdPercent;

    return {
      budget: {
        organizationId: budget.organizationId,
        monthlyBudgetUsd: budget.monthlyBudgetUsd,
        alertThresholdPercent: budget.alertThresholdPercent,
        isEnabled: budget.isEnabled,
        automationAiEmailToCustomers: budget.automationAiEmailToCustomers,
        createdAt: budget.createdAt.toISOString(),
        updatedAt: budget.updatedAt.toISOString(),
      },
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      currentSpendUsd,
      percentage,
      isNearLimit,
      isOverBudget,
      automationAiEmailToCustomers: budget.automationAiEmailToCustomers,
    };
  }

  async upsertBudget(
    organizationId: string,
    dto: UpsertAiBudgetDto,
  ): Promise<AiBudget> {
    let budget = await this.budgetRepo.findOne({ where: { organizationId } });

    if (budget) {
      budget.monthlyBudgetUsd = dto.monthlyBudgetUsd;
      if (dto.alertThresholdPercent !== undefined) {
        budget.alertThresholdPercent = dto.alertThresholdPercent;
      }
      if (dto.isEnabled !== undefined) {
        budget.isEnabled = dto.isEnabled;
      }
      if (dto.automationAiEmailToCustomers !== undefined) {
        budget.automationAiEmailToCustomers = dto.automationAiEmailToCustomers;
      }
    } else {
      budget = this.budgetRepo.create({
        organizationId,
        monthlyBudgetUsd: dto.monthlyBudgetUsd,
        alertThresholdPercent: dto.alertThresholdPercent ?? 80,
        isEnabled: dto.isEnabled ?? true,
        automationAiEmailToCustomers: dto.automationAiEmailToCustomers ?? false,
      });
    }

    return this.budgetRepo.save(budget);
  }

  async listUsage(organizationId: string, limit = 50): Promise<AiUsageLog[]> {
    return this.usageLogRepo.find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  private async sumCurrentPeriodSpend(organizationId: string): Promise<number> {
    const result = await this.usageLogRepo
      .createQueryBuilder('log')
      .select('COALESCE(SUM(log.estimatedCostUsd), 0)', 'sum')
      .where('log.organizationId = :organizationId', { organizationId })
      .andWhere('log.createdAt >= :periodStart', {
        periodStart: this.startOfCurrentMonthUtc(),
      })
      .getRawOne<{ sum: string }>();
    return Number(result?.sum ?? 0);
  }

  private startOfCurrentMonthUtc(): Date {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  }

  private async logUsage(entry: {
    feature: string;
    actor: AiActor;
    providerName: string;
    model: string;
    usage: AiUsage;
    durationMs: number;
    success: boolean;
    errorMessage?: string;
  }): Promise<void> {
    try {
      const log = this.usageLogRepo.create({
        organizationId: entry.actor.organizationId,
        feature: entry.feature,
        provider: entry.providerName,
        model: entry.model,
        inputTokens: entry.usage.inputTokens,
        outputTokens: entry.usage.outputTokens,
        cacheReadInputTokens: entry.usage.cacheReadInputTokens ?? 0,
        cacheCreationInputTokens: entry.usage.cacheCreationInputTokens ?? 0,
        estimatedCostUsd: estimateCostUsd(entry.model, entry.usage),
        success: entry.success,
        errorMessage: entry.errorMessage ?? null,
        actorUserId: entry.actor.userId ?? null,
        durationMs: entry.durationMs,
      });
      await this.usageLogRepo.save(log);
    } catch (err) {
      // Usage logging must never break the actual AI call/feature.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to write AI usage log: ${msg}`);
    }
  }
}
