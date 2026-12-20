# Verification record

This file records test results, load checks, and real user observations only.
For design goals, architecture, contracts, and compatibility analysis, see
[DESIGN.md](DESIGN.md).

Verification spans DSH `0.3.0-rc.2` (initial tool-call release), `0.3.0-rc.3`
(model requests, 1.1.0), and `0.3.0-rc.4` (1.2.0 load checks). Older live runs
were performed against older wording and are labeled accordingly.

## Automated checks

```text
npm test
ℹ tests 48
ℹ pass 48
ℹ fail 0
```

Coverage includes per-call registry isolation and finish/dispose cleanup,
snapshot display hints, call-input formatting and bounds, live-output
correlation/bounds, signal fusion with upstream timeout/Agent cancellation,
first-abort attribution and upstream listener cleanup, default factual and
explicit intent/note rendering, stop-option validation and quoting/length
limits, PTC nested context forwarding, route validation and Host wiring, a real
spawned child process terminated through the wrapper, model-request tracking and
idle timing, stream pass-through/cleanup, model-retry cancel/follow-up wiring,
and the client locale/no-DOM contract including the rendered idle dock.

`npm pack --dry-run` is used before publishing to confirm the package includes
the runtime files, locale JSON, icon, docs, both READMEs, and license while
excluding tests and local scratch.

## Client load and no-DOM checks

- The client contract test scans `client.js` and rejects selectors, geometry
  queries, animation frames, observers, `document.`, window listeners, and
  storage access. The Client uses only the module-loader bootstrap, React,
  `fetch`, and timers.
- On DSH `0.3.0-rc.4`, after loading the workspace bundle and recomposing the
  plugin, live `cordis_inspect` of `conversation.input.dock` reported:

  ```text
  id: manual-brake.active-calls
  order: 40
  priority: 0
  active: true
  ```

