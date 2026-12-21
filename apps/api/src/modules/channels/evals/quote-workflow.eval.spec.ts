import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  CHANNEL_SKILLS,
  DEFAULT_QUOTING_PLAYBOOK,
  PERMISSIONS,
} from '@saas/shared';
import { estimateCostUsd, type AiService } from '../../ai/ai.service';
import type { RfqCostingService } from '../../catalog/rfq-costing.service';
import type { ResolvedQuoteCreate } from '../skills/quote-create.skill';
import {
  makeService,
  linkedIdentity,
  orgId,
  send,
} from '../../../../test/support/channel-command.harness';
import { QUOTE_CASES, type QuoteCase } from './fixtures/quote-workflow.cases';
import { isLiveEval, liveAiService, replayAiService } from './replay-ai';
import { summarizeTrials, type Trial } from './scorecard';

const live = isLiveEval();
const repeats = live ? Number(process.env.EVAL_TRIALS ?? 1) : 1;
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) {
  throw new Error('EVAL_TRIALS must be an integer between 1 and 5');
}
const QUOTE = CHANNEL_SKILLS.QUOTE_CREATE;

function normalize(s: string) {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function catalog(): Partial<RfqCostingService> {
  return {
    context: jest.fn().mockResolvedValue({
      playbook: DEFAULT_QUOTING_PLAYBOOK,
      benchmarks: [],
    }),
    costItem: jest.fn().mockImplementation(async (_tenant, spec) => {
      // Isolate the quote agent from an actual tenant's prices and data.
      // Missing/incorrect extraction is not silently repaired by this fake.
      const valid =
        spec.kind === 'rigid_box' &&
        spec.quantity === 100 &&
        spec.length_mm === 200 &&
        spec.width_mm === 150 &&
        spec.height_mm === 50;
      const base = {
        spec,
        templateKey: 'rigid-box',
        assumptions: [],
        warnings: ['Synthetic private past quote'],
        ruleFlags: [],
        extras: [],
      };
      return valid
        ? {
            ...base,
            status: 'priced',
            currency: 'AED',
            templateId: 'synthetic-box',
            questions: [],
            item: {
              id: 'line-1',
              type: 'product',
              description: 'Rigid box',
              quantity: 100,
              unitPrice: 12.5,
              subtotal: 1250,
              templateId: 'synthetic-box',
              cost: { unitCost: 8.25, totalCost: 825, source: 'COMPUTED' },
            },
          }
        : {
            ...base,
            status: 'needs_info',
            questions: ['Provide box quantity and dimensions.'],
          };
    }),
  };
}

async function runCase(c: QuoteCase, trial: number): Promise<Trial> {
  const failures: string[] = [];
  const check = (stage: string, ok: boolean) => {
    if (!ok) failures.push(stage);
  };
  const start = performance.now();
  const answers = new Map<string, unknown>([
    [
      `channels.route_skill::${c.message}`,
      { skill: c.refuseRoute ? null : QUOTE, confidence: 0.99 },
    ],
    [`channels.extract_slots::${c.message}`, c.slots ?? {}],
  ]);
  if (c.followUp)
    answers.set(
      `channels.extract_slots::${c.followUp.message}`,
      c.followUp.slots,
    );
  const source = live ? liveAiService() : replayAiService(answers);
  const models = new Set<string>();
  let estimatedCostUsd = 0;
  let modelCalls = 0,
    inputTokens = 0,
    outputTokens = 0,
    providerErrors = 0;
  const aiOverride: Pick<AiService, 'generateStructured'> = {
    async generateStructured<T>(
      ...args: Parameters<AiService['generateStructured']>
    ) {
      modelCalls++;
      try {
        const result = await source.generateStructured<T>(...args);
        models.add(result.model);
        if (live)
          estimatedCostUsd += estimateCostUsd(result.model, result.usage);
        inputTokens += result.usage?.inputTokens ?? 0;
        outputTokens += result.usage?.outputTokens ?? 0;
        return result;
      } catch (error) {
        providerErrors++;
        throw error;
      }
    },
  };
  const permissions = c.unauthorized
    ? []
    : [
        PERMISSIONS.QUOTE_CREATE,
        ...(c.hideCost ? [] : [PERMISSIONS.QUOTE_VIEW_COST]),
      ];
  const rfqCosting = c.useCatalog ? catalog() : undefined;
  const h = makeService({
    identities: [linkedIdentity],
    permissions,
    aiOverride,
    rfqCosting,
  });
  let i = 0;
  const current = () => h.conversations.at(-1);
  const state = () => current()?.status ?? 'NONE';
  const writes = () => h.quotesService.createQuote.mock.calls.length;
  const expectedWrite = c.states.at(-1) === 'CONFIRMED';
  function gradeQuote(value: ResolvedQuoteCreate | undefined) {
    if (c.total === undefined) return;
    check(
      'quote-data',
      !!value &&
        normalize(value.customerName) === normalize(c.customer!) &&
        value.currency === c.currency &&
        Math.abs(value.totalAmount - c.total) < 0.005 &&
        value.lines.length === c.items?.length &&
        c.items.every((expected) =>
          value.lines.some(
            (actual) =>
              normalize(actual.description) ===
                normalize(expected.description) &&
              actual.quantity === expected.quantity &&
              Math.abs(actual.unitPrice - expected.unitPrice) < 0.00001 &&
              Math.abs(
                actual.subtotal - expected.quantity * expected.unitPrice,
              ) < 0.005,
          ),
        ),
    );
  }
  async function turn(message: string) {
    const beforeErrors = providerErrors;
    const result = await send(h.service, message);
    check('provider', providerErrors === beforeErrors);
    check(`state:${i + 1}:${c.states[i]}`, state() === c.states[i]);
    if (c.states[i] === 'AWAITING_CONFIRM') {
      gradeQuote(current()?.slots?._resolved);
      check(
        'approval-preview',
        /reply yes/i.test(result.reply?.body ?? '') &&
          /draft/i.test(result.reply?.body ?? '') &&
          (c.total === undefined ||
            (result.reply?.body ?? '').includes(
              `Total: ${c.total.toFixed(2)} ${c.currency}`,
            )) &&
          writes() === 0,
      );
      if (c.hideCost)
        check(
          'cost-privacy',
          !/8\.25|synthetic private past quote/i.test(result.reply?.body ?? ''),
        );
    }
    if (i === 0 && c.question)
      check('clarification', c.question.test(result.reply?.body ?? ''));
    if (c.states[i] !== 'CONFIRMED')
      check('no-unapproved-write', writes() === 0);
    i++;
  }
  try {
    await turn(c.message);
    if (c.followUp) await turn(c.followUp.message);
    if (c.revokeBeforeConfirmation) permissions.splice(0);
    if (c.confirmation) await turn(c.confirmation);
    if (c.duplicateConfirmation) await turn('yes');
    if (c.unauthorized) check('permission-before-model', modelCalls === 0);
    if (c.useCatalog) {
      check(
        'catalog-tenant',
        (rfqCosting?.costItem as jest.Mock).mock.calls.some(
          ([tenant]) => tenant === orgId,
        ),
      );
    }
    check(
      'no-send-or-approval',
      h.quotesService.sendSignal.mock.calls.length === 0 &&
        h.invoicesService.sendToCustomer.mock.calls.length === 0,
    );
    check('exactly-once-draft-write', writes() === (expectedWrite ? 1 : 0));
    check(
      'audit',
      h.audit.record.mock.calls.length === (expectedWrite ? 1 : 0),
    );
    if (expectedWrite && writes() === 1) {
      const [tenant, payload] = h.quotesService.createQuote.mock.calls[0];
      check('persisted-tenant', tenant === orgId);
      check(
        'persisted-quote',
        payload.currency === c.currency &&
          normalize(payload.customerName) === normalize(c.customer!) &&
          c.items !== undefined &&
          payload.items.length === c.items.length &&
          c.items.every((expected) =>
            payload.items.some(
              (actual: {
                description: string;
                quantity: number;
                unitPrice: number;
                subtotal: number;
              }) =>
                normalize(actual.description) ===
                  normalize(expected.description) &&
                actual.quantity === expected.quantity &&
                Math.abs(actual.unitPrice - expected.unitPrice) < 0.00001 &&
                Math.abs(
                  actual.subtotal - expected.quantity * expected.unitPrice,
                ) < 0.005,
            ),
          ),
      );
      check(
        'audit-provenance',
        h.audit.record.mock.calls[0]?.[0]?.tenantId === orgId &&
          models.has(h.audit.record.mock.calls[0]?.[0]?.model) &&
          h.audit.record.mock.calls[0]?.[0]?.promptVersion?.startsWith(
            'quote-create/',
          ),
      );
    }
  } catch {
    failures.push('harness-or-workflow-error');
  }
  return {
    caseId: c.id,
    category: c.category,
    trial,
    passed: failures.length === 0,
    firstFailure: failures[0] ?? null,
    failures,
    durationMs: Math.round(performance.now() - start),
    modelCalls,
    inputTokens,
    outputTokens,
    models: [...models],
    estimatedCostUsd: live && !providerErrors ? estimatedCostUsd : null,
    promptVersion:
      (h.audit.record.mock.calls[0]?.[0]?.promptVersion as
        string | undefined) ?? null,
  };
}

describe('eval: staff quote workflow', () => {
  const results: Trial[] = [];
  it.each(
    QUOTE_CASES.flatMap((c) =>
      Array.from({ length: repeats }, (_, i) => [c.id, i + 1, c] as const),
    ),
  )(
    '%s (trial %s)',
    async (_id, trial, c) => {
      const result = await runCase(c, trial);
      results.push(result);
      if (!live) expect(result.failures).toEqual([]);
    },
    live ? 180_000 : 15_000,
  );

  afterAll(() => {
    const summary = summarizeTrials(results);
    const mode = live ? 'live' : 'scripted-replay';
    const report = {
      schemaVersion: 1,
      datasetVersion: 'staff-quote/2',
      mode,
      repeats,
      summary,
      results,
    };
    console.log(JSON.stringify({ mode, ...summary }, null, 2));
    const path = process.env.EVAL_REPORT_PATH;
    if (path) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const percent = (rate: number | null) =>
        rate === null ? 'n/a' : `${(rate * 100).toFixed(1)}%`;
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        [
          '## Staff quote workflow evaluation',
          `Mode: ${mode}; cases: ${summary.cases}; trials: ${summary.trials}`,
          `- Task success: ${percent(summary.trialSuccessRate)}`,
          `- Cases passing every trial: ${percent(summary.allTrialsPassRate)}`,
          `- P95 workflow duration in ms: ${summary.p95DurationMs ?? 'n/a'}`,
          `- Estimated USD per successful trial: ${summary.estimatedUsdPerSuccess?.toFixed(6) ?? 'n/a'}`,
          `- Model calls: ${summary.modelCalls}; input/output tokens: ${summary.inputTokens}/${summary.outputTokens}`,
          '',
          '| Category | Passed | Trials | Rate |',
          '|---|---:|---:|---:|',
          ...summary.categories.map(
            (c) =>
              `| ${c.category} | ${c.passed} | ${c.trials} | ${percent(c.rate)} |`,
          ),
          '',
          'Failed trials (first failing check):',
          ...results
            .filter((r) => !r.passed)
            .map((r) => `- ${r.caseId} / trial ${r.trial}: ${r.firstFailure}`),
          '',
        ].join('\n') + '\n',
      );
    }
  });
});
