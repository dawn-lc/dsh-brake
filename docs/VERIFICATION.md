# Verification record

This file records test results, load checks, and real user observations only.
For design goals, architecture, contracts, and compatibility analysis, see
[DESIGN.md](DESIGN.md).

Verification spans DSH `0.3.0-rc.2` (initial tool-call release), `0.3.0-rc.3`
(model requests, 1.1.0), `0.3.0-rc.4` (1.2.0 load checks), and
`0.4.0-alpha.1` (1.3.0 compatibility checks and 1.4.0 configuration checks).
Older live runs were performed against older wording and are labeled accordingly.

> Package-name note: the records below preserve the package, repository, module
> and route names that were in use when each check ran. From `2.0.0` the npm
> package and repository are named `dsh-brake`; the Client module id, route
> base and config registration key use `dsh-brake`, while the bundle row id
> and configForms namespace remain `manual-brake`.

## Automated checks

```text
npm test
ℹ tests 56
ℹ pass 56
ℹ fail 0
```

Coverage includes per-call registry isolation and finish/dispose cleanup,
snapshot display hints, call-input formatting and bounds, live-output
correlation/bounds including DSH 0.4 attached foreground jobs, signal fusion with upstream timeout/Agent cancellation,
first-abort attribution and upstream listener cleanup, default factual and
explicit intent/note rendering, stop-option validation and quoting/length
limits, PTC nested context forwarding, route validation and Host wiring, a real
spawned child process terminated through the wrapper, model-request tracking and
idle timing, stream pass-through/cleanup, model-retry cancel/follow-up wiring,
the Config schema, live Host preference reads, the client config page and
configForms binding, and the client locale/no-DOM contract including the
rendered idle dock.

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

