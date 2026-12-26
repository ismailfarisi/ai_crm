import { DEFAULT_WORK_WEEK } from '@saas/shared';
import type { AiService } from '../../ai/ai.service';
import {
  AnswerProblem,
  generateChecked,
  retryIncomplete,
} from '../../ai/generate-checked';
import {
  AiIncompleteAnswerError,
  AiProviderError,
} from '../../ai/interfaces/ai-provider.interface';
import { ASKED, NOW } from '../evals/fixtures/staff-replies.cases';
import {
  askWithinHours,
  planRequest,
  replyRequest,
  type PlanJob,
} from './job-follow-up.ai';

const entry = (over: object = {}) => ({
  job: 'WO-2026-0101',
  quote: 'friday',
  finishDay: null,
  health: 'ON_TRACK',
  alreadyHappened: 'NOTHING',
  progressPct: null,
  summary: 'Fine.',
  ...over,
});
const answer = (over: object = {}, inEnglish = 'Fine.') => ({
  inEnglish,
  answersQuestion: true,
  jobs: [entry(over)],
});

describe('reading a reply', () => {
  const { check, options } = replyRequest(ASKED.one, 'Friday!', NOW);

  it('gives the model days, not sums', () => {
    const prompt = String(options.messages[0].content);
    expect(prompt).toContain('Sunday 2026-12-27 (today)');
    expect(prompt).toContain('"due": "Monday 2026-12-28 (tomorrow)"');
  });

  it.each([
    ['an unknown job', { job: 'WO-9' }, 'Fine.', 'job must be one of'],
    ['a made-up quote', { quote: 'monday' }, 'Fine.', 'not in their message'],
    [
      'a day gone by',
      { finishDay: '2026-12-25' },
      'Fine.',
      'from the calendar',
    ],
    ['a day left out', {}, 'On Friday.', 'mention "Friday"'],
    [
      'a step nobody called finished',
      { alreadyHappened: 'FINISHED' },
      'On its way.',
      'cannot be FINISHED',
    ],
  ])('sends back %s', (_name, over, inEnglish, problem) => {
    expect(() => check(answer(over, inEnglish), false)).toThrow(problem);
  });

  it('settles in code what follows from the facts', () => {
    expect(check(answer({ job: '1', finishDay: '2027-01-01' }), false)).toEqual(
      [
        expect.objectContaining({
          job: 'WO-2026-0101',
          health: 'AT_RISK', // after its due day
          expectedFinish: '2027-01-01',
        }),
      ],
    );
    // The step already runs, and assembly is still to come.
    expect(
      check(answer({ alreadyHappened: 'STARTED', health: 'DONE' }), false),
    ).toEqual([
      expect.objectContaining({ boardAction: 'NONE', health: 'ON_TRACK' }),
    ]);
  });

  it.each([
    ['Friday.', '2027-01-01'],
    ['Sunday.', '2026-12-27'],
    ['By tonight.', '2026-12-27'],
    ['After two days.', '2026-12-29'],
    ['In 3 days.', '2026-12-30'],
    ['It cannot be ready by tomorrow.', null],
  ])('on the last try works out the day in "%s"', (inEnglish, day) => {
    expect(check(answer({}, inEnglish), true)[0].expectedFinish).toBe(day);
  });

  it('on the last try keeps the part that is sound', () => {
    const data = answer({ alreadyHappened: 'FINISHED' }, 'On its way.');
    data.jobs.push(entry({ job: 'WO-9' }));
    expect(check(data, true)).toEqual([
      expect.objectContaining({ job: 'WO-2026-0101', boardAction: 'NONE' }),
    ]);
  });
});

describe('planning', () => {
  const job: PlanJob = {
    job: 'WO-1',
    description: 'Boxes',
    quantity: 5,
    due: '2026-12-27',
    likelyFinish: null,
    likelyLate: false,
    person: null,
    steps: [
      {
        name: 'Cutting',
        status: 'RUNNING',
        estimatedMinutes: 60,
        usualPace: 2,
        minutesSpent: 150,
      },
    ],
    earlier: [],
  };
  const { check, options } = planRequest([job], DEFAULT_WORK_WEEK, NOW);
  const plan = (over: object) => ({
    plans: [
      {
        job: 'WO-1',
        reason: 'r',
        ask: true,
        hoursFromNow: 9,
        question: 'Is it cut?',
        ...over,
      },
    ],
  });

  it('works the times out first', () => {
    expect(String(options.messages[0].content)).toContain(
      '150 of about 120 minutes used, 30 minutes over its usual time',
    );
  });

  it('asks when a running step should be finished, the day before it is due', () => {
    const tomorrow = { ...job, due: '2026-12-28' };
    const steps = [{ ...job.steps[0], minutesSpent: 0 }]; // 2 hours left
    expect(askWithinHours({ ...tomorrow, steps }, NOW)).toBe(4);
    expect(askWithinHours(tomorrow, NOW)).toBe(2); // over its time already
    expect(askWithinHours({ ...job, due: '2026-12-30' }, NOW)).toBeNull();
  });

  it('does not let a job due today wait', () => {
    expect(() => check(plan({}), false)).toThrow(
      'must be asked within 4 hours',
    );
    expect(check(plan({}), true).plans[0].hoursFromNow).toBe(4);
    expect(() => check({ plans: [] }, false)).toThrow('has no plan');
    expect(() =>
      check(plan({ hoursFromNow: 0, question: 'Is WO-1 cut?' }), false),
    ).toThrow('job number in the question');
  });
});

describe('generateChecked', () => {
  const options = {
    messages: [{ role: 'user' as const, content: 'q' }],
    jsonSchema: {},
    schemaName: 's',
    maxTokens: 10,
    effort: 'none' as const,
  };
  const run = (generateStructured: jest.Mock, check: (d: unknown) => unknown) =>
    generateChecked(
      { generateStructured } as unknown as AiService,
      'f',
      options,
      { organizationId: 'o' },
      check,
    );
  const says = (data: unknown) => ({ data, model: 'm' });
  const onlyTwo = (d: unknown) => {
    if (d !== 2) throw new AnswerProblem('must be 2');
    return d;
  };

  it('sends a refused answer back once, with the reason', async () => {
    const ai = jest
      .fn()
      .mockResolvedValueOnce(says(1))
      .mockResolvedValueOnce(says(2));
    expect(await run(ai, onlyTwo)).toEqual({
      data: 2,
      model: 'm',
      corrected: true,
    });
    expect(ai.mock.calls[1][1]).toMatchObject({
      effort: 'low',
      messages: [
        { content: 'q' },
        { role: 'assistant', content: '1' },
        { content: expect.stringContaining('must be 2') },
      ],
    });
    ai.mockReset().mockResolvedValue(says(1));
    await expect(run(ai, onlyTwo)).rejects.toThrow('must be 2');
    expect(ai).toHaveBeenCalledTimes(2);
  });

  it('asks again without thinking after a cut-off answer only', async () => {
    const call = jest
      .fn()
      .mockRejectedValueOnce(new AiIncompleteAnswerError('cut off'))
      .mockResolvedValueOnce(2);
    const asked = { ...options, effort: 'low' as const };
    expect(await retryIncomplete(asked, call)).toBe(2);
    expect(call.mock.lastCall[0]).toMatchObject({ effort: 'none' });
    call.mockReset().mockRejectedValue(new AiProviderError('busy', true, 503));
    await expect(retryIncomplete(asked, call)).rejects.toThrow('busy');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
