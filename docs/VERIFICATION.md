# Verification record

Initial tool-call verification: installed Desktop profile, DSH `0.3.0-rc.2`,
2026-12-15 (Asia/Shanghai). Temporary `.scratch/` test markers were used for
the live runs and removed after the values below were recorded. The `1.1.0`
model-request feature was added on 2026-12-17 against DSH `0.3.0-rc.3`; the
`1.2.0` cancellation-notice/options work was done on 2026-12-21 against the
installed DSH `0.3.0-rc.4`. Verification sections below identify which version
was exercised; live-click evidence recorded under older versions predates the
`1.2.0` wording and first-abort changes.

## Automated checks

```text
npm test
ℹ tests 48
ℹ pass 48
ℹ fail 0
```

Coverage includes per-call registry isolation, snapshot display hints, call
input formatting and bounds, live-output correlation and bounds, signal fusion
preserving upstream timeout/Agent cancellation, bounded notice context,
owner-only route validation, Host plugin wiring, a real spawned child process
killed through the wrapper, nested PTC-style isolation with attached notice
context, the `/detail` route, model-request tracking/idle timing, stream
pass-through and cleanup, retry route validation, and Host cancel/follow-up
wiring, first-abort attribution and listener cleanup, factual cancellation
copy, explicit intent/note validation and rendering, the persistent idle dock,
and the client locale/DOM-free contract.

`npm pack --dry-run` is used before publishing to confirm the package contains
the runtime files, locale JSON, icon, docs, README files and license, but not
tests or local scratch.

## Client is DOM-free

`client.js` registers a session-scoped entry in the supported
`conversation.input.dock` slot. It has no selectors, DOM measurements,
positioning, portals, observers, animation frames, or `document`/`window`
listeners. Its only globals are the module-loader bootstrap, React, `fetch`,
`setTimeout`, `setInterval`, and `clearTimeout`/`clearInterval`.

After final reload, live `cordis_inspect` of `conversation.input.dock`
reported the occupant:

```text
id: manual-brake.active-calls
order: 40
priority: 0
active: true
```

The earlier `shell.overlay` registration and `@deepseek-ai/dsh-client-ui-layout`
dependency were removed. `package.json` orders the Client after
`@deepseek-ai/dsh-client-ui-conversation`, which owns the input dock.
`client.js` only uses the dock's standard `sessionId` prop for filtering; it
does not read tool-card DOM.

The only card-level slots in DSH `0.3.0-rc.2` are `tool.call.toolview` (keyed
whole-view replacement) and `tool.call.images`; no per-call action slot or HOC
wrapper exists. Placing controls in the composer dock is the deliberate
supported-slot alternative to DOM coupling.

## Live user-click tests

The test procedure was stated to the user before launching each call; the user
clicked the controls themselves. No CUA/operator automation was used for these
final checks.

### Dock End button with a process-backed call

- The Agent's `fl_bash` call `call_00_mQFnHU82jzZImE8Pm92q8357` was configured
  to run for **60 seconds** and write the survivor marker only at completion.
- `tool/call` seq 1858: `2026-12-14T21:31:17.171Z`.
- `tool/result` seq 1859: `2026-12-14T21:31:22.906Z` — **5.735 s** after start,
  54.3 s before the command would have finished. The committed failure is
  `error: {name: "ManualBrakeStopError", code: "USER_MANUAL_STOP"}` with the
  manual-stop copy.
- `agent/inbox/spliced` seq 1860 at `21:31:22.908Z` and `user/message` seq 1864
  at `21:31:22.978Z` carried the next-step `manual-brake` notice.
- Temporary markers: start `1797283877252` (`21:31:17.252Z`), child PID
  `8684`. Checks at 20.77 s, 53.05 s and 68.79 s (past the 60 s deadline)
  showed the survivor file **absent** and PID `8684` **dead**.
- The Agent received the failure and notice in context, confirming that the
  user's dock click ended the call and notified the Agent.

### View code, live output and layout feedback

