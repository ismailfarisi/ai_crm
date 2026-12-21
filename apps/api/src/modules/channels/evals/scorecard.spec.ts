import { summarizeTrials, type Trial } from './scorecard';

const trial = (caseId: string, passed: boolean, repeat: number): Trial => ({
  caseId,
  category: 'pricing',
  trial: repeat,
  passed,
  firstFailure: passed ? null : 'quote-data',
  failures: passed ? [] : ['quote-data'],
  durationMs: 10,
  modelCalls: 2,
  inputTokens: 100,
  outputTokens: 25,
  models: ['synthetic'],
});

describe('evaluation scorecard', () => {
  it('distinguishes trial success from repeat reliability', () => {
    const result = summarizeTrials([
      trial('a', true, 1),
      trial('a', false, 2),
      trial('b', true, 1),
      trial('b', true, 2),
    ]);
    expect(result).toMatchObject({
      cases: 2,
      trials: 4,
      passed: 3,
      trialSuccessRate: 0.75,
      allTrialsPassRate: 0.5,
      firstFailures: { 'quote-data': 1 },
      modelCalls: 8,
      inputTokens: 400,
      outputTokens: 100,
      meanDurationMs: 10,
    });
  });

  it('does not present an empty run as 100% reliable', () => {
    expect(summarizeTrials([])).toMatchObject({
      trialSuccessRate: null,
      allTrialsPassRate: null,
    });
  });
});
