/** A score is task success, not a guess at a model's subjective quality. */
export interface Trial {
  caseId: string;
  category: string;
  trial: number;
  passed: boolean;
  firstFailure: string | null;
  failures: string[];
  durationMs: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  models: string[];
}

export function summarizeTrials(trials: Trial[]) {
  const groups = new Map<string, Trial[]>();
  for (const trial of trials) {
    const group = groups.get(trial.caseId) ?? [];
    group.push(trial);
    groups.set(trial.caseId, group);
  }
  const passed = trials.filter((t) => t.passed).length;
  const rate = (n: number, d: number) => (d ? n / d : null);
  const categories = [...new Set(trials.map((t) => t.category))].map(
    (category) => {
      const matching = trials.filter((t) => t.category === category);
      const successes = matching.filter((t) => t.passed).length;
      return {
        category,
        trials: matching.length,
        passed: successes,
        rate: rate(successes, matching.length),
      };
    },
  );
  return {
    trials: trials.length,
    cases: groups.size,
    passed,
    trialSuccessRate: rate(passed, trials.length),
    // Reliability across repeated runs of the *same* case, not pass@k.
    allTrialsPassRate: rate(
      [...groups.values()].filter((group) => group.every((t) => t.passed))
        .length,
      groups.size,
    ),
    categories,
    firstFailures: Object.fromEntries(
      [
        ...new Set(
          trials.flatMap((t) => (t.firstFailure ? [t.firstFailure] : [])),
        ),
      ].map((stage) => [
        stage,
        trials.filter((t) => t.firstFailure === stage).length,
      ]),
    ),
    modelCalls: trials.reduce((n, t) => n + t.modelCalls, 0),
    inputTokens: trials.reduce((n, t) => n + t.inputTokens, 0),
    outputTokens: trials.reduce((n, t) => n + t.outputTokens, 0),
    meanDurationMs: rate(
      trials.reduce((n, t) => n + t.durationMs, 0),
      trials.length,
    ),
  };
}
