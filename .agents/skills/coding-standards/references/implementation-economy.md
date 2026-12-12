# Implementation Economy

Economy measures mechanisms against invariants, not lines against a diff. The smallest coherent change still reshapes structure that obscures the domain; economy governs what may exist at all.

## Weigh parts in this order

The goal is fixed: the requested behavior, the repository's rules, and tests that prove both. Everything else is cost. Deliver the goal with the fewest parts, weighed in this order: concepts; owners of a fact; tables, columns and states; events, consumers and schedules; audit actions, port operations, routes and locks; exports; statements per request; lines. A behavior change outside the goal also counts as cost.

Measure "fewest" on the codebase after the change, not on the diff. Rewriting the code the goal runs through is the right option when it leaves fewer parts overall; a rewrite outside that path is a follow-up.

## Choose the smallest shape that holds

Before adding a new file, helper, or type, check whether an existing owner already handles the fact or can extend cleanly in place. Default to one cohesive module for one feature rather than splitting `types`, `policy`, `readers`, and `renderers` across files unless a repository boundary forces it.

Split by parameter, not by copy: when the same entity appears in several variants (audience, kind, action, public or detailed view), write one reader and one renderer that take the variant as a parameter. Parallel types, readers or renderers per variant multiply parts without adding behavior; enforce redaction or permission at the branch that renders the sensitive field.

## Take the first rung that holds

1. An existing owner already does it: call it.
2. An existing owner almost does it (the same fact with the same writer): extend it in place, but only while the extension stays within that owner's job long term. Never grow it into a god object or function to avoid a new part; then a small separate part is cheaper. A different cadence or caller alone does not earn a new owner of the fact.
3. Nothing does: add the smallest part in the context that owns the fact.

Reuse lightweight read queries directly; never forge a synthetic context/actor stub or invoke a heavy multi-query page use-case just to read a few summary fields.

## One reason per part

A part earns its place by one reason, named in one line: a confirmed requirement (quote it), a rule that forces it (cite it), a concrete failure it prevents (with the scenario), or a measured cost on a named path. Build only the confirmed mode; other modes and deviations from existing user-visible behavior are questions with a recommendation, not code.

Readability is part of the goal, not a license to add extra files, wrapper functions, or boilerplate tables. With the same parts, write the version a reviewer reads fastest: data over a run of repeated branches, the filter before the work, one name per idea. Keep unit tests tight around contract boundaries, redaction, and permissions; avoid repeating full fixture walls or pinning routine formatting.

Before finishing, reread the whole diff as a reviewer who knows only the task. Delete what the result does not need: unread fields, one-caller wrappers, repeats inside the diff, superseded code, boilerplate lookup tables, and repetitive test setup—without weakening path/input validation, redaction, or contract tests.

## State the demand for every mechanism

A mechanism is a construct that owns state or policy: a class, state machine, queue, cache, window, registry, epoch or generation token, error or outcome taxonomy, observer layer, or configuration option.

Introduce a mechanism with its demand stated in three parts:

1. the invariant it holds;
2. the consumer that exercises it within this same change;
3. the reason no construct already in scope holds that invariant.

When an invariant fits a mechanism that already exists, extend that mechanism. When the only consumer of a mechanism is a test, make it private or delete it and test through the surface real callers use.

Hold all stated invariants with the fewest interacting mechanisms. Every pair of interacting mechanisms is a correctness surface that must stay coherent through retries, reconnects, and shutdown; mechanisms multiply that surface quadratically while each one looks locally justified.

## One name per behavior

Name a behavior once and call that member at every call site, including exported names and forwarding methods. A second spelling for an existing behavior is surface without semantics.

## Derive types from their source

Take shapes directly from existing readers, generated clients, ORM tables, or validation schemas using `Awaited<ReturnType<typeof reader>>` or `Pick<Schema, ...>` — do NOT write parallel DTO interfaces or 1:1 field-copying mapper functions. Key lookup tables with `satisfies Record<T["field"], ...>` **only** when the domain requires non-mechanical labels or per-value behavior (custom wording, branching, or an explicit exhaustiveness requirement); for mechanical formatting such as title-casing snake/kebab-case enum values, use a one-line formatter instead of enumerating every variant in a table.
- Bad: 5–6 `satisfies Record<Enum, string>` tables that merely turn `not_started` into `"Not started"`, plus hand-written DTOs copying reader fields.
- Good: `type Record = NonNullable<Awaited<ReturnType<typeof read>>>`, one `satisfies Record<...>` where custom/exhaustive mapping is required, and a one-line mechanical formatter for ordinary enum names.