- The user opened **查看代码** on active tool calls and supplied real UI
  screenshots. Feedback led to two accepted UI changes:
  1. the row previously sized to content and abbreviated the call id; it now
     spans the dock width, lets the summary flex into available space, shows
     the full call id and keeps its buttons on the right;
  2. **查看代码** now opens the on-demand call-input panel; **运行输出** was added
     afterwards and refreshes while the panel is open.
- The detail endpoint was exercised live: the user expanded View code on a
  running call after the Host reload and the panel showed the full command.
- For live output, the user tested a built-in `pwsh` command that emitted a
  line every two seconds for up to 90 seconds and confirmed the result was
  perfect. The job-backed output path is unit-tested for exact job matching,
  tail truncation and loss reporting. A call to `fl_bash` (not job-backed) shows
  the documented "live output unavailable" note instead.
- The user then ended that `pwsh` test through **结束**; the tool result was the
  manual-stop failure and notice context.

## Other reviewed behavior

- Historical 1.0.0/1.1.0 live runs used the earlier manual-stop wording. The
  `1.2.0` default copy instead states that the user requested a stop, that the
  per-call signal fired, that the plugin finalized the result, and that cleanup
  is not confirmed. It no longer claims termination or forbids retry.
- Each button's accessible name includes the wire tool, full call id,
  nested/root distinction and argument summary; the tooltip includes the full
  call id and summary so parallel calls are distinguishable.
- Stop and detail requests have a 10 s timeout. Stop requests use per-row busy
  state and transient status-poll failures keep the last confirmed rows.
- `status`, `detail`, `stop` and `model-retry` are owner-only under the shared connection's
  exact Fetch carrier; unauthenticated requests return `401`.
- Preparing, approval-waiting, settled and historical calls are not listed as
  active; a stale stop returns `not_running` and shows inline feedback.

## 1.2.0 cancellation notice, first-abort, and explicit options

- Implementation follows `docs/CANCELLATION-NOTICE.md` stages 1 and 2. The
  structured error identity remains `ManualBrakeStopError` /
  `USER_MANUAL_STOP`; stage 3 (unifying with DSH `ABORTED`) was intentionally
  not done.
- `npm test`: **48 passed, 0 failed**. New coverage: default factual tool
  result/notice text (no motive inference, no unconditional "do not retry");
  explicit `stop-and-retry` / `do-not-retry` rendering; JSON-quoted
  `userNote` with whitespace trim, newline/quote escaping and 280/281-char
  boundary; strict route validation of intent/note; `AbortError` name with
  `reason.stopRequest`; registry upstream-already-aborted and upstream-before-
  stop races returning `already_cancelling`; manual-first attribution
  unaffected by a later upstream abort; manual-first finalization when the
  body throws; upstream removal on `finish`/`dispose`; PTC nested context
  carrying explicit intent/note; and the client contract with all eight locale
  dictionaries, new option controls, no DOM access, and no stale default
  payload fields; a renderer-level check confirms the dock returns its idle
  note (not `null`) when there are no active rows.
- `MODEL_RETRY_TEXT` now states the host-observed long silence as a fact
  before the user's explicit retry request. Existing live-click evidence for
  the model row (1.1.0, DSH `0.3.0-rc.3`) used the earlier wording; the
  cancel/follow-up mechanics are unchanged and covered by tests.
- On 2026-12-21 against installed DSH Desktop/Runtime `0.3.0-rc.4`, the
  workspace bundle was linked into the Desktop profile as
  `dsh-manual-brake@1.2.0` (`pnpm` reported `+ dsh-manual-brake 1.2.0 <-
  D:\code\dsh-manual-brake`). `plugin_manager list_plugins` showed the row
  `{entryId: "include:manual-brake", moduleName: "dsh-manual-brake", enabled:
  true, fiberPhase: "active", patchId: "manual-brake"}`. Live
  `cordis_inspect` of `conversation.input.dock` showed
  `{id: "manual-brake.active-calls", order: 40, priority: 0, active: true}`.
  The profile dependency was `link:D:/code/dsh-manual-brake`, and the linked
  `package.json` reported version `1.2.0`. A new real UI click of the **Options**
  controls and a new live upstream-vs-manual race on `1.2.0` have **not** been
  performed by the user yet; those paths are covered by automated tests and
  static contract checks only. Do not describe the new options panel as
  visually verified until a real DSH run/screenshot confirms it.