- `plugin_manager list_plugins` reported `include:manual-brake` with
  `enabled: true`, `fiberPhase: "active"`, and `patchId: "manual-brake"`.
  During the workspace load checks, the Desktop profile dependency was
  `link:D:/code/dsh-manual-brake` and the linked package reported version
  `1.2.0`. After publication the profile was switched to the npm release; see
  [Release verification](#release-verification-2026-12-21).

## Live user-click tests

For these checks the procedure was described to the user, who clicked the
controls in the real DSH UI. No CUA/operator automation was used.

### DSH 0.3.0-rc.2 — End on a process-backed call

- A `fl_bash` call was configured to run for **60 seconds** and write a survivor
  marker only at completion.
- `tool/call` seq 1858: `2026-12-14T21:31:17.171Z`.
- `tool/result` seq 1859: `2026-12-14T21:31:22.906Z`, **5.735 s** after start
  and 54.3 s before the command would have finished. The committed failure was
  `error: {name: "ManualBrakeStopError", code: "USER_MANUAL_STOP"}` with the
  manual-stop copy used by that version.
- `agent/inbox/spliced` seq 1860 at `21:31:22.908Z` and `user/message` seq 1864
  at `21:31:22.978Z` carried the `manual-brake` notice.
- Temporary markers: start `1797283877252` (`21:31:17.252Z`), child PID `8684`.
  Checks at 20.77 s, 53.05 s, and 68.79 s (past the 60 s deadline) found the
  survivor file absent and PID `8684` dead.
- The user's click ended the call, the Agent received the failure and notice,
  and the configured command did not complete.

### DSH 0.3.0-rc.2 — View code, live output, and row layout

- The user opened **查看代码** on active tool calls and supplied real screenshots.
  Two UI changes followed: rows were widened to span the dock with the summary
  flexing and the full call ID visible; **查看代码** opened an on-demand
  call-input panel, to which live output was added.
- The detail endpoint was exercised live: after a Host reload, the user expanded
  View code on a running call and saw the full command.
- The user ran a built-in `pwsh` command that emitted a line every two seconds
  for up to 90 seconds and confirmed the live output looked correct. A
  non-job-backed `fl_bash` call showed the documented "live output unavailable"
  note instead.
- The user ended that `pwsh` test through **结束**; the tool result was the
  manual-stop failure with the notice context.

## DSH 0.3.0-rc.3 — 1.1.0 model-request End & retry live check

- The workspace bundle loaded as `dsh-manual-brake@1.1.0`; the plugin row was
  active and `manual-brake.active-calls` was an active dock occupant.
- In Session `session-defe71b0-6ed9-4ea2-a416-4acb79095558`, a main model
  request started at turn 38 / step 35 (`step/start` seq 14166,
  `02:16:31.788Z`) and produced no further stream events for about 3 minutes
  54 seconds. The user clicked **End & retry** on the model-request row:
  - `agent/inbox/spliced` seq 14167 at `02:20:25.570Z`;
  - `assistant/message` seq 14168, `step/end` seq 14169, and `turn/end` seq
    14170 with `reason: { kind: "aborted", reason: { kind: "user" } }`;
  - `turn/start` seq 14171 and `user/message` seq 14174 at
    `02:20:25.725Z` with a `source.kind = "manual-brake"` message. That message
    used the 1.1.0 wording (`The previous model request was manually ended ...`);
    1.2.0 refined the wording;
  - the Agent resumed at seq 14176 `02:20:36.326Z` and continued with new
    `run_code` calls from seq 14177 onward.
- This confirms the rendered row and button were operable, the current turn was
  aborted, and a new retry turn reached the Agent and resumed work.

## DSH 0.3.0-rc.4 — 1.2.0 checks

- Automated: **48 passed, 0 failed**. Tests added for default vs explicit
  cancellation text, note quoting/escaping and the 280/281-character boundary,
  route validation of intent/note, `AbortError` name with `reason.stopRequest`,
  upstream-already-aborted and upstream-vs-manual races returning
  `already_cancelling`, manual-first finalization when the body throws, upstream
  listener removal on finish/dispose, PTC nested context carrying explicit
  intent/note, all eight locale dictionaries, option controls, no DOM access,
  no stale default payload fields, and an idle dock render that returns its note
  rather than `null`.
- Load check: the workspace bundle was linked into the Desktop profile as
  `dsh-manual-brake@1.2.0` (`pnpm` reported `+ dsh-manual-brake 1.2.0 <-
  D:\code\dsh-manual-brake`). `plugin_manager list_plugins` showed
  `{entryId: "include:manual-brake", moduleName: "dsh-manual-brake", enabled:
  true, fiberPhase: "active", patchId: "manual-brake"}`. Live
  `cordis_inspect` showed `{id: "manual-brake.active-calls", order: 40,
  priority: 0, active: true}` in `conversation.input.dock`. The profile
  dependency was `link:D:/code/dsh-manual-brake`, and the linked package
  reported version `1.2.0`.
- Dock-persistence follow-up: `client.js` no longer returns `null` when both
  `calls` and `stalledRequests` are empty; it renders `data-manual-brake-idle`
  with localized `dock.idle` text. After the change,
  `plugin_manager set_plugin` on `include:manual-brake` returned
  `application: "applied"`; the plugin row remained active, the dock occupant
  remained active, and the linked `client.js` contained the idle marker with the
  old empty-return line absent.
- **Not live-verified for 1.2.0:** a real click of the new **Options** controls,
  a real transcript of the new factual copy or explicit intent/note, a real
  timeout/Agent cancellation race producing the "already being cancelled"
  message, and a screenshot of the idle dock. Those paths are covered by
  automated tests and static/linked-file checks only. The options panel should
  not be described as visually verified until a real DSH click or screenshot
  confirms it.

## Release verification (2026-12-21)

- **Git and CI.** `main` was pushed from `60ee935` to `d444982`
  (`Separate user documentation from the single design document`), and the
  GitHub Actions `CI` run for that push completed with conclusion `success`
  (run id `50661778407`). An annotated tag `v1.2.0` points to `d444982`
  (tag object `265eea4e698a09b22d7c03cdd5b312a75cafb753`) and is present on
  `origin`.
- **GitHub Release.** `dsh-manual-brake 1.2.0` was published at
  `https://github.com/dawn-lc/dsh-manual-brake/releases/tag/v1.2.0`
  (`isDraft: false`, `isPrerelease: false`, `targetCommitish: "main"`). The
  first `gh release create --target d444982` call failed with HTTP 422 because
  the tag already existed; creating the release from the existing tag without
  `--target` succeeded.
- **npm.** `npm publish --access public --registry=https://registry.npmjs.org/`
  published `dsh-manual-brake@1.2.0` from commit `d444982` after browser
  authentication. The registry reports:

  ```text
  version = '1.2.0'
  dist-tags.latest = '1.2.0'
  dist.tarball = 'https://registry.npmjs.org/dsh-manual-brake/-/dsh-manual-brake-1.2.0.tgz'
  ```

  The publish output listed 27 tarball files, shasum
  `0f8dd51ca726b186f90d1aafa5b4870ac6c3c4af`, including
  `docs/DESIGN.md`, `docs/VERIFICATION.md`, both READMEs, and the runtime
  modules. The initial `npm view` calls right after publish still returned
  `1.1.0`; after registry propagation they returned `1.2.0` and `latest:
  1.2.0`.
- **Installed release package.** The Desktop profile was switched from the
  workspace link to the published package: `plugin_manager remove_bundle`
  removed the `link:D:/code/dsh-manual-brake` dependency, then
  `plugin_manager install_bundle` with `dsh-manual-brake@1.2.0` reported
  `+ dsh-manual-brake 1.2.0` and `application: "applied"`. The profile
  dependency is now `"dsh-manual-brake": "1.2.0"`; the installed package
  resolves to `C:\Users\dawnlc\.dsh\profiles\desktop\node_modules\dsh-manual-brake`
  (not the workspace link) and reports version `1.2.0` with the new package
  description. The installed files include `docs/DESIGN.md`,
  `docs/VERIFICATION.md`, `src/stop-request.js`, and the idle-dock marker in
  `client.js`; the removed old architecture/analysis files are absent.
- **Loaded plugin after switch.** `plugin_manager list_plugins` showed
  `include:manual-brake` with `enabled: true`, `fiberPhase: "active"`,
  `moduleName: "dsh-manual-brake"`, `patchId: "manual-brake"`. Live
  `cordis_inspect` of `conversation.input.dock` still listed
  `{id: "manual-brake.active-calls", order: 40, priority: 0, active: true}`.
- **Still not live-clicked on 1.2.0:** the **Options** panel, the new factual
  copy in a real transcript, an upstream-vs-manual cancellation race, and an
  idle-dock screenshot remain unverified in a real UI click. The published
  package load check above does not change that.

## Version compatibility audit (rc.4)

- During the audit baseline (1.1.0), `npm test` passed 31 tests. An isolated
  smoke test drove the plugin exports with a Bash argument omitting
  `description`: the title and `detail.code` fell back to the command text, and
  a simulated matching Bash Job produced `detail.output.available === true`
  with the expected text. This was an isolated function check, not a real UI
  call.
- A `run_code` call was cancelled through End on the rc.4 instance and returned
  the `[manual-brake]` notice, confirming the plugin loaded and the wrapper's
  single-call cancellation path worked on that call.
- rc.4 PTC nested-call UI behavior and model End & retry were not re-run live;
  those paths rely on the rc.2/rc.3 live records above, Node tests, and source
  comparison. The full source comparison and impact table are in
  [DESIGN.md §10](DESIGN.md#10-dsh-版本影响审计摘要rc4).

## Remaining verification gaps

- A live click on a nested subcall was not performed separately; nested rows,
  isolation, and context forwarding are covered by tests and the runtime's
  documented PTC behavior.
- The English-locale UI was not visually toggled; all eight locale dictionaries
  and metadata files were parsed and validated.
- The 1.2.0 live gaps listed above remain open until the user exercises those
  controls in the running DSH page.
