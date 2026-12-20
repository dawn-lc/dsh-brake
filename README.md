# dsh-manual-brake

[![npm](https://img.shields.io/npm/v/dsh-manual-brake.svg)](https://www.npmjs.com/package/dsh-manual-brake)
[![CI](https://github.com/dawn-lc/dsh-manual-brake/actions/workflows/ci.yml/badge.svg)](https://github.com/dawn-lc/dsh-manual-brake/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Manual brake for DeepSeek Harness (DSH): stop one running tool call from the
composer without cancelling the rest of the Agent turn, or end a long-silent
main model request and ask the Agent to retry it.

A session-scoped **Running tool calls** dock always stays directly above the
message composer; it does not hide itself while idle. When nothing is active it
shows a short neutral note (`No active tool calls or stalled model requests.`).
Every active call has its own row with **View code**, **Options**, and **End**
buttons.

- **View code** fetches the call's current code/command on demand, shows it in
  a read-only panel with the full input JSON fallback for non-code tools, and
  refreshes **Live output** while the panel is open.
- **End** stops only the clicked call and sends a neutral, factual notice by
  default. **Options** can explicitly send a follow-up request (retry or do not
  retry) and an optional quoted note.
- **Stalled model requests**: when a main model request has produced no new
  output for 10 seconds, the dock shows a **Model request** row with its
  provider/model, silent seconds and an **End & retry** button. That action
  cancels the current Agent turn and queues a visible follow-up turn asking the
  Agent to retry from the existing conversation history.
- The Client is **DOM-free**: it uses the supported
  `conversation.input.dock` slot and authenticated Fetch routes only. There are
  no DOM selectors, measurements, portals, observers or positioning tricks.

Read this in [Chinese](README.zh.md).

## Install

### From npm (recommended)

Install package [`dsh-manual-brake`](https://www.npmjs.com/package/dsh-manual-brake)
with DSH's Plugin Manager (**Plugins → Add plugin**). The bundle targets DSH
`^0.3.0-rc.2` (verified on `0.3.0-rc.2` and loaded on `0.3.0-rc.3`) and is an
ESM package with no runtime npm dependencies.

If you manage a DSH profile manually, the package is a standard DSH bundle:
add `dsh-manual-brake` to the profile's bundle list (Plugin Manager performs
this step and the package installation for you).

### From a local checkout

```text
git clone https://github.com/dawn-lc/dsh-manual-brake.git
```

Point **Plugins → Add plugin** at the repository directory. After changing
files, recompose the enabled `manual-brake` row (for example with
`plugin_manager set_plugin` on `include:manual-brake`); Client changes reach
open pages through Client HMR.

### Requirements

- DeepSeek Harness `^0.3.0-rc.2` (declared via `engines.dsh`).
- The standard `conversation.input.dock` Client slot from
  `@deepseek-ai/dsh-client-ui-conversation`, the Locale service, and the
  Host `tools` + `connection.fetch` services.

No additional npm packages are installed at runtime.

## Use

1. Ensure **Manual brake for tool calls and model requests** is enabled in
   **Plugins**.
2. Start a tool call. For the current Session, a **Running tool calls** card
   appears directly above the composer. Each row shows the wire tool name, an
   argument summary, the full call id and — for PTC subcalls — a **Nested**
   tag. Each row spans the dock width; the summary flexes into available space
   and only ellipsizes when the width is actually tight.
3. Click **View code** to inspect the call before deciding:
   - **Call code / input** shows the command/script/code for executable tools
     and formatted JSON arguments for other tools;
   - **Live output** shows job-backed shell output and refreshes about every
     0.7 s while the panel is open;
   - Click **Hide code** to collapse the panel.
4. **End** stops the call with a neutral, factual notice by default. Click
   **Options** first only when you want to send an explicit follow-up request:
   choose **Retry this call**, **Do not retry this call**, or leave **Nothing
   specific (default)**, and optionally add a short note (up to 280
   characters). The choice applies when you press **End** for that call. The
   plugin never infers a reason, a prohibition on retrying, or a retry request
   from an ordinary End click.
5. Click **End** to stop that call. The button changes to
   **Stopping…** until the call settles; then its row disappears
   and the normal transcript shows the failure. The Agent receives the
   structured `ManualBrakeStopError` tool result plus the durable notice.

Parallel calls and nested PTC subcalls each have independent rows and buttons.
Preparing calls, calls waiting for approval, finished calls and historical
calls are not listed. A click on a call that settles between a poll and the
click shows an inline "no longer running" message instead of retrying. After
the last row disappears the dock itself remains visible and switches back to
its idle note; only the activity rows are removed.

6. When a **main** model request has produced no new stream output for 10
   seconds, the dock shows **Stalled model request** with the provider/model,
   the silent seconds and an **End & retry** button. Clicking it ends the
   current Agent turn (cancelling the in-flight model request) and queues a
   visible follow-up user message asking the Agent to retry from the existing
   conversation history. The retry runs as the next turn once the cancelled
   turn reaches quiescence.

A streamed tool call that is still waiting for its arguments never enters
`tools/execute`, so it has no per-call End button. If its model request stays
silent for the threshold, it is covered by **Stalled model request** instead:
the action ends the stalled generation and asks for a retry rather than
pretending to terminate a tool process that was never started.

## UI placement: why the controls are above the composer

DSH `0.3.0-rc.2` has no per-tool-call action slot. The only card-level slots
are `tool.call.toolview` (keyed whole-view replacement) and `tool.call.images`
(the image gallery); no per-call action slot or HOC wrapper exists. An earlier
development version positioned an overlay against `data-chat-call-id`; that
DOM coupling was removed.

The session-scoped `conversation.input.dock` list slot is the supported,
upgrade-resilient place for controls that act on the active Session. The visual
tradeoff is deliberate: buttons sit above the composer instead of inside each
card. Putting an End action inside every card requires an upstream action slot
in `@deepseek-ai/dsh-client-ui-tool` (for example `tool.call.actions`), which
this plugin would adopt as a second renderer when available.

## What the Agent receives

The ended call becomes a normalized failed tool result:

- structured error name `ManualBrakeStopError`, code `USER_MANUAL_STOP`;
- default text stating only facts: the tool call was stopped at the user's
  request before a usable result was returned, cancellation is cooperative,
  cleanup is not confirmed, and partial side effects may remain. It does not
  say why the user stopped or whether retrying is allowed;
- a durable additional notice context with
  `source.kind = "manual-brake"`, `source.form = "notice"` and a bounded
  summary. The PTC bridge forwards this context from a stopped nested subcall
  to the enclosing program result even when the program catches the rejection;
- an optional, explicit follow-up statement only when selected in **Options**:
  `stop-and-retry` asks the user's explicit retry request to be honored as a
  new action (side effects remain unconfirmed); `do-not-retry` records the
  user's explicit request not to retry unless asked again. A supplied note is
  trimmed to at most 280 characters and quoted as a user-supplied reason; it is
  never rewritten into an intent the user did not select.

The Agent turn's own cancellation signal is never aborted, so parallel siblings
and the next model step remain active. Each call's manual signal is fused with
the existing caller, timeout and Agent signals, preserving timeout enforcement.
The per-call `AbortError` reason carries the structured stop request
(`version`, `requestId`, `origin`, `actor`, `intent`, optional `userNote`,
`requestedAt`) for cooperative tools and diagnostics.

**First-abort attribution matters.** If the upstream timeout, Agent
cancellation, or parent signal aborted before the manual request, `/stop`
returns `409 already_cancelling`; the native cancellation result and wording
are preserved and no manual notice is attached. Only a manual request that
wins the first-abort race finalizes the call as a user-requested stop. Even
then, the plugin reports only that the user requested a stop and that it
finalized the result; it does not claim the request caused every effect inside
the tool.

For a stalled main model request, **End & retry** calls DSH's public
`Agent.cancel({ kind: 'user' }, { keepInbox: true })` and then
`Agent.followup(...)` with a new user message:

> A previous main model request produced no new output for a long period and
> was ended at the user's request. The user explicitly asked you to retry it.
> Retry the model request now using the existing conversation history.

The cancelled turn ends with DSH's normal user-cancellation record, not
`ManualBrakeStopError`. Already queued input is preserved by `keepInbox`; the
retry instruction is appended as a visible user message and starts a new turn.

## Live output and code support

| Tool kind | View code shows | Live output while running |
| --- | --- | --- |
| Built-in `bash` / `pwsh` | the command | **Yes** — read from the job output ring (matched by Session, tool kind, exact command and start time) |
| `run_code` / `cua_run_code` | the program `code` | No — DSH exposes output only when the program returns; the panel says so |
| Custom shell-like tools (e.g. `fl_bash`) | `command` when present, else formatted JSON | No — the tool does not expose a streaming channel; the panel says so |
| Other built-in / MCP / custom tools | formatted JSON arguments | No generic streaming channel in DSH; the panel says so |

Only the most recent 32 KiB of live output is shown, with a truncation note;
call input is bounded at 64 KiB. A generic non-shell tool's output appears in
the normal transcript when its result commits, not in this live panel.

## Privacy and security

- No external network requests are made by the plugin. The Client calls only
  same-origin exact Fetch routes under `/api/local/dsh-manual-brake`:
  - `GET /status` — active calls in the registry (call id, tool name, summary,
    timing/status);
  - `POST /detail` — on-demand code/input and, when available, live output of
    one active call;
  - `POST /stop` — cancel one active call; optional `intent`
    (`stop` | `stop-and-retry` | `do-not-retry`) and `note` (string, at most
    280 characters after trimming) are strictly validated; missing fields mean
    plain stop;
  - `POST /model-retry` — end a matched active main model request's turn and
    queue the explicit retry follow-up.
- The routes are registered through DSH's authenticated Connection carrier,
  which admits only owner peers; unauthenticated probes are rejected with
  `401`. Call ids, code and output never leave the local DSH host through this
  plugin.
- Live call state is in memory and belongs to one Host process. Restarting DSH
  clears it. Nothing is written to disk by this plugin and no credentials or
  configuration are stored.
- Stopping a call aborts only its per-call signal. It does not approve or grant
  authority and is not exposed as a model-callable tool; the controls are
  user-only UI.

## Limits

- **Cooperative cancellation.** Process-backed tools such as built-in shell
  tools terminate their children in response to `AbortSignal` (the local
  Windows subprocess provider uses `taskkill /T /F`). Same-process JavaScript
  cannot be force-killed by a plugin; a tool that ignores its abort signal may
  take longer to settle, and its row stays in **Stopping…** until it does.
- **One call at a time per click.** Parallel siblings and the Agent turn remain
  live. Ending a parent program also cancels its running subcalls through the
  program runtime's own cancellation; those subcalls are not separately marked
  as manual stops unless the user clicked their own End button.
- **End is a request, not proof of causation or cleanup.** An ordinary End
  reports a user-requested stop and a finalized manual result, with no motive
  inference and no default ban on retrying. If the tool body throws after a
  manual request won the abort race, the result still states only that the
  plugin finalized a user-requested stop; cleanup remains unconfirmed. A
  manual click that loses to an upstream abort receives `already_cancelling`
  and never overwrites the native cancellation result.
- **No buttons inside cards.** See [UI placement](#ui-placement-why-the-controls-are-above-the-composer).
- **Active calls only.** Calls that have not entered dispatch (preparing,
  waiting for approval) and already-settled calls are not listed.
- **End & retry is turn-level, not per-attempt.** DSH offers no public
  request-scoped abort; cancelling the current turn (`Agent.cancel`) is what
  promptly aborts the adapter stream. The retry therefore appears as a new
  visible user turn rather than a transparent same-step retry, and anything
  else in the interrupted turn stops with it. Queued input is preserved.
- **Only main model requests are tracked.** Auxiliary calls that declare a
  `purpose` (session titles, timeline reports, compaction) are not listed.
  A request must be silent for 10 seconds before its row appears; any new chunk
  resets the timer and hides the row. Requests that have already settled cannot
  be acted on (`409 not_running`).
- **Tool End makes no model-request or prompt changes** beyond the failed tool
  result and notice context. Only model **End & retry** adds the visible retry
  instruction user message described above.
- **The dock never auto-hides.** It has no active/idle visibility toggle: with
  zero calls and zero stalled requests it renders the localized idle note in
  all eight languages, so its position above the composer is stable.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No dock while a tool is running | Confirm the bundle is enabled, the page has picked up the Client update, and the call has actually entered dispatch (preparing/approval calls are not listed). |
| **View code** says the input could not be loaded | The call may have settled between the poll and the click; keep the row open only while it is active and retry. |
| Output says live output is unavailable | The running tool is not job-backed `bash`/`pwsh`; wait for its normal result or use the built-in shell tool for streaming commands. |
| Button stays on **Stopping…** | The tool body has not reached quiescence yet. Some non-cooperative in-process tools cannot be hard-killed; use DSH's turn stop control as a fallback. |
| A preparing tool call has no End button | Preparing calls are not dispatched tool calls. Once its main model request has been silent for 10 s, use the separate **End & retry** model row. |
| No **Stalled model request** row during a long wait | The row appears only for main requests without a `purpose` after 10 s without any new stream chunk; auxiliary title/timeline requests are excluded. If the request just ended or a retry attempt is in its backoff delay, there is no active row. |
| **End & retry** reports the request is no longer running | The request settled or its stream resumed and reset the idle timer before the click. Nothing was cancelled; use the new state shown in the transcript. |
| **End** reports the call is already being cancelled | The upstream timeout, Agent, or parent program signal aborted first. Wait for the native cancellation result; no manual notice was attached. |
| The Agent received a different follow-up than expected | Check **Options** before clicking End: defaults state no follow-up or reason; explicit **Retry this call**, **Do not retry this call**, and the optional note are sent as separate statements. |
| English UI was not observed in a particular language | Locale dictionaries exist for `en`, `zh`, `ja`, `es`, `fr`, `de`, `ru`, `pt`; missing browser/OS locale falls back through DSH's locale chain. |

## Development

```sh
git clone https://github.com/dawn-lc/dsh-manual-brake.git
cd dsh-manual-brake
npm test
npm pack --dry-run
```

The 48 Node tests cover per-call registry isolation, call-input formatting and
bounds, live-output correlation/bounds, signal fusion preserving upstream
timeout/Agent cancellation, first-abort attribution and listener cleanup,
factual cancellation copy, explicit intent/note validation and rendering,
main model-request tracking and idle timing, stream pass-through and cleanup,
stop-and-retry cancel/follow-up wiring, authenticated route validation, Host
wiring, real child-process termination, nested PTC-style isolation/context
attachment, and the client locale/DOM-free contract, including a renderer-level
check that the dock still renders its idle note when nothing is active.

```text
index.js                 Host plugin: tool wrapper, model watch + routes
client.js                DOM-free React dock in conversation.input.dock
src/brake.js             per-call registry, signal fusion, stop result builder
src/live-output.js       optional job-backed live output reader
src/model-requests.js    main llm/stream tracking with idle timestamps
src/stop-request.js      explicit stop intent/note validation and structured request
src/routes.js            exact Fetch handlers (status, detail, stop, model-retry)
src/protocol.js          paths, codes, copy
locale/*.json            metadata for 8 locales
cordis.patch.yml         bundle insertion row (id: manual-brake)
icon.svg                 original stop-sign icon
test/*.test.js           Node test suite
docs/VERIFICATION.md     live verification record and limits
docs/CANCELLATION-NOTICE.md  cancellation notice semantics: analysis and proposal (Chinese)
docs/DSH-TOOL-CALL-IMPACT.md  DSH 0.3.0-rc.4 tool-call change impact audit (Chinese)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks and pull-request
expectations, [CHANGELOG.md](CHANGELOG.md) for release history, and
[SECURITY.md](SECURITY.md) for vulnerability reporting. Design details and
failure modes are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the live
verification record is in [docs/VERIFICATION.md](docs/VERIFICATION.md).
Two Chinese background notes are saved separately: [cancellation notice
semantics and implemented improvements](docs/CANCELLATION-NOTICE.md) (landed
in `1.2.0`), and the [DSH `0.3.0-rc.4` tool-call change impact
audit](docs/DSH-TOOL-CALL-IMPACT.md).

## Support

- Issues and feature requests:
  <https://github.com/dawn-lc/dsh-manual-brake/issues>
- Source and releases:
  <https://github.com/dawn-lc/dsh-manual-brake>
- npm package:
  <https://www.npmjs.com/package/dsh-manual-brake>

When reporting a bug, include DSH version, OS, the affected tool name (not its
secrets), and whether the problem is in the dock, View code, live output, or
cancellation. Do not include API keys or full sensitive commands in issues.

## License

[MIT](LICENSE) © dawn-lc. The icon is an original work in this repository.
