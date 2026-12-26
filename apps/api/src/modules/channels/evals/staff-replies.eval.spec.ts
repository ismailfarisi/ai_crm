import type { AiService } from '../../ai/ai.service';
import { generateChecked } from '../../ai/generate-checked';
import { replyRequest } from '../services/job-follow-up.ai';
import {
  ASKED,
  judgeReply,
  NOW,
  REPLY_CASES,
  type ReplyCase,
} from './fixtures/staff-replies.cases';
import { isLiveEval, liveAiService } from './replay-ai';

/**
 * Does the AI understand what staff write back about their jobs?
 *
 * Only a live run answers that, so nothing here is replayed. Run it after
 * changing the prompt or the model:
 *
 *   EVAL_LIVE=true EVAL_OPENROUTER_API_KEY=… EVAL_TRIALS=3 \
 *     pnpm --filter api test:evals staff-replies
 */
const trials = Number(process.env.EVAL_TRIALS ?? 1);
const only = process.env.EVAL_SET;

(isLiveEval() ? describe : describe.skip)('eval: staff replies', () => {
  const run = async (c: ReplyCase, ai: AiService) => {
    const { options, check } = replyRequest(ASKED[c.asked], c.say, NOW);
    const at = Date.now();
    try {
      const { data, corrected } = await generateChecked(
        ai,
        'eval',
        options,
        { organizationId: 'eval' },
        check,
      );
      return { c, corrected, ms: Date.now() - at, wrong: judgeReply(c, data) };
    } catch (err) {
      const wrong = [`failed: ${(err as Error).message}`];
      return { c, corrected: true, ms: Date.now() - at, wrong };
    }
  };

  it('reads them', async () => {
    const live = liveAiService();
    let cost = 0;
    const ai = {
      generateStructured: async (
        ...args: Parameters<AiService['generateStructured']>
      ) => {
        const result = await live.generateStructured(...args);
        cost += (result.usage as { costUsd?: number }).costUsd ?? 0;
        return result;
      },
    } as unknown as AiService;
    const queue = REPLY_CASES.filter(
      (c) => !only || (c.set ?? 'tuned') === only,
    ).flatMap((c) => Array.from({ length: trials }, () => c));
    const results: Array<Awaited<ReturnType<typeof run>>> = [];
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        for (let c = queue.pop(); c; c = queue.pop())
          results.push(await run(c, ai));
      }),
    );
    const ms = results.map((r) => r.ms).sort((a, b) => a - b);
    const right = results.filter((r) => !r.wrong.length).length;
    const misses = results
      .filter((r) => r.wrong.length)
      .map((r) => `  ${r.c.asked}: ${r.c.say} -> ${r.wrong.join('; ')}`)
      .sort();
    console.log(
      `Read correctly: ${right}/${results.length} (${((right / results.length) * 100).toFixed(1)}%), sent back once: ${results.filter((r) => r.corrected).length}, median ${ms[ms.length >> 1]}ms, 95% under ${ms[Math.floor(ms.length * 0.95)]}ms, $${cost.toFixed(4)}\n${misses.join('\n')}`,
    );
    expect(right / results.length).toBeGreaterThan(0.9);
  }, 600_000);
});