- Follow-up dock persistence change: `client.js` never returns `null` merely
  because `calls` and `stalledRequests` are empty; it renders
  `data-manual-brake-idle` with the localized `dock.idle` text in all eight
  locales. `npm test` is 48/48 after the renderer-level contract test. After
  the change, `plugin_manager set_plugin` on `include:manual-brake` returned
  `application: "applied"`; `include:manual-brake` is `enabled: true,
  fiberPhase: "active"`, `conversation.input.dock` still lists
  `manual-brake.active-calls` as `active: true`, and the linked `client.js`
  contains the idle marker with the old empty-return line absent. A fresh
  screenshot of the idle dock was not captured by the agent; visual placement
  in the running page still requires the user's page refresh if HMR has not
  delivered the changed Client file.

## 1.1.0 model-request End & retry

- On DSH `0.3.0-rc.3`, the workspace bundle installed as `dsh-manual-brake@1.1.0`.
  `plugin_manager list_plugins` showed `include:manual-brake` with
  `enabled: true, fiberPhase: "active"`; live `cordis_inspect` showed
  `manual-brake.active-calls` in `conversation.input.dock` with `active: true`.
- The main-request observer and retry Host path are covered by Node tests and
  the fake-Host integration test: only unpurposed requests with a `sessionId`
  are tracked; chunks reset idle time; completion, error and early return clean
  up; `/status` reports `requests`; `/model-retry` validates both identifiers,
  calls `Agent.cancel({ kind: 'user' }, { keepInbox: true })`, calls
  `Agent.followup()` with a `manual-brake` user message containing the retry
  instruction, and refuses idle/foreign/missing Agents with `409` without
  calling either method.
- **Live click verified on DSH `0.3.0-rc.3`** in Session
  `session-defe71b0-6ed9-4ea2-a416-4acb79095558`: a main model request started
  at turn 38 / step 35 (`step/start` seq 14166, `02:16:31.788Z`) and produced
  no further stream events for about 3 minutes 54 seconds. The user clicked
  **End & retry** on the 1.1.0 model-request row:
  - `agent/inbox/spliced` seq 14167 at `02:20:25.570Z`;
  - `assistant/message` seq 14168, `step/end` seq 14169, and `turn/end` seq
    14170 with `reason: { kind: "aborted", reason: { kind: "user" } }`;
  - `turn/start` seq 14171 and `user/message` seq 14174 at
    `02:20:25.725Z` with the `source.kind = "manual-brake"` retry instruction
    (`The previous model request was manually ended ...`; this is the 1.1.0
    wording, refined in 1.2.0 to state the idle fact before the retry ask);
  - the Agent resumed at seq 14176 `02:20:36.326Z` with
    “继续。先把新构建部署并拿到「菜单关着」的布局基线…” and continued with
    new `run_code` calls (seq 14177 onward).
  This confirms the rendered row/button could be operated, the current turn
  was aborted, and a new retry turn reached the Agent and resumed work.

## Remaining limits

- Cancellation is cooperative for in-process tools. A tool that ignores its
  abort signal can take longer to settle, and its row remains **正在结束…**
  until it does; same-process JavaScript cannot be force-killed by a plugin.
- Live output is available only for job-backed built-in `bash`/`pwsh` calls.
  Other tools show code/input and an explicit live-output-unavailable note;
  their output appears in the normal transcript when the call settles.
- Buttons are in the composer dock, not inside each tool card. Moving them
  inside cards requires an upstream action slot in
  `@deepseek-ai/dsh-client-ui-tool`.
- A live click on a nested subcall was not separately performed; nested rows
  and Host isolation/context forwarding are covered by tests and the runtime's
  documented PTC behavior.
- End & retry is turn-level: it uses `Agent.cancel` and queues a new visible
  follow-up user turn. It is not a transparent same-step retry and does not
  produce `ManualBrakeStopError`. Auxiliary requests (`purpose` present) and
  requests in retry backoff are not listed. The 10-second idle threshold is a
  Client constant.
- English-locale UI was not visually toggled; all eight locale dictionaries and
  metadata files were parsed and validated.
