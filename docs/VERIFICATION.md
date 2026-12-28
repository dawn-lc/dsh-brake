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

## Client primitives v2 checks (2026-12-28)

- **Automated.** `node --check client.js`: passed. `npm test`: **62 passed,
  0 failed** (`node --test`). `test/client-contract.test.js` covers the v2
  configuration card (compact grouped rows, native `Switch` for
  `showCallIds`/`liveOutput`, native `Menu` + token-styled trigger for
  `modelIdleSeconds`/`liveOutputChars`, Menu `portal`/`autoFocus`/`align`/
  `minWidthFromAnchor`/`items`/`selectedId`, trigger aria/disabled states,
  immediate `form.set` writes for switches and menu choices, saving/saved/
  save-failed footnotes, hidden-live-output disabling the limit menu,
  loading/read-only/unavailable states, and all eight locale dictionaries).
  It also covers the dock's native red `IconStopFillRegular` header, plain-text
  idle row, running-call/model rows, options `Menu` and note `Input` payloads,
  `CodeBlock` detail loading, live-output hiding, model-retry payload and
  feedback. The styling guard requires
  `require('@deepseek-ai/dsh-client-ui-primitives/client')` and the native
  primitives (`Button`, `CodeBlock`, `DisclosureRow`, `FailureNotice`,
  `IconChevronDownOutlineRegular`, `IconStopFillRegular`, `Input`, `Menu`,
  `Switch`, `Tag`), rejects the retired v1 `SettingsForm`/
  `SettingsFormModel`/`SettingsValueField`/`StateDot` tokens and all
  hand-drawn control classes/SVG/inline styles, and allows exactly one raw
  `<button>` (the token-styled `dsh-mb-config-trigger` Menu anchor). Every flat
  CSS rule must be one of the whitelisted `dsh-mb-*` selectors (currently 40:
  25 dock + 15 config), plus the single allowed `@media (max-width:520px)`
  row-gap override; every `var()` must be a `--dsh-*` or `--dsw-*` token, no
  hardcoded colors/color functions or pseudo-elements are allowed, and the dock
  card geometry, original padding, red 16px header icon, plain-text idle row,
  row-action nowrap/flex-none and summary ellipsis rules, two-column config rows,
  group/title/label/note/footer tokens, 32px/140px trigger tokens and chevron
  rule are asserted.
- **Live feedback that drove v2.** User testing of the first primitives
  migration found the dock had lost its card layout and settings switches were
  pressed against labels; restoring layout CSS fixed those, but the v1
  `SettingsForm`/`SettingsValueField` card still rendered full-width inputs
  with an explicit Save bar, unlike the original compact grouped two-column
  rows and automatic save, and the gray `StateDot` header/empty state differed
  from the original red stop icon and plain idle text. v2 removes the
  SettingsForm model/controller, restores the original compact layout and
  footnote, uses native `Switch` + `Menu` with a compact token-styled trigger,
  and restores the native red stop icon header and plain idle text.
- **Live dock observation (2026-12-28).** A screenshot of the running DSH app
  with a real active call showed the shared Button labels wrapped in the narrow
  row (the row grew to about 46px). After adding `.dsh-mb-row
  .dsh-mb-row-action{flex:none;white-space:nowrap}`, the same live dock
  (hot-reloaded) rendered `查看代码`, `选项`, `结束` on one line at the compact
  row height, with the summary single-line ellipsized and the call ID visible.
  This was observation only; no dock control was clicked.
- **Not live-verified after v2.** Real React rendering of `Switch` and portal
  `Menu`, CSS anchor positioning of the portaled dropdown, keyboard/focus
  behavior and menu alignment, real `form.set` profile persistence and restart
  round-trip, loading/read-only/failure rendering in the real plugin page,
  clicking the dock actions, and the final settings-page visual comparison
  against the original screenshots remain for the Lead's live check.

## Event push replacing polling (2026-12-28)

