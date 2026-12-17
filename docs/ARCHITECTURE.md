# Architecture

`dsh-manual-brake` is a DSH bundle with a Host half and a Client half.
The Host owns tool-call lifecycle and model-request observation; the Client
owns only the session-scoped dock.

## Host

- **Per-call registry** (`src/brake.js`): `tools/execute` begins a record
  keyed by `sessionId` + `callId`, stores the parsed arguments and a bounded
  presentation summary, and installs a fresh `AbortController`. The wrapper
  sets `exec.signal` to `AbortSignal.any([upstreamSignal, controller.signal])`
  so upstream timeout/Agent cancellation still reaches the tool body.
- On `requestStop`, only the record's controller aborts. The wrapper awaits the
  tool body to quiescence, then replaces the result with a normalized failed
  result (`ManualBrakeStopError` / `USER_MANUAL_STOP`) plus an additional
  `manual-brake` notice context. The caller signal is never aborted.
- The notice context (`source.form = "notice"`) is forwarded through DSH's
  `additionalContexts` channel. In PTC programs the runner forwards nested
  call contexts to the outer `run_code` result even when the program catches
  the rejection.
- **Routes** (`src/routes.js`): four exact Fetch routes are registered through
  `ctx.connection.fetch`. The carrier enforces owner-only admission.
  - `GET /api/local/dsh-manual-brake/status` -> active call snapshot plus active
    main model requests with their current idle durations.
  - `POST /api/local/dsh-manual-brake/detail` -> code/input and optional live
    output for one active call.
  - `POST /api/local/dsh-manual-brake/stop` -> abort that call's controller.
  - `POST /api/local/dsh-manual-brake/model-retry` -> match one active main
    model request by Session and request id, cancel the Agent turn, and queue
    the explicit retry follow-up.
- **Detail formatting** (`src/brake.js`): `code`, `command` or `script` is
  shown directly for executable tools; otherwise arguments are pretty-printed
  JSON. Both paths are bounded (64 KiB).
- **Live output** (`src/live-output.js`): the generic DSH tool contract only
  delivers output when a call settles. Built-in foreground `bash`/`pwsh` calls
  are registered as Jobs while waiting, so their Job output ring is read with
  `jobs.readAt`. A Job is matched to the active call by Session owner, tool
  kind, exact command label and start time; only the latest 32 KiB is kept.
  Other tools return `{ available: false }`.
- **Model request watch** (`src/model-requests.js`): a waterfall listener on
  `llm/stream` wraps ordinary Agent-step model streams. It tracks only requests
  without a `purpose` and with a `sessionId`; title/timeline/compaction calls
  pass through untouched. Each tracked request records provider, model,
  `startedAt`, and `lastActivityAt`, updating the latter on every yielded
  chunk. Cleanup removes the record on completion, error, or consumer return.
  The status route computes `idleMs` from that timestamp at poll time.
- **End & retry** uses the matched request's Session to look up the live Agent
  through `ctx.get('agents')`. Only when that Agent is `running` does the Host
  call `agent.cancel({ kind: 'user' }, { keepInbox: true })` followed
  synchronously by `agent.followup(retryMessage)`. `cancel` aborts the turn's
  `AbortSignal` (which reaches the adapter's `options.signal` and closes the
  stalled stream) and wakes the queued follow-up once the aborted turn settles.
  The user-visible retry message is sourced as `manual-brake`; already queued
  inbox input is preserved. This is a new turn, not the `USER_MANUAL_STOP`
  tool-result path.

## Client

- Registered as a `conversation.input.dock` list entry
  (`id: manual-brake.active-calls`, `order: 40`) with the plugin's own locale
  namespace.
- Polls `/status` every 250 ms, filters by the slot's standard `sessionId`
  prop, and renders one full-width row per active call. A failed poll keeps
  the last confirmed list. Active main model requests are filtered separately;
  only those with `idleMs >= 10000` are shown.
- Each row has **查看代码 / View code**, toggling a detail panel fetched from
  `/detail`. While open, the panel refreshes every 700 ms so live output
  grows; closing or settling the call stops the timer. Requests are bounded
  by a 10 s timeout and per-call pending refs.
- Each row has **结束 / End**, posting `/stop` with per-row busy state.
  Success marks the row **正在结束…** until the next status poll drops it;
  `not_running` removes the row and shows inline feedback.
- A stalled model request row shows **模型请求 / Model request**, provider/model,
  the silent seconds and **结束并重试 / End & retry**. It posts `/model-retry`
  with `{ sessionId, requestId }`, marks itself busy, and drops the row on
  success. The success feedback says the Agent will retry from existing
  history; `not_running` and failures show their own localized feedback. If any
  new chunk arrives, Host `idleMs` resets and the row disappears on the next
  poll.
- No DOM queries, geometry, portals, Resize/Mutation observers or listeners
  exist in the Client. The dock lives entirely inside its own React subtree.

## Why the composer dock

In DSH `0.3.0-rc.2` the only card-level Client slots are
`tool.call.toolview` (keyed replacement of the whole tool view) and
`tool.call.images`; no per-call action slot or HOC wrapper exists. An earlier
prototype anchored an overlay to `data-chat-call-id`; that was a compatibility
shim against another package's DOM and was removed. The session-scoped input
dock is the supported-slot alternative. Moving buttons inside cards requires an
upstream `tool.call.actions`-style slot in `@deepseek-ai/dsh-client-ui-tool`.

## Lifecycle and failure modes

- Plugin unload disposes routes, the `tools/execute` and `llm/stream`
  listeners, registry maps and Client timers/controllers via Cordis effects
  and React cleanup.
- A call that settles before a stop click returns `not_running` (HTTP 409) and
  shows inline feedback; it is never retried automatically.
- A model request that settles (or resumes and resets idle) before its click
  returns `not_running` (HTTP 409) without cancelling anything.
- Disabling/uninstalling the bundle removes the dock and routes. Running tools
  keep their upstream cancellation behavior from DSH.
