# AI evaluation-driven development

Start with the staff quote workflow (the real ChannelCommandService, SkillRouterService,
QuoteCreateSkill, and SkillRegistry). The provider and persistence layers are substituted
with scripted answers and in-memory fakes; the catalog result is a synthetic known price.
No real customer messages, database writes, quotes, payments or emails are used.

## Run locally

```sh
pnpm --filter @saas/shared build
pnpm --filter api test:evals --runInBand
```

CI includes the same replay suite as ordinary Jest tests. It gates deterministic
regressions, not model accuracy. Its artifact is quote-evals-replay.

For a measured provider run, configure a test-only Anthropic API key (never commit it):

```sh
EVAL_LIVE=true EVAL_TRIALS=2 EVAL_REPORT_PATH=test-results/ai-evals/quote-workflow.json \
  pnpm --filter api test:evals --runInBand
```

Set EVAL_ANTHROPIC_API_KEY securely in the environment first. EVAL_MODEL optionally
selects the model; otherwise the existing provider default is used. EVAL_TRIALS is
bounded from 1 to 5. The provider sees only synthetic scenarios. Live runs incur
provider costs. The GitHub scheduled workflow runs two trials per quote case when
the repository secret is configured, records results in a job summary, and uploads
a JSON result artifact. A missing key is explicitly reported as skipped; it never
silently falls back to replay.

## What success means

Twenty fixed cases cover stated prices, quantities, currencies, multi-line quotes,
missing information, invalid quantities/prices, multi-turn clarification, approval,
cancellation, duplicate confirmation, permission checks and synthetic catalog
costing. A trial passes only if all expected states, quote data, approval boundary,
applicable privacy checks, writes and audit provenance agree. Prices are graded in
code rather than by an LLM. The first failing check identifies the earliest observed
failure. Live evaluation reports drift instead of blocking deployment; existing
routing/refusal/extraction suites remain in place.

- Trial success rate: passing trials divided by all trials.
- All-trials pass rate (pass^k): cases passing every repeat divided by all cases, not
  the chance of getting at least one good response.
- Per-category scores, provider model IDs, latency and input/output tokens help
  isolate changes. Replay tokens are zero and replay duration is not model latency.
- Use JSON artifacts to compare runs on the same dataset version/model/trial count.
  Do not conflate replay scores with live scores; do not extrapolate these synthetic
  cases into a production SLA.

## Improvement loop

1. Add a sanitized synthetic regression case reproducing a real failure — no customer
   PII, sensitive commercial records, or credentials.
2. Specify the expected state and values independently of the model's answer.
3. Run replay locally; run live on the previous and candidate versions under the
   same model and settings.
4. Inspect first failing checks and category scores, then adjust prompt, schema,
   retrieval or domain logic; rerun the benchmark and compare artifacts.
5. Keep deterministic safety checks and the human confirmation boundary intact.

The current suite does not benchmark actual tenant data retrieval, costing engine
accuracy against production catalogs, the Temporal ReAct assistant, or production
latency. Those need separate fixtures and validated expected states. The existing
RFQ costing/service and agent workflow tests cover lower-level behavior.