- **Automated.** `node --check` passed for `client.js`, `index.js`, and the
  modified `src/` modules. `npm test`: **77 passed, 0 failed**.
  - `test/live-events.test.js` (new, 4 tests): Session-scoped row pushes on
    call start/stop request/finish with no cross-Session or duplicate push;
    model activity coalescing (250 ms leading + trailing) with the trailing
    snapshot carrying idle measured from the last chunk at send time and zero
    timers armed during quiet periods; detail snapshots from initial Job read
    plus coalesced `output` events, terminal `gone`, Job subscription
    release, late Job registration matching, and no Job subscription when live
    output is hidden.
  - `test/client-events.test.js` (new, 5 tests): a real hook/effect React
    harness with `setInterval` throwing and a fake clock. Verifies one
    `GET /events?sessionId=…` stream and no `/status` or `/detail` request;
    split-frame/multibyte SSE reassembly; no timer or request over 60 s idle;
    reconnect only once after a closed stream with the last confirmed row kept
    until the fresh snapshot; local threshold at exactly 10 s, per-second
    silent-label ticks with no network traffic, reset on an activity snapshot;
    one `/detail-events` stream per expanded panel, pushed output updates,
    abort on collapse/unmount, no retry after terminal `gone`, and one backoff
    retry that clears the error when a transient detail stream failure recovers.
  - `test/routes.test.js` (14 tests): six routes and methods, query
    validation, SSE headers/coalescing, initial and pushed frames, terminal
    `gone`, `409 not_running` for an inactive detail, and unchanged
    status/stop/detail/model-retry contracts.
  - `test/host.test.js` (15 tests): end-to-end via `apply()`: `/events`
    streams a real `tools/execute` call through start → stop request →
    settlement; `/detail-events` streams `bash` code and Job-output events
    from a fake jobs registry and ends with `gone`.
  - `test/client-contract.test.js`: asserts the client source contains no
    `POLL_MS`, `DETAIL_REFRESH_MS`, `setInterval`, `getActiveStatus`,
    `getCallDetail`, `'/status'` or `'/detail'`; existing v2 UI contract
    tests still pass.
- **Live DSH reload.** The running DSH Host had been started before these
  changes and its base profile configures `hmr.root: []`, so the updated Host
  modules were not active until the `dsh-brake` bundle was disabled and
  re-enabled once on the Plugins page. `plugin-operations/operations.jsonl`
  recorded both operations as `application: "applied"`, `changed: true`; the
  profile patch still shows `manual-brake` with `liveOutput: show` and no
  disable override.
- **Live dock rows after reload (read-only UIA + screenshots).** During a real
  long `run_code` call in this conversation, the dock changed from the idle
  text to `运行中的工具调用` / `1 个运行中`, with a `run_code` row, its summary
  and full `#call_…` id, and the `查看代码` / `选项` / `结束` buttons. On a later
  observation the same session showed two rows (the outer `run_code` and its
  nested `wait_agent` subcall) after the first call had settled, demonstrating
  live additions/removals without a page refresh.
- **Live View code via `/detail-events`.** On the active `run_code` row, UIA
  `ExpandCollapse.Expand` on `查看代码` opened the detail card: `调用代码 / 入参`,
  a Copy button, the three-line code of the in-flight call, and the
  `运行输出` section with the localized "not available for this tool while it
  runs" note. No loading, failure, or "no longer running" notice appeared;
  `Collapse` restored the row-only view.
- **Not live-verified for this event build.** Live shell `bash`/`pwsh` Job
  output updates in the panel (covered by hub/host tests with a fake Job
  registry), live model-stall threshold/tick/reset in the real UI (covered by
  the fake-clock hook harness and hub tests), clicking End/Options/End & retry
  against the new streams, and a network-panel count of requests showing no
  polling. Browser/DSH connection-loss recovery was exercised only in unit
  tests, not by interrupting the running DSH Host.

## Settings page style unification v3 (2026-12-28)

