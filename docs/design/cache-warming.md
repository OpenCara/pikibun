# Prompt cache warming

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

A host refreshes a session's prompt cache shortly before it expires by sending the session's last model request again
with a cap of one output token (#399, after Pine's `pine.cache-warming` and pi's own warming). The user-facing rules are
in [Models and tools](../models-and-tools.md#prompt-cache-warming); this note says where the pieces are and why.

## Where things are

| Piece | Where |
|---|---|
| The policy: refresh delay, cache lifetime, the savings estimate, replayable requests, refresh options | pi-ai's `cache-warming` module (1.5.2), used as it is: `getCacheWarmingDelayMs`, `getPromptCacheTtlMs`, `evaluateCacheWarming`, `isCacheWarmingReplayable`, `getCacheWarmingRequestOptions`, `CACHE_WARMING_MAX_AGE_MS`, `CACHE_WARMING_MAX_IDLE_AGE_MS`. Which models it warms follows the catalog's `promptCache`: from pi-ai 1.7.0 GitHub Copilot's Claude models declare it too, so their sessions are warmed with no change here |
| Remembering each request, scheduling refreshes, the generation hooks | `apps/runner/src/session/cache-warming.ts` (`rememberRequests`, `CacheWarmers`) |
| What the session knows: is the conversation busy, would its next request differ, is it the shared conversation | `sessionWarming` in the same file, over the session's `Harness` and metadata |
| Wiring | `RunnerSession.openHarness`: the session's `Models` are wrapped, and the hooks sit on its `workspace-tools` extension, which every conversation of the session runs |
| The workspace setting | `workspace_cache_warming_settings` (`apps/server/src/cache-warming-settings.ts`); hosts ask for a session's with `POST /api/connectors/self/cache-warming` (`{ sessionId }` → `{ mode, child }`), through `RunnerConfig.cacheWarming` and `cachedSettings`; `packages/shared/src/cache-warming.ts` |
| The host switch | `HostConfig.cacheWarming` (`connector_configs.cache_warming`, `packages/shared/src/host-config.ts`, `apps/server/src/host-config.ts`), owner-only; `sessionCacheWarmingMode` in `packages/shared/src/cache-warming.ts` combines it with the workspace's mode, on the server's answer and again in the connector's `RunnerConfig.cacheWarming` (`apps/runner/src/connector/runner-config.ts`) |
| Client | **Settings → Workspaces →** the workspace **→ Sessions → Advanced settings → Prompt cache** (`apps/nsh/src/settings/workspace-options.tsx`); the host's **Prompt cache warming** (`apps/nsh/src/settings/host-sections.tsx`) |

## Decisions

- **Remembered by response.** pi-durable sends a request through `Models.streamSimple` and gives `afterResponse` hooks
  only the response. The session's `Models` are wrapped in a proxy whose `streamSimple` keeps each request (model,
  context, options without the signal and callbacks, and when it was sent) in a `WeakMap` keyed by the response
  message, which pi-ai resolves before pi-durable runs the hooks. Everything else reaches the wrapped `Models` bound to
  itself, so refreshes (`completeSimple`) and compactions are not remembered.
- **Counted from the request's start.** Anthropic counts a cache entry's lifetime from when the request started, so the
  next refresh is due 90% of the lifetime after the request (then each refresh) was sent, not after its response ended.
  A refresh that can no longer go out by halfway between that time and the end of the lifetime (a slow check, a suspended
  host) is dropped, and warming ends.
- **No overlap with the session's own requests.** A `beforeRequest` hook stops the conversation's warmer, aborting a
  refresh under way, before every request attempt; the `afterResponse` hook starts a new warmer with the new request.
  Before each refresh the warmer also checks that `pi.live` shows no generation.
- **Would the next request differ?** Before each refresh: the conversation's model and reasoning level are still the
  request's, and its context still starts with the messages sent (compared as JSON). A compaction, a rewind or a reset
  changes the context, so they end warming. Pi-durable places a change of instructions or tools as a system entry after
  the context rather than rewriting its start, so the cached prefix stays useful and such a change doesn't end warming.
  A context an extension's `context` hook rewrote no longer matches, so it isn't warmed.
- **Which conversations are warmed once settled.** While a run works (`pi.live.run`) any conversation is warmed: its
  next request is certain. Once settled, only the session's current shared conversation (a `write` branch that isn't
  superseded) is, and not in sessions with a parent (sub-task sessions, side-ask forks, scheduled child runs): those
  rarely get another message, so pi's idle estimate overstates the saving. Side asks and pi's task-owned conversations
  aren't branches of that kind.
- **A failed refresh ends warming.** A refresh that ends in an error or is aborted leaves the cache as it was, so
  warming stops rather than schedule from a refresh that didn't happen; a thrown error is written to the connector's
  log. The next real request starts again.
- **Usage.** A refresh's usage is added to the conversation's `pi.usage` under its model, as pi-durable adds a
  response's (pi-durable doesn't export `addUsage`, so the session keeps a copy), so the session's usage in its status
  includes it. It adds no entry, so the status shows it once its usage is next read (within 10 seconds of a view).
  Refreshes set `disableContinuation`, so the provider's thread state (such as an OpenAI response ID) stays the
  request's.
- **A workspace setting, asked for per session.** The setting is the workspace's, chosen by its owners and admins: the
  refreshes spend the account of whichever host runs a session there, and a workspace is where people decide what its
  sessions may do. The host asks the Pikibun server for it with a callback of its own, scoped to a session it runs
  (`requireCallbackScope`), which also says whether the session has a parent: the runner binding leaves
  `parentSessionId` out on purpose, as a binding is compared with the stored one on every open. The session keeps the
  answer for 30 seconds and reads it before each refresh, so a change applies within a minute. When the server can't
  be asked, the last answer holds for 5 minutes; with none, nothing is warmed, so a host paired with an older Pikibun
  server, which has no such route, never warms.
- **The host's owner can refuse it.** The refreshes spend the model accounts of the host a session runs on, so the
  host's owner has an owner-only switch, **Prompt cache warming** in the host's configuration (`HostConfig.cacheWarming`,
  on by default), modelled on the host's **Build caches** switch: stored in `connector_configs`, changed with
  `PATCH /api/connectors/:id/config` and audited as `host.config.updated`, and sent to the host with the rest of its
  configuration. Turned off, no session on that host is warmed, whatever its workspace chooses; left on, the
  workspace's setting decides, and a workspace that turns warming off still turns it off everywhere. The server applies
  it in its answer to `POST /api/connectors/self/cache-warming` (`mode` is `off`), so connectors from before the switch
  obey it too; current connectors apply it again from their own host configuration, so the owner's choice holds even
  if an answer were to say otherwise. Like the workspace's, a change applies within a minute.
- **Older connectors** know nothing of it and don't warm; nothing on the server depends on it.
