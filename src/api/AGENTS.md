# REST, routes, and transport subsystem

Read the repository-root and `src/AGENTS.md` guides first. This guide owns REST
transport, retries, rate limits, route proxying, buckets, route types, and the
boundary to shorters and structures. For cross-cutting work, follow the root
routing table for every affected path and verification step.

Keep the layers distinct:
1. `src/types/rest/` and `src/types/payloads/` describe Discord data.
2. `src/api/Routes/` describes route proxy shapes; these are types, not a
   runtime `Routes` object.
3. `src/api/Router.ts` builds the runtime proxy.
4. `src/api/api.ts` handles auth, files, retries, rate limits, worker proxying,
   and plugin REST observers.
5. `src/common/shorters/` provides the public high-level operation.
6. `src/client/transformers.ts` and `src/structures/` provide transformed
   return values when appropriate.

For a Discord endpoint, prefer adding or extending the shorter when it is a
normal public resource operation. Use the raw proxy/request layer only where no
shorter belongs. Do not introduce a parallel `fetch`/`axios` path around the
REST handler.

## Buckets, retries, and deadlines

- Provisional bucket keys are always `${method}:${route}:${majorParameter(url)}`.
  `routefy` may mask ids and tokens, but the key must keep Discord's top-level
  resource (channel, guild, or webhook id + token); a `route` override replaces
  the whole key.
- Interaction callbacks (`POST /interactions/:id/:token/callback` without a
  `route` override) burst: they skip buckets, aliases, and bucket learning, keep
  429 and 502/503 retries, and have no concurrency cap. A `route` override opts
  out of burst.
- Buckets and aliases are swept lazily from `request()` once per
  `bucketSweepInterval` when idle (no queue, not in flight, no parked or
  smart-bucket timer) and past `max(reset, last) + interval`. Callbacks must
  resolve their bucket through `bucketAliases` at run time and tolerate a missing
  key instead of trusting a captured one.
- 429 and 502/503 retries hold the bucket slot through their wait and are queued
  at its head before release, so per-bucket FIFO holds; a retry parked behind a
  global 429 gate can be overtaken. 502/503 retries apply to every method.
- `timeout` is per attempt (fetch plus body), never retried, and rejects with
  `API_REQUEST_TIMEOUT`. A caller `signal` rejects with `signal.reason`; a queued
  entry is marked `cancelled` and skipped by `Bucket`, which must release its
  slot when only cancelled entries remain. Neither refunds `remaining`.
