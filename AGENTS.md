# Seyfert Agent Guidelines

Project rules, contracts, and guardrails to follow in this repository. Read the current source, `RULES.md` (canonical numbered index of enforced rules), `package.json`, `tsconfig.json`, `biome.json`, and `veslint.json` for implementation details.

## Public API & Compatibility

- **Root entrypoint only**: Export new public symbols through their feature barrel and `src/index.ts`. Do not introduce new deep-import contracts (preserve existing supported ones only).
- **Generated `lib/`**: Never edit or commit `lib/`. Run `pnpm run build` and inspect emitted `lib/**/*.d.ts` when changing public exports, public types, `@internal`, or `@deprecated`.
- **No opportunistic renames**: Do not rename files or public identifiers just to normalize casing or spelling (historical names such as `entryPoint.ts`, `voiceStates.ts`, `SharedTypes.ts`, and `webhokEvents.ts` stay for compatibility).
- **Type-system invariants**:
  - Keep `SeyfertRegistry` as the augmentation target; do not turn derived aliases (`UsingClient`, `DefaultLocale`, etc.) into augmentation targets.
  - Preserve declaration merging and mixins on structures. Shape contextual property availability through interfaces, overloads, and narrowed types instead of deleting runtime properties.
  - Do not weaken public types with `any` or broad casts to silence compiler errors, and keep `Awaitable<T>` callbacks sync-or-async.
- **Runtime portability**: Preserve Node and Bun compatibility. Keep optional filesystem behavior out of serverless/Cloudflare-only paths (`RELOAD_NOT_SUPPORTED` in reloads is intentional).

## Architecture & Subsystem Rules

- **Wire vs transformed data**: Keep Discord wire names on REST and gateway types; camelCase transformed fields belong in `Transformers` and structures.
- **REST & shorters**: Expose normal public Discord resource operations via shorters (`src/common/shorters/`); do not bypass the REST handler with raw `fetch` or `axios`.
- **Builders vs received components**: Keep outbound builders (`src/builders/`) and received components (`src/components/`) as separate models. Builders mutate `data`, return `this`, and serialize via `toJSON()`.
- **Cache boundary**: Cache resources own adapter access; other subsystems must not read or write adapter storage directly.
- **Event/cache ordering**: Keep gateway hook transforms separate from cache mutation (`Cache.onPacket()` mutates after hooks inspect prior state and before event listeners run).
- **Middleware & dispatch**: Preserve middleware stage order (`beforePermissions` -> `beforeOptions` -> `afterOptions`, global before command) across commands, components, and modals, and keep `stop()`/`stop(null)` (silent skip), `stop(reason)` (denial), and thrown/rejected errors (internal error) distinct. Keep non-command helpers outside `@AutoLoad()` subcommand directories.
- **Client lifecycle**: Do not make `start()` auto-upload application commands (`uploadCommands()` stays explicit), and do not expand `BaseClient.close()` beyond plugin teardown without an explicit public lifecycle decision. Treat `HttpClient.start()`'s HTTP-server wiring as an incomplete contract before extending it.
- **Errors & logging**:
  - Use `SeyfertError` (`src/common/it/error.ts`) for framework validation and runtime errors: reuse matching codes, preserve `cause` when wrapping, and build validation metadata with `createValidationMetadata()`.
  - Plugin lifecycle failures use plugin error wrappers / aggregate errors, not generic `SeyfertError`. Keep plugin `meta` descriptive and use `shared` for cross-plugin capabilities.
  - Use the owning logger or `client.debugger` instead of `console.*` where a logger exists.

## Style & Conventions

- Use `node:` specifiers for Node built-ins and extensionless relative imports in `src/`.
- Match surrounding code and avoid stylistic churn: do not globally rewrite `interface` vs `type`, function declarations vs arrows, default exports, casts, non-null assertions, braces, or unrelated formatting.
- Prefer `@ts-expect-error` over `@ts-ignore`, and explain the invariant on every new suppression.
- Do not add speculative compatibility layers, unrelated cleanup, or TODOs in place of in-scope work.

## Testing & Verification

- **Coverage policy**: Test critical failures — permissions/auth, wire payloads, state integrity, lifecycle cleanup, async rejection/order, and public type inference regressions. Do not add tests for trivial getters/setters, embed text, constructor inventories, private array shapes, or diagnostic wording. Keep one primary test owner per regression.
- **Type contracts and runtime tests**: Prove public/type changes with compile-time contract tests (`tests/*.ts` checked against built `lib/index.d.ts`, including `tests/exact-optional-tsconfig.json` and `tests/plugin-authoring-tsconfig.json`), not only runtime tests. Use `@slipher/testing` for Discord-facing flows and focused Vitest units (`*.test.mts`) for internal logic.
- **Shared state in Vitest**: `tests/vitest.config.mts` disables file parallelism and isolation. Always restore spies, mocks, globals, timers, and temp directories in `finally`/`afterEach`, and never rely on execution order.
- **Test imports**: Do not normalize test import sources — `../src/...`, `../lib/...`, and `seyfert` intentionally target internal, emitted, and consumer surfaces.
- **Verification commands & gotchas**:
  - Read-only checks: `pnpm run check` (Biome), `pnpm run lint:types` (veslint), `pnpm run conventions` (`RULES.md`, escapes, AST boundaries, knip), `pnpm run test:review-rules`, `pnpm run test:types` (build, contract tsconfigs, `skipLibCheck: false` `.d.ts` check, public API snapshot), `pnpm run test:pack`, `pnpm test`.
  - Mutating scripts: `check:write`, `check-h`, `lint`, and `format` pass `--write`. Use `./node_modules/.bin/biome check --write <file>` to format only touched files.
  - When changing portability, workers, filesystem, Web APIs, or transport code, also verify the Bun CI path (`bun scripts/check-conventions.mjs`, `bun test scripts/review/*.test.mjs`, `bun run build`, `bun check --no-script --project tests/tsconfig.json`, `bun check --no-script --project tests/exact-optional-tsconfig.json`, `bun check --no-script --project tests/plugin-authoring-tsconfig.json`, `bun scripts/check-dts.mjs`, `bun scripts/check-public-api.mjs`, `bun --bun ./node_modules/vitest/vitest.mjs run --config ./tests/vitest.config.mts ./tests/`).
  - CI checks `.github/workflows/**` with Biome but cannot auto-fix them; format workflow edits locally.

## Git & Releases

- Do not add a changeset, bump versions, or edit release/publish configuration unless explicitly requested.
- Do not commit, push, open a PR, publish, or deploy unless explicitly authorized.
- Commits must follow Conventional Commits (`commitlint.config.js`); use `!` and `BREAKING CHANGE:` only for real breaking public contracts.
- `.husky/pre-commit` runs unscoped `biome check --write`; inspect `git diff` after committing for unrelated spillover.