- **Spec audit.** Audited `ConfigPage` against `SETTINGS-STYLE.md` (shared
  user-plugin settings-page style v3). Already conforming: container
  `width:100%;max-width:960px;padding:4px 0;color:var(--dsw-alias-label-primary)`;
  group titles `16/600/24` with `letter-spacing:.01em`; adjacent groups
  `margin-top:18px;padding-top:18px;border-top:1px solid var(--dsw-alias-border-l2)`;
  two-column rows `display:flex;align-items:center;justify-content:space-between;
  gap:24px;padding:10px 0`; row labels `14/400/22` label-primary; footer
  `margin-top:14px;font-size:12px;line-height:18px` label-tertiary with error
  token on failure; native `Switch`; native `Menu` with a 32px-high trigger
  (0.5px `--dsw-alias-border-l4`, `--dsw-radius-md`, `--dsw-alias-bg-layer-1`,
  `IconChevronDownOutlineRegular`), the same height as native `Input`; loading/
  read-only notes at 12/18.
- **Minimal changes.** (1) Added
  `.dsh-mb-config-group{display:flex;flex-direction:column;gap:10px}`.
  (2) Changed `.dsh-mb-config-note` color from `--dsw-alias-label-secondary` to
  `--dsw-alias-label-tertiary` (still 12/18). (3) Added
  `@media (max-width:520px){.dsh-mb-config-row{gap:14px}}`, matching the
  responsive row gap in dsh-retry, dsh-change, and dsh-filterer.
- **Unchanged.** Native primitives (`Switch`, `Menu`, `DisclosureRow`,
  `Button`, `CodeBlock`, `Input`, `Tag`, `FailureNotice`), red
  `IconStopFillRegular` dock header, the right-alignment rule
  `.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]`,
  immediate-save/disabled/error behavior, `data-manual-brake-*`, aria, all eight
  locales, and Host protocol.
- **Guard and tests.** `test/client-contract.test.js` now parses the single
  allowed responsive at-rule and allows 40 flat whitelisted rules (DOCK 25 +
  CONFIG 15); it asserts container, group flex/gap:10px, title 16/600/24,
  separator 18px + border-l2, row flex/gap:24px/padding:10px 0, label 14/400/22
  label-primary, note/footer 12/18 label-tertiary, error token, and trigger
  32px/radius/border/background tokens. `node --check client.js`: passed.
  `npm test`: **77 passed, 0 failed**. No git commit was made.
- **Not re-screenshotted.** These v3 edits are CSS-only layout/token
  adjustments; the settings page was not re-captured in the running DSH browser
  for this pass. Visual confirmation of the grouped spacing and note color, and
  real `Menu` portal/keyboard/persistence checks, remain for the Lead's live
  verification.

## Remaining verification gaps

- A live click on a nested subcall was not performed separately; nested rows,
  isolation, and context forwarding are covered by tests and the runtime's
  documented PTC behavior.
- The English-locale UI was not visually toggled; all eight locale dictionaries
  and metadata files were parsed and validated.
- The 1.2.0, 1.3.0, and 1.4.0 live gaps listed above remain open until the user
  exercises those controls in the running DSH page.
- The 2026-12-28 primitives v2 work (native Switch/Menu config card with
  restored compact layout and auto-save, native red IconStopFillRegular dock
  header and plain-text idle row, nowrap row actions, Menu-based Options, and
  scoped layout CSS rules (currently 40 flat + 1 responsive gap override)) has
  automated coverage plus the screenshots above;
  `查看代码` expansion was live-checked after the event-push reload (see the
  section above), while live End/Options/model-retry clicks, settings
  persistence and restart round-trip remain open.

## v2 追加（2026-12-28，用户实机截图反馈）

- 用户用长任务实机截图确认：停靠条空闲态（红色停止图标 + 纯文本）、运行中两行（`run_code` + 子调用 `fl_bash`）及“无响应的模型请求”行（警告图标 + 身份 + 黄色静默 Tag + 结束并重试）均正常渲染；点击「结束」通过 manual-brake 成功中止 `fl_bash` 调用（per-call abort，finalized as user-requested stop）。
- 用户指出运行中两行的「查看代码 / 选项 / 结束」按钮不对齐：原因是 primitives `DisclosureRow` 在 `headerAccessory` 存在时把标题行设为 `flex: 0 1 auto;`（按内容收缩），摘要长度不同导致 accessory 起点不同。已新增作用域规则 `.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]{flex:1 1 auto;min-width:0}`（DOCK_CSS 25 条），使标题行填满 header、各行操作按钮统一靠右，同时保留摘要单行省略。契约守卫与 `npm test`（62/62）通过。
