# Economy Review

Use when a change adds tables, columns, routes, polls, jobs, events, settings, files, exports, components, fixtures, or steps. Ask what to remove or restructure so fewer pieces hold the same result without coupling unrelated jobs, not whether each piece was asked for.

## Start from what already exists

For each behavior the request asks for, even one it names, check whether existing code (a queue's automatic retries, a schedule, an existing screen, action, or job) already delivers most of it. If so, raise it as a question that names that mechanism, what it covers, and what the new code adds beyond it.

## Prefer, in order

1. Reuse an existing query, page, dialog, validator, limit, or type.
2. Extend one (an optional parameter, a field on a response the caller already fetches) only within its job long term. Never grow it into a god object or function; a flag that adds a write or lifecycle to an operation is a new operation.
3. Derive from stored rows only if every writer keeps them.
4. Build new.

For every new query, helper, validator, or test fixture, search for an existing one over the same table or with the same purpose; extending it with an optional parameter beats a near-copy.

## Shapes that count

- A near-copy: a new writer, query, or renderer that repeats most steps of an existing one, even when details differ. The finding is the shared step both would call.
- One fact decided in several places. Name the single resolver.
- One-caller wrappers, one-case registries, redundant caches or timers, broad proxies, unbatched queries or enqueues, and dedup tables when sibling notices are stateless.
- Parallel types, readers, or renderers per variant (audience, kind, action — e.g. separate public/channel and staff/detail builders or renderers) where one function with a mode parameter holds. Always inspect every pair of `read*` / `render*` / `build*` functions in the diff for shared assembly that can collapse into one.
- Hand-written DTOs and 1:1 field-copying mappers where `Awaited<ReturnType<...>>` or `Pick<...>` holds, and unrequested `satisfies Record<Enum, string>` tables that only mechanically title-case enum keys.
- Test bloat: repetitive fixture walls, assertions pinning routine copy/formatting, or multiple tests checking the same mapping twice. Do not ask for extra presentation tests; flag low-value test volume as a cut.
- In UI: the same fact shown twice on one screen, forms, tabs, dialogs, or fields built by hand where the UI kit has one, and server rules recomputed in the client. Removing a repeat of what is already visible keeps the result.

Also flag regressions, repository-rule violations, and side effects: divergent rules, expiry races, stale reads, and overbroad guards or invalidations.

## Verify each cut

Check each candidate against the request, tests, repository rules, and callers (nulls, races, retries). If it keeps the result, it is a finding. If it would change something the request names or users see, raise it as a question with what changes and your recommendation. Name both paths and what the change removes; report only what you confirmed by reading both places.

Do not cap economy findings before verification: a small output budget halves recall. Rank them after runtime defects and trim only at publication.