Avoid hand-written intersections, overrides, `as` casts, or `row is X` type predicates over schema or generated types; validate with existing schemas instead. When a hand-written type caused a defect, fix the type, not only a test.

## Export for a consumer that exists

Export a value when a consumer outside the module imports it in the current change; keep everything else module-private. Do not re-export internal helper types or renderers from a package barrel just for unit tests. Widening surface later is a cheap addition; narrowing it is a break.

A type reachable from an exported value's signature — a parameter, return, or public field type — is part of that value's surface: export it under its name so consumers can write the annotation the surface implies. A type no exported signature reaches stays private.

## Find utilities before deriving them

Before writing a helper, search the workspace and the platform runtime; import what already exists. When one format is both encoded and decoded in the same package, use one mechanism for both sides — the platform's when it provides one. The format's validation follows the same law: one named rule that the constructing side and the parsing side both call. Guard against states the runtime can produce; call members the runtime guarantees directly.

## Respond to defects by subtraction first

When a defect lives in the interaction of mechanisms, first remove or merge mechanisms so fewer parts hold the invariant; add a compensating mechanism only after subtraction cannot hold it. Mechanism count growing across review rounds signals the root shape is wrong.

Subtraction removes mechanisms, never invariants. Before deleting or merging a construct, restate the invariants it held — its validations, guards, fences, and bounds — and name where each now lives. An invariant whose triggering state no longer exists retires with that state; record the retirement.

## Re-derive when the shape outgrows the demand

Before writing, list the invariants and the mechanisms they demand; that list is the expected shape. When the implementation outgrows it, stop and re-derive the mechanism list from the invariants instead of continuing to type.

## Proportion mechanisms to the stakes

Rigor follows the cost of being wrong. Money, authorization, data integrity, and user-visible contracts earn guards, idempotency, ordering, and tests. A cosmetic or best-effort side effect — a reaction, notification wording, log line, or chat summary — is fired once, and its failures are caught and logged.

On a best-effort path, these mechanisms are out of proportion: deterministic ordering so retries match, reading back state the remote API already treats as idempotent, startup validation of a constant list, a retry loop on top of the client's own, and a test suite larger than the feature. If the side effect can fail or run twice without hurting anyone, it does not need that machinery.

## Prefer a local path

Before adding an internal endpoint, queue, webhook, or shared record so one service can trigger work in another, check whether the service that already observes the event can do the job in process: an existing listener, hook, or call in the same transaction. A new cross-service contract adds auth, versioning, deploy ordering, and a failure mode on both sides. It needs a consumer that cannot be served locally.

## Reuse the existing client

Use the client the codebase already has for a service. A second raw HTTP call beside that helper, or a hand-rolled parse of a format the framework already resolves, is a second contract. Resolve a fixed lookup once at module load.

## Constants for values that do not change per deploy

Env vars hold values that differ between deploys or are secret. A short fixed list that is the same everywhere belongs in a typed constant. JSON in an env var adds a parser, partial-row skipping, warn logs, example-file docs, and a silent empty list when unset, in place of a one-line code change.

## Schema fields earn their place

Every new persisted property is permanent surface: migrations, backfills, indexes, and a value that must stay in sync. Before adding one, state:

1. the read that needs it in this change (a query, filter, index, or user-visible display);
2. why it cannot be derived from data already stored (another field, a subdocument, timestamps, status, an activity log, or `updatedAt`);
3. which paths write it when the underlying fact changes, and which paths clear it.

Tracking-only fields — a completion timestamp, a last-seen timestamp, a count, a notified flag, or a parent copy of a subdocument field — need that justification. Prefer, in order: derive at read time; use the existing subdocument or status; append to an existing activity log; emit a log or metric only. A denormalized copy that a query truly needs is written in the same transaction as its source and cleared on the same paths. A field one path sets and another never sets is a defect.

## Tests stay proportional

A test covers the contract that would hurt if broken, through the cheapest real surface. Whether a test earns its place is decided in [implementation-verification.md](implementation-verification.md). A database or container for a pure function, or a suite that only asserts presentation, is larger than the contract.
