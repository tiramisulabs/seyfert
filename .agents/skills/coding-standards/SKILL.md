---
name: coding-standards
description: >-
  Implement, explain, or review repository-native code with attention to
  behavioral contracts, code shape, implementation economy, and meaningful
  verification. Use for non-trivial coding tasks or code-quality assessments.
---

# Coding Standards

Deliver the requested behavior with code that fits the repository, preserves supported contracts outside the requested change, and introduces only justified complexity. For reviews, deliver ranked, evidence-backed correctness and quality findings without editing.

Before adding any mechanism—a guard, fallback, catch, retry, timeout, cache, recovery path, helper, option, endpoint, or schema field—state the concrete demand for it: the reachable input or failure it handles and the contract or invariant that requires it. Trust guarantees established at the current boundary; validate again when data crosses a new trust boundary or those guarantees no longer hold. A static type alone does not validate external input. Do not invent fallback values, swallow errors, or add protection for speculative states. For a proposed expansion covering a hypothetical or exceptionally rare failure, follow applicable approval rules and explain the failure, likelihood, and maintenance cost. Preserve required security, data integrity, and supported contracts.

## Authority and scope

Follow the user's current instructions and existing authorization, then applicable repository instructions. Use effective configuration, executable contracts, and coherent source/caller/test patterns to establish behavior. Personal defaults and stored history are hints when stronger evidence is silent; they do not override the requested outcome.

Preserve dirty user work. Distinguish an explanation or review request from an implementation request. Continue authorized implementation through relevant verification and fixes; do not stop at the first draft or ask again for an already authorized action. Committing, pushing, publishing, deploying, and destructive cleanup require explicit authority for that action.

Treat intended behavior supported by types, documentation, tests, or callers as contract. Change it when the requested outcome authorizes that change. If a material contract decision remains unresolved, ask the smallest necessary question with the conflicting evidence and continue independent work. Resolve routine implementation choices from repository evidence. When a rule actually blocks progress, identify the exact instruction and explain why existing authorization does not resolve it.

## Choose the relevant guidance

Read references when their decision applies, reusing context already established. A narrow edit does not require a repository-wide survey or every reference.

- **Added complexity (read when introducing new modules, routes, tables, jobs, components, abstractions, or parallel entity variants):** [implementation-economy.md](references/implementation-economy.md) — prefer existing owners, derive types, avoid parallel variants/DTOs, and trim needless parts before finishing.
- **Code shape:** [code-shape.md](references/code-shape.md) for variables, control flow, functions, types, and abstraction boundaries.
- **Runtime contracts:** [behavioral-contracts.md](references/behavioral-contracts.md) for errors, asynchronous work, concurrency, lifecycle, and public behavior.
- **Repository conventions or ownership moves:** [repository-adaptation.md](references/repository-adaptation.md).
- **Verification:** [implementation-verification.md](references/implementation-verification.md) when selecting checks or writing tests. A new test should reject a plausible wrong implementation, not merely assert that an edit exists.
- **Review:** [quality-review.md](references/quality-review.md) for correctness and quality assessment, including the representation-parity audit.

## Implementation criteria

Establish the observable outcome and relevant invariants from affected source and consumers. Make the smallest coherent root-cause change; reshape incidental structure when it obscures ownership, state, ordering, or failure semantics. Prefer repository-native constructs and existing owners over stylistic uniformity or speculative abstractions.

When adding retries, timeouts, caches, or outer attempt loops, check whether an existing owner already holds that invariant. Prefer subtracting or merging mechanisms over stacking compensating ones.

When responsibility crosses module, package, runtime, build, or deployment boundaries, account for the old owner's contracts with the ownership-transfer audit. When domain facts cross representations, account for semantic parity with the representation-parity audit. These are conditional correctness obligations, not optional substitutes for tests.

Implementation is complete when the requested behavior is implemented, the full patch has been reviewed, relevant checks support the changed contracts, and new failures within scope are resolved. Rerun affected checks after corrections. Broaden investigation or testing when risk, a failure, or an unresolved contract warrants it; stop once the evidence is sufficient and required checks pass. Report unavailable evidence without claiming the affected boundary is verified.

In the full-diff review, challenge each newly added guard, fallback, catch, retry, and recovery mechanism against its callers and runtime contract, including supported public uses. Remove protections that have no reachable demand or duplicate an existing owner; simplify the triggering design when that removes the need for them. Do not treat missing evidence as proof a failure is unreachable. Keep protections required by real boundaries and invariants, and preserve existing guarantees unless their retirement is justified and authorized.

## Review criteria

Read the full change and complete new files, then trace affected owners and consumers far enough to establish intended behavior and reachable failures. Apply the relevant reference dimensions, including ownership-transfer and representation-parity audits when triggered, and the economy checks when the change adds mechanisms, endpoints, schema fields, or tests. Focused non-mutating reproductions can support a finding; green tests do not clear unexamined paths.

For correctness findings, show the reachable failure and violated contract. For quality findings, show the concrete maintenance cost. Rank substance before polish and suggest the smallest coherent fix. A review is complete when the requested scope has been assessed and findings or an explicit no-findings result are delivered with material evidence gaps. Apply fixes only when asked.

## Report

Lead with the result and the evidence needed to assess it. For implementation, identify the meaningful behavior and files changed, relevant verification, and material limitations. For review, give ranked findings with locations and supporting evidence. Separate new failures, pre-existing failures, tooling defects, and unavailable checks. Keep routine reasoning and audit worksheets out of the response unless they help explain a decision or the user requests them.
