# Changelog

All notable changes to `dsh-manual-brake` are documented here. The project
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses
[Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-21

Based on the analysis in `docs/CANCELLATION-NOTICE.md` (stages 1 and 2; stage 3
error-code contract unification is intentionally not done).

### Changed

- **Factual default cancellation notice.** Plain End now reports only
  observable facts: the tool call was stopped at the user's request before a
  usable result was returned; the plugin fired the per-call signal and
  finalized the result as a user-requested stop; cancellation is cooperative,
  cleanup is not confirmed, and partial side effects may remain. The old
  "manually ended by the user by pressing its End button" and unconditional
  "do not retry it unless the user explicitly asks" wording is removed from
  both the tool result and the durable notice.
- **First-abort attribution.** The registry now observes the pre-fusion
  upstream signal. If it was already aborted at entry or fires before a manual
  stop, `/stop` returns `409 already_cancelling`; the native DSH cancellation
  result and wording pass through unchanged, with no manual notice attached.
  Only `firstAbort.source === 'manual'` finalizes `ManualBrakeStopError` /
  `USER_MANUAL_STOP`. Listener cleanup is covered by `finish()`/`dispose()`.
- **Structured stop request.** The `AbortError` reason now carries
  `reason.stopRequest` (`version: 1`, `requestId`, `origin: 'manual-brake'`,
  `actor: 'user'`, `intent`, optional `userNote`, `requestedAt`). Its `name`
  remains `AbortError` and its message stays generic.
- **Model retry wording.** The explicit model-request retry prompt now states
  the host-observed long silence as a fact before the user's explicit retry
  request, rather than phrasing it as an inferred reason.

### Added

- `src/stop-request.js` with `normalizeStopOptions` and `createStopRequest`:
  optional `intent` (`stop`, `stop-and-retry`, `do-not-retry`) and `note`
  (string, max 280 UTF-16 code units after trimming). Unknown intents, wrong
  types, and overlong notes are rejected with `400 invalid_request` before the
  registry is touched. Missing fields still mean a plain stop; repeated stop
  requests keep the first request's intent and note.
- Explicit follow-up rendering: only `stop-and-retry` adds the retry request
  and side-effect reminder; only `do-not-retry` asks not to retry unless asked
  again; a supplied note is trimmed and JSON-quoted under
  `User-supplied reason (quoted):`. With no input the notice says
  `User-supplied reason: none.` and `Requested follow-up: none stated.`
- Per-row **Options / 选项** UI in the dock: a select for no follow-up (default)
  / retry this call / do not retry this call, plus an optional note input
  capped at 280 characters. Only non-default intent and non-empty note are
  added to the End request. Localized strings and `already_cancelling`
  feedback are present in all eight locales.
- **Always-visible dock:** the session-scoped `conversation.input.dock` entry
  no longer returns `null` when idle. With no active calls or stalled model
  requests it stays rendered and shows a localized idle note in all eight
  languages; only the activity rows are removed when calls settle.
- Tests for default vs explicit copy, quoting/escaping and length limits,
  route validation, upstream-already-aborted and upstream-vs-manual races,
  manual-first result finalization, listener cleanup, PTC nested context
  forwarding, and the client locale/DOM-free contract including the idle-dock
  render check (48 tests total).

### Unchanged

- `ManualBrakeStopError` / `USER_MANUAL_STOP` structured error identity.
- `/stop` still accepts a body without optional fields; default Client End
  sends only `sessionId` + `callId`.
- Full `1.1.0` model-request End & retry path and tool-call View code/live
  output behavior.

## [1.1.0] - 2026-12-17

### Added

- Main model-request observation through DSH's `llm/stream` waterfall: ordinary
  Agent-step requests (no `purpose`, with `sessionId`) are tracked with
  provider/model, start time and per-chunk activity; auxiliary title, timeline
  and compaction requests pass through untouched.
- `/status` now also returns active main model requests with `idleMs`.
- When a main model request has produced no new chunk for 10 seconds, the dock
  shows a **Model request** row with provider/model, silent seconds and an
  **End & retry** button.
- Owner-only `POST /api/local/dsh-manual-brake/model-retry`: matches an active
  request by Session and request id, calls
  `Agent.cancel({ kind: 'user' }, { keepInbox: true })`, and queues an explicit
  follow-up user message asking the Agent to retry from the existing
  conversation history.
- Localized model-request UI strings and success/not-running/failure feedback
  for all eight locales.
- Tests for model-request tracking, activity/idle timing, stream pass-through
  and cleanup, retry route validation, Host cancel/follow-up wiring and idle or
  foreign-Agent refusal (31 tests total).

### Changed

- Corrected all eight localized plugin metadata descriptions to describe the
  DOM-free composer dock, the View code/live output actions, and the new
  model-request End & retry behavior.
- Documented that a preparing tool call has no per-call End button; a stalled
  request is handled by the turn-level End & retry model action instead.

### Notes

- End & retry is deliberately turn-level: DSH's public cancellation point is
  `Agent.cancel`, so the retry appears as a new visible user turn rather than a
  transparent same-step retry. `keepInbox` preserves already queued input.
- The 10-second idle threshold is currently a Client constant; auxiliary
  requests and requests in automatic-retry backoff are not shown.
- Live-verified on DSH `0.3.0-rc.3`: a click on the stalled model row aborted
  the silent step and the queued retry turn reached the Agent and resumed work
  (see `docs/VERIFICATION.md`).

## [1.0.0] - 2026-12-15

First public release.

### Added

- A session-scoped **Running tool calls** dock in the supported
  `conversation.input.dock` slot, listing every dispatched running call
  (including nested PTC subcalls) with its wire tool name, full call id,
  argument summary, optional **Nested** tag and per-call **End** button.
- **View code** action that fetches the active call's code/command or formatted
  input JSON on demand, plus a **Live output** section for job-backed built-in
  `bash`/`pwsh` calls, refreshed while the panel is open.
- Per-call `AbortController` in a `tools/execute` wrapper, fused with upstream
  caller, timeout and Agent signals. Ending a call never aborts siblings or the
  Agent turn.
- Structured `ManualBrakeStopError` / `USER_MANUAL_STOP` failed tool result
  with an explicit, durable next-step notice context
  (`source.kind = "manual-brake"`, `source.form = "notice"`), forwarded from
  nested PTC subcalls to the enclosing program result.
- Owner-only exact Fetch routes under `/api/local/dsh-manual-brake` for
  `status`, `detail` and `stop`, using DSH's authenticated Connection carrier.
- Localized bundle metadata and UI copy for `en`, `zh`, `ja`, `es`, `fr`,
  `de`, `ru` and `pt`; an original stop-sign icon.
- 22 Node tests covering registry isolation, signal fusion, notice context,
  route validation, real child-process termination, nested call isolation and
  live-output correlation/bounds.
- Project documentation: README (English and Chinese), architecture,
  verification record, contributing guide, security policy and CI workflow.

### Changed

- Earlier development versions positioned an overlay against the tool-card DOM
  (`data-chat-call-id`). That coupling was removed; the Client now uses only
  supported React slots and authenticated Fetch routes.
- The dock row spans the available width: the summary flexes, the full call id
  is shown, and the action buttons stay on the right.

### Security

- The Client never reads, measures or mutates another plugin's DOM.
- Status/detail/stop handlers are reachable only through the owner-authenticated
  shared API carrier; no plugin data leaves the local Host.
