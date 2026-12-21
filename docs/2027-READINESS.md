# 2027 readiness plan

Focus the first pilot on packaging manufacturers. Keep the modular monolith and use the existing costing engine, permissions and approval workflow. Each row below is a proposed delivery milestone. Advance when its checks pass.

| Priority | Work | Evidence required |
| --- | --- | --- |
| P0 · Integrity | Preserve omitted contact fields, protect quote quantities and currencies, restore email redirects and run web tests in the root suite. | Regression tests pass locally. Require a green CI test job before merge. |
| P0 · Recovery | Make quote acceptance recoverable. Save the retry deadline in the acceptance update. Use tenant and quote IDs for idempotency. Retry transient failures with backoff and expose failed jobs to authorized staff. | Simulate a crash after acceptance, concurrent retries and an invoice failure in PostgreSQL. Verify one order and at most one intended invoice, correct tenant, visible failure and safe replay. Reconcile existing gaps in read-only mode before repair. |
| P0 · Release | Gate production on checks for the exact commit. Add a staging smoke test for quote, approval, acceptance and order creation. Check worker readiness and rehearse rollback. | A failed test blocks deployment. A stopped worker triggers an alert. Demonstrate restore and rollback in staging. |
| P0 · Data boundaries | Keep channel identifiers separate from verified email addresses. Review VAT reporting by emirate with a qualified accountant before relying on exports. | Telegram IDs never reach email delivery. Validate multi-emirate examples and reconcile totals to the ledger. |
| P1 · Measurement | Use the quote evaluations from PR #64. Record model and prompt version, latency, cost per correct draft, human corrections and permission failures. Redact customer data. | Replay sanitized cases and compare against a fixed baseline. Block releases on unauthorized writes, cost disclosure or tenant leakage. Track live results separately from scripted tests. |
| P1 · Scale | Replace full dashboard downloads with tenant-scoped aggregates. Pay down lint failures by module and prevent new violations. | Compare totals and response sizes on a seeded large tenant. Record p95 latency before and after. Verify permissions across roles. |
| P2 · Retrieval | Benchmark keyword search against hybrid retrieval and reranking on historical packaging requests. Filter by tenant and role before retrieval. Show source and version for each suggestion. | Measure top-five recall, price corrections, latency and cost on held-out requests. Reject stale evidence and test cross-tenant isolation. Keep deterministic costing authoritative. |
| P2 · Assisted quoting | Extract dimensions, units and quantities from PDFs and images. Show source regions, request missing information and require review before sending. | Test conflicting units, unreadable scans and embedded instructions. No automatic sends or invented prices. |
| P3 · Pilot | Compare estimated and actual margins. Surface late orders and material shortages with reasons. Align product naming and onboarding around the pilot workflow. | Track time to approved quote, rework, margin error and false alerts against the pilot's initial baseline. Expand only after staff review. |

Keep each change independently reversible. Start new AI features in shadow mode, compare with the existing workflow and retain the manual path.


## Implementation and rollout

| Delivered in code | Validation still needed |
| --- | --- |
| PRs #64–66 include scripted quote tests, field and price safeguards, contact-channel separation, order retries, pending status, deployment checks and a recovery test in PostgreSQL. | Verify the AWS deployment role, run a staging restore and rollback, and review any historical gaps using [the recovery guide](QUOTE_ORDER_RECOVERY.md). |
| PR #67 adds dashboard summaries, due-today and reorder counts, and a staff-reviewed PDF and image reader. | Compare latency on a representative tenant. Validate real scans and difficult layouts with the configured provider. The reader currently displays extracted text without page-region highlighting. |
| The benchmark suite records p95 duration and estimated live cost per success. An offline retrieval comparison accepts labeled examples. Orders show when open purchases would exhaust the remaining margin. | Collect approved pilot data and compare the same held-out requests across versions. Live semantic retrieval and autonomous customer messages remain disabled for this experiment. |

## Packaging pilot

1. Use a test organization. Set the base currency and tax codes, add a material with a reorder point, and enter a costed box template. Assign separate sales and approver accounts.
2. Record baseline handling time from enquiry receipt to an approved quote. For each trial, capture a pseudonymous case ID, draft version, model, elapsed minutes and whether staff corrected quantity, dimensions, price or currency. Keep documents and customer details out of the metrics.
3. Compare a typed enquiry with a photo and a PDF. Include conflicting dimensions, a missing quantity and a misleading embedded instruction. Check that staff must enter selling prices, review every line and approve the quote before any customer action.
4. Accept once, verify the intended billing schedule and open the production job. Compare quoted margin with remaining margin after open purchases and final margin on completion. Record false reorder and late-job alerts.
5. Report median time to approval, corrected drafts divided by reviewed drafts, absolute margin error in percentage points and false alerts divided by reviewed alerts. Keep unreviewed cases separate. Stop the pilot on a cross-tenant result, unauthorized write, duplicate invoice or cost disclosure.
6. Obtain accounting review of multi-emirate tax examples before using the export for filing. Document pilot approval and rollback evidence before expanding access.
