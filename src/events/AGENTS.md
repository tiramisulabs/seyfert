# Events subsystem

Read the repository-root and `src/AGENTS.md` guides first. This guide owns
gateway/custom event types, loading, dispatch, hooks, event transforms, and
event-side cache ordering. For cross-cutting work, follow the root routing table
for every affected path and verification step.
- `EventHandler` maps gateway names to hooks and transformed event arguments.
- `CustomEventHandler` owns custom events (`runCustom`/`emit`) and injects the
  client according to the existing event contract.
- Gateway hooks under `src/events/hooks/` transform event arguments and may
  inspect the previous cache value. `EventHandler.runEvent()` starts the hook,
  then the actual mutation through `Cache.onPacket()`/`onPacketDefault()` in the
  same synchronous turn, and awaits both before running event listeners, so a
  packet with listeners writes no later than one without. A hook must issue
  every old-value read before its first await; a read that waits on another
  result can observe its own packet's write. Keep transformation and cache
  ownership distinct.
- Cloudflare Worker reload restrictions are intentional; preserve explicit
  `RELOAD_NOT_SUPPORTED` behavior.
- Follow the client guide for the packet-level ordering around RAW events,
  collectors, interaction dispatch, and ready-state transformation.