- Automated at 1.2.0: **48 passed, 0 failed** (49 at 1.3.0, see below). Tests added for default vs explicit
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
  [DESIGN.md §10](DESIGN.md#10-dsh-版本兼容性审计摘要).

## DSH 0.4.0-alpha.1 — 1.3.0 compatibility checks

- **Version found.** Running Host `Runtime.getVersion` returned
  `0.4.0-alpha.1`; the Desktop/runtime manifests and `@deepseek-ai/dsh` CLI
  manifest were also `0.4.0-alpha.1`. At baseline the published/installed
  `dsh-manual-brake@1.2.0` declared `engines.dsh: ^0.3.0-rc.2`. The plugin
  manager pnpm log reported it as incompatible with `0.4.0-alpha.1` and
  profile startup denied it until an exemption; `list_plugins` had no
  `include:manual-brake` row and `conversation.input.dock` had no plugin
  occupant.
- **Adapted package.** 1.3.0 declares
  `engines.dsh: ^0.3.0-rc.2 || ^0.4.0-alpha.1`. The workspace link loaded on
  the live `0.4.0-alpha.1` instance without an engine exemption: install
  reported `+ dsh-manual-brake link:D:/code/dsh-manual-brake` with no
  `dsh-manual-brake` incompatibility warning; `list_plugins` showed
  `include:manual-brake` `enabled: true`, `fiberPhase: "active"`,
  `patchId: "manual-brake"`. The bundled semver check accepts
  `0.3.0-rc.2`, `0.3.0-rc.4`, `0.3.0`, `0.3.9`, `0.4.0-alpha.1`,
  `0.4.0-alpha.2`, `0.4.0`, `0.4.9`, and rejects `0.5.0-alpha.1`, `0.5.0`,
  `0.2.9`. Live `cordis_inspect` of
  `conversation.input.dock` listed
  `{id: "manual-brake.active-calls", order: 40, priority: 0, active: true}`.
- **Routes on the live instance.** Unauthenticated local probes of
  `GET /api/local/dsh-manual-brake/status` and `POST /stop` against the
  running 0.4 desktop server returned `401 Unauthorized` with `no-store`;
  owner admission is exercised by the loaded UI and route/Host tests.
- **Automated.** `npm test`: **49 passed, 0 failed**, including the new
  regression case where the raw job list contains an `attached: true`
  foreground `pwsh` job and live output still matches and reads it. The CSS
  variables used by the dock were found in installed 0.4 client styles, and
  all theme variables queried through `Theme.listTokens` (`--dsw-alias-*`)
  remain available.
- **Runtime probe (temporary, removed before commit/release).** Local trace
  lines were appended from a temporary Host probe and a temporary
  `model-requests` trace on the live 0.4.0-alpha.1 instance, then the probe
  edits were reverted with `git restore` and the scratch directory was
  removed after recording:

  - A real built-in `pwsh` call (`call_00_ywg3eipk1q1eh4zl10s2akml`) was
    observed at `tools/execute`. At about 0.7 s it matched raw job
    `pwsh-f3ac1def9c9c49fe` with `kind: "pwsh"`, the exact command as label,
    and `attached: true`. `readLiveToolOutput` returned 24 characters
    without truncation, preview `manual-brake-0.4-early\r\n`.
  - The same trace saw `llm/stream` main-request begin/finish pairs on
    0.4.0-alpha.1 (6 begins and 5 finishes in the probe window; the final
    active request was the current turn). This confirms observation hooks
    fired, not that a timed 10-second model UI row was clicked.

- **Not verified on 0.4.0-alpha.1.** No real UI click of **Options**, real
  cancellation race, or screenshot of the idle dock was performed for 1.3.0;
  the probe checked hook/runtime compatibility only. Those UI paths remain in
  the gaps below and are covered by automated tests. Other installed
  third-party plugins (for example `dsh-fingerprint-lab` and
  `dsh-model-request-retry`) printed their own engine warnings; they are
  unrelated to this package.

## Release verification (2026-12-24) — 1.3.0

- **Remote integration.** The first `git push origin main` after the local
  1.3.0 commit was rejected because `origin/main` had advanced to `f454414`
  (`chore: relicense to MITNC-1.0`), which changes `LICENSE`, the license badge
  and footer in both READMEs, and `package.json` `license` to
  `SEE LICENSE IN LICENSE`. The local compatibility commit was rebased onto
  `f454414` (new SHA `af6fdc5`); no force-push was used. `main` then pushed as
  `f454414..af6fdc5`.
- **Post-rebase checks.** `npm test`: **49 passed, 0 failed**. `npm pack
  --dry-run`: `dsh-manual-brake@1.3.0`, 27 files, 73,648 bytes, shasum
  `a2a26288dd516d6bbf5a2f3b1a61ee81b63493af`, including the updated
  `LICENSE` (MIT + NO CLAUDE License, MITNC-1.0). CI run `51465361575` for
  `af6fdc5` completed with conclusion `success`.
- **npm publication.** `npm publish --access public
  --registry=https://registry.npmjs.org/` published `dsh-manual-brake@1.3.0`
  from the rebased commit after browser authentication. The publish output
  listed 27 files, package size 73.6 kB, shasum
  `a2a26288dd516d6bbf5a2f3b1a61ee81b63493af`. After registry propagation
  `npm view` returned:

  ```text
  version = '1.3.0'
  dist-tags.latest = '1.3.0'
  dist.tarball = 'https://registry.npmjs.org/dsh-manual-brake/-/dsh-manual-brake-1.3.0.tgz'
  engines.dsh = '^0.3.0-rc.2 || ^0.4.0-alpha.1'
  license = 'SEE LICENSE IN LICENSE'
  ```

- **Tag and GitHub Release.** Annotated tag `v1.3.0` (tag object
  `7cb883375754ca6ff903d3e54639193392a3109e`) points to
  `af6fdc5e9a67aa9de5503baf19415bd95df71f67` and was pushed to `origin`.
  Release `dsh-manual-brake 1.3.0` is published at
  `https://github.com/dawn-lc/dsh-manual-brake/releases/tag/v1.3.0`
  (`isDraft: false`, `isPrerelease: false`, `publishedAt:
  2026-12-23T23:41:10Z`). Its notes include the DSH 0.4 support, 0.4 live
  output regression, install command, documentation links, and the
  MITNC-1.0 license note.
- **Installed npm package.** The Desktop profile was removed from the
  workspace link and installed from npm with
  `dsh-manual-brake@1.3.0` (`+ dsh-manual-brake 1.3.0`, `application:
  "applied"`). The profile dependency is now `"dsh-manual-brake": "1.3.0"`.
  The installed package resolves to
  `C:\Users\dawnlc\.dsh\profiles\desktop\node_modules\dsh-manual-brake`,
  is **not** the workspace path, reports version `1.3.0`, engines
  `^0.3.0-rc.2 || ^0.4.0-alpha.1`, license `SEE LICENSE IN LICENSE`, and its
  `LICENSE` begins `MIT + NO CLAUDE License (MITNC-1.0)`. It includes
  `docs/DESIGN.md`, `docs/VERIFICATION.md`, and `src/live-output.js`.
- **Loaded after npm switch.** `plugin_manager list_plugins` shows
  `include:manual-brake` with `moduleName: "dsh-manual-brake"`,
  `enabled: true`, `fiberPhase: "active"`, `patchId: "manual-brake"`. Live
  `cordis_inspect` still lists `{id: "manual-brake.active-calls", order: 40,
  priority: 0, active: true}` under `conversation.input.dock`; an
  unauthenticated local probe of `/api/local/dsh-manual-brake/status` returned
  `401`.
- **1.3.0 UI gaps remain.** The published-package load check does not replace
  real UI clicks of **Options**, cancellation race, or an idle-dock screenshot
  on DSH `0.4.0-alpha.1`; those remain under the gaps below.

## 1.4.0 configuration panel checks (DSH 0.4.0-alpha.1)

- **Automated.** `npm test`: **56 passed, 0 failed**. New tests cover the native
  Schemastery Config schema (all four fields volatile, defaults and allowed
  choices), Host live reads with changing volatile getter values (live-output
  hide short-circuit, output tail cap 8192 then 16384), the Settings
  `configure({auto:false})` policy registration, the client config card
  registration in `plugins.bundle.config` under key `dsh-manual-brake`,
  loading/read-only/unavailable states, the saving state with disabled controls,
  the saved notice, refused and thrown saves showing an alert while keeping the
  old value, `form.set` writes, all eight locale dictionaries, and the dock's
  use of the live preferences.
- **Native schema on the live Host.** `cordis_inspect Config.listConfigs` with
  `name: "dsh-manual-brake"` returned `status: "schema"` for entry
  `include:manual-brake` (patch id `manual-brake`); the projected schema marked
  `showCallIds`, `modelIdleSeconds`, `liveOutput`, and `liveOutputChars` with
  `x-cordis.volatile: true` and their defaults.
- **Settings policy and descriptor on the live Host.** A temporary read-only
  probe (removed before commit) observed its `settings.describe()` entry as
  `ns: "manual-brake"`, `autoGenerate: false`, with values
  `showCallIds: "show"`, `modelIdleSeconds: "10"`, `liveOutput: "show"`,
  `liveOutputChars: "32768"` and `user: {}`, matching the Client namespace and
  defaults. The probe then tried `settings.update("manual-brake", {...})` from a
  timer created inside the plugin's HMR transaction; DSH rejected it with
  `HMR transactions cannot be nested`, so no test value was written to the
  profile. A real browser save runs outside that HMR context through DSH's
  remote settings path; actual browser-click persistence remains unverified
  here. The temporary probe was removed from a saved clean copy, all probe files
  were deleted, and the profile has no manual-brake config entry afterwards.
- **Installed DSH source cross-check (not another live write).**
  `dsh-client-ui-settings/src/client/config-form.ts` defines the shared form as
  `getSnapshot()`, `subscribe(listener)` and `set(field, value):
  Promise<boolean>`; `ConfigForms.get(namespace)` returns that form and
  `whileServed(namespaces, register)` watches the namespaces in the settings
  mirror. `cordis-plugin-loader/src/config/entry.ts` (`_commitVolatile`) parses a
  volatile-only config update and calls `updateVolatile(ref, source)` on the
  running fiber's references, so the Host's `configChoice(...).get()` sees the
  new choice without a remount; `dsh-settings/src/schema.ts` reads the same
  live references through `plainConfig`. The plugin's Client code follows those
  contracts and the contract tests mirror them. The installed
  `dsh-client-ui-plugin-manager/src/client/locales.ts` labels the detail tab
  `unifiedSettings`: **Settings** (English) / **设置** (Chinese).
- **Live Client slot.** After reloading the workspace bundle, live
  `cordis_inspect Slots.listSubTree` for `plugins.bundle.config` listed
  `{registrant: "Uv", key: "dsh-manual-brake", priority: 0, active: true}`;
  `conversation.input.dock` still listed
  `{id: "manual-brake.active-calls", order: 40, priority: 0, active: true}`.
  `plugin_manager list_plugins` showed `include:manual-brake` active.
- **Not manually clicked for 1.4.0.** The real configuration card on the
  plugin's **Settings** tab, changing a select in the browser, DSH's profile
  persistence after an actual UI save, and a restart round-trip were not
  exercised by a human/UI automation. They are covered by the Config/configForms
  contract tests and the live schema/slot checks only. DSH 0.4.0-alpha.1 names
  the tab `Settings` in English and `设置` in Chinese (plugin-manager locale
  keys `unifiedSettings`); the card is rendered by `plugins.bundle.config`
  inside that tab panel.

## Remaining verification gaps

- A live click on a nested subcall was not performed separately; nested rows,
  isolation, and context forwarding are covered by tests and the runtime's
  documented PTC behavior.
- The English-locale UI was not visually toggled; all eight locale dictionaries
  and metadata files were parsed and validated.
- The 1.2.0, 1.3.0, and 1.4.0 live gaps listed above remain open until the user
  exercises those controls in the running DSH page.
