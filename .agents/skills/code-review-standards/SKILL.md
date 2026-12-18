---
name: code-review-standards
description: >-
  Review a concrete code change against an exact revision and produce
  evidence-backed findings. Use for PRs, patches, snapshots, or proposed review
  comments.
---

# Code Review Standards

Read this file first, then only the `references/` files that apply.

Review the requested change without editing it unless the user separately authorizes implementation. Pin the exact revision or content snapshot, preserve unrelated work, and distinguish defects introduced by the change from pre-existing behavior.

## Challenge the change

The title, description, commit messages, and author comments are claims. Establish intended behavior from current source, callers, tests, and maintainer confirmation in the thread.

Ask whether the change should exist, not only whether it matches its description. Raise a finding when the change:

- expands past the stated problem with unrelated refactors, deletions, or behavior changes;
- removes or weakens a guard, test, invariant, idempotency, authorization, public type, or user-visible contract without a reason grounded in callers;
- replaces working behavior with a riskier one for convenience.

When the change adds parts (tables, routes, jobs, components, helpers, fixtures), read [economy-review.md](references/economy-review.md) and ask what could be removed or restructured into fewer pieces without changing the result.

Consistency with the description is not approval. Stand down when a maintainer confirms the tradeoff in the thread, or when current code and callers already establish the behavior.

## Choose the review depth

Use a **bounded review** for one change assessed in one sitting. Inspect the complete diff and trace relevant callers, contracts, tests, generated boundaries, and cross-repository counterparts only as far as the changed behavior requires.

Use a **governed review** when decisions must survive across sessions or repositories, findings will be approved one by one, publication is being prepared, or a persistent implementation handoff is required. Read [governed-workflow.md](references/governed-workflow.md) before starting that mode and use [templates.md](references/templates.md) only for artifacts the workflow actually needs.

An independent adversarial pass can improve a broad or consequential review when delegation is authorized and available. It is not a prerequisite for an ordinary bounded review.

## Decide findings from evidence

Treat proposed comments, automated findings, and prior reviews as hypotheses. Establish the intended contract from current source, configuration, callers, tests, and runtime behavior. Read [review-contract.md](references/review-contract.md) when deciding whether a candidate is actionable and how severe it is.

For each actionable finding:

- show a reachable failure or concrete maintenance cost;
- explain the violated repository-supported contract;
- anchor inline feedback to a changed line in the exact reviewed diff;
- calibrate severity to impact and likelihood;
- deduplicate comments that share one cause.

Read [finding-construction.md](references/finding-construction.md) when drafting or grouping publication-ready comments. Use [adversarial-review.md](references/adversarial-review.md) only when running a genuinely independent pass.

A green test suite does not clear paths that were not exercised. Block unwanted scope and the removal of a real guard, invariant, or user-visible contract. Do not turn preferences, hypothetical edge cases, or pre-existing defects into blockers for the reviewed change.

## Test quality bar

Gate every added or changed test so low-signal suites do not accumulate. Flag with one non-blocking inline nit per test file when a PR adds tests that:

- would still pass if the subject returned `undefined` or a wrong value: loose assertions (`toBeDefined`, `toBeTruthy`, `not.toThrow`, bare `> 0`, overly broad `expect.any(...)` where an exact value matters), call-only checks (`toHaveBeenCalled` without verifying the payload), an expected value computed by the subject, or assertions on data the test built without calling the subject;
- restate a constant, config default, table row, copy, or prompt string;
- exceed one focused regression test for a bug fix: broad fixture churn, brittle mocks, timing or global-state dependence, or expensive infra (DB/containers) for a small or pure change. No new test beats a bad one.

Suggest calling the subject with one concrete input and asserting the literal output or effect, or deleting the test. Keep contract checks and compile-time type tests. The fuller bar lives in [implementation-verification.md](../coding-standards/references/implementation-verification.md) when `coding-standards` is installed.

Test-only findings never block on their own: if they are the only findings, `APPROVE` with nits instead of `REQUEST_CHANGES`. A test edit that hides a real risk (deleting coverage of a security, authz, public-contract, or data-loss path) is a code finding, not a test nit.

Tests earn their place on behavioral contracts, state transitions, permissions/auth, wire payloads, dedupe/idempotency, races, lifecycle cleanup, data-loss paths, and public type inference—not presentation or pass-through wiring (copy, static labels or option lists, trivial getters/setters, passthrough handlers).

## False positives to avoid

- **Accepted scope cuts:** once the author confirms a limitation is an accepted scope cut, stop re-raising it every round; one non-blocking note is enough.
- **Predicted test failures:** wait for the relevant CI job on the head before posting a blocker that predicts a test failure; a passing job usually disproves the premise.
- **Earlier thread context:** read prior maintainer reviews and comments on the PR before calling a behavior change scope creep.
- **Stacked PRs:** review against the parent branch while stacked and against `main` once rebased; do not require helpers that only lived on the parent to survive.
- **Incremental diffs:** a deleted file can look like an added one in an incremental diff; check the head file tree before flagging committed artifacts.
- **Documented decisions:** check repository documentation (such as `AGENTS.md`, ADRs, or decision logs) before flagging intentional behavior.
- **Intentional hardcoded values:** a hardcoded constant or endpoint with a comment explaining why is a decision, not a missing env var or config option.

## Preserve action boundaries

A review request authorizes read-only investigation, not fixes, commits, pushes, publication, PR state changes, or deployments. Wording approval does not authorize publication. Before any authorized publication, reconfirm that the remote head still matches the reviewed revision and revalidate affected anchors if it changed.

## Report

Lead with ranked findings. If there are none, say so directly and state any material evidence gaps. Identify the exact revision or snapshot reviewed and distinguish local checks, remote CI, deployment state, and live behavior whenever those boundaries matter.
