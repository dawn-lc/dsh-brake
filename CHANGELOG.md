# Changelog

All notable changes to `dsh-brake` are documented here. The project
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses
[Semantic Versioning](https://semver.org/).

## [3.0.0] - 2026-12-28

### Changed

- **Native DSH controls with scoped layout CSS.** The Client now builds its
  interactive controls from DSH's shared UI primitives
  (`@deepseek-ai/dsh-client-ui-primitives/client`). The running-call dock
  uses the shared disclosure row, buttons, tags, code block, text input,
  failure notice, and dropdown menu; the configuration card uses the shared
  switch and dropdown menu controls. Controls, icons, code blocks, feedback,
  and colors come from DSH. The plugin keeps only a small scoped layout
  stylesheet (`dsh-mb-*` selectors using `--dsh-composer-*` / `--dsw-*`
  variables, with no hardcoded colors) for what primitives do not provide:
  the dock card's original width, centering, radius, background, padding, and
  elevation; the options/detail wrapper spacing; and the settings card's
  original compact grouped two-column rows with a token-styled dropdown
  trigger. This follows the official dock pages, which pair primitives with
  their own scoped CSS Module for layout.
- **Dock header.** The header uses the native red stop icon
  (`IconStopFillRegular`) in place of the gray state dot, and the idle row is
  plain text again. Active calls, model rows, stop options, and payloads are
  unchanged; row state delivery is now event-driven (see below).
- **Configuration card.** The card returns to its original compact layout:
  group headings with separators, labels on the left, controls on the right,
  and the gray footnote "Changes save automatically and apply to the dock
  immediately." Every change saves immediately through `configForms.set`; the
  explicit Save bar and numeric staging fields are gone. **Show call IDs in
  tool rows** and **Show live output for built-in shell calls** are native DSH
  `Switch` controls. **Treat a main model request as stalled after** and
  **Live output limit** are native DSH `Menu` dropdowns (portaled, with the
  primitive's keyboard and focus handling) behind a compact token-styled
  trigger with the native chevron icon. Hiding live output still disables the
  limit dropdown. The card still reports loading, read-only, saving, saved,
  and save-failed states, and still disappears when the Host stops serving
  the namespace.
- **Unified settings-page style (v3).** The configuration card follows the
  shared user-plugin settings layout: each group is a flex column with a 10px
  gap, adjacent groups keep the 18px separator, loading/read-only notes now use
  the same 12px/18px label-tertiary token as the footer, and the two-column row
  gap narrows to 14px at ≤520px. Titles, 14/22 labels, the 32px
  native-height dropdown trigger, native controls, and immediate saving are
  unchanged.
- **Dock options.** The stop-intent choice in **Options** is now a shared
  dropdown menu instead of a native select; the optional note uses the
  shared text input. Intent and note values, the 280-character limit, and
  the `POST /stop` payload are unchanged.
- **Dock row actions stay on one line.** A scoped layout rule keeps the shared
  `Button` actions (View code, Options, End, and End & retry) from shrinking or
  wrapping in narrow rows, and the summary remains single-line ellipsis.
- **Event-driven rows and live output (no polling).** The dock no longer calls
  `GET /status` every 250 ms or refreshes `POST /detail` every 700 ms. The Host
  pushes full per-session row snapshots over the owner-only Server-Sent Events
  route `GET /events?sessionId=…` when a tool call starts, receives a stop
  request, settles, or is disposed, and when a tracked main model request
  starts, produces chunk activity, or ends. Continuous model chunk activity is
  coalesced to at most one leading and one trailing snapshot per 250 ms
  window; the trailing snapshot is read from the live registry and carries
  the exact `idleMs` at send time. Each expanded **View code** panel owns a
  `GET /detail-events?sessionId=…&callId=…` stream that sends the current
  code/output immediately and then only coalesced snapshots driven by DSH
  `jobs.events` output notifications, ending with a terminal `gone` event when
  the call settles. Model-stall thresholds and silent-second labels are
  derived locally from the pushed `idleMs` with one-shot timers; idle periods
  produce no network traffic. Lost streams retry with capped exponential
  backoff (1 s to 15 s), and a reconnect starts from a fresh Host snapshot;
  closing a panel or unmounting aborts its stream. `GET /status` and
  `POST /detail` remain as on-demand snapshot/compatibility routes but are no
  longer used by the dock. No `setInterval` and no periodic request remains
  in the Client.

## [2.0.0] - 2026-12-24

### Changed

- Renamed the package from `dsh-manual-brake` to `dsh-brake`. The GitHub
  repository is now <https://github.com/dawn-lc/dsh-brake>, and the previous
  npm package is deprecated in favour of this one.
- The Client module id, the owner-only route base (`/api/local/dsh-brake`),
  and the `plugins.bundle.config` registration key now use `dsh-brake`.
- The bundle row id and configuration namespace (`manual-brake`), configForms
  binding, stop-request origins, and notice source kind stay `manual-brake`
  so existing profiles and conversation records keep working. Runtime
  behaviour is unchanged from `1.4.0`.

## [1.4.0] - 2026-12-24

### Added

- **Configuration panel** on the **Settings** tab of the plugin's page under
  **Plugins → Manual brake for tool calls and model requests**, following the
  same DSH-native pattern as `dsh-context`: a Host Config schema with live
  (`.volatile()`) fields and a Client configuration card built on DSH's
  `configForms`.
- Preferences can be changed without editing YAML. Changes save automatically
  to the DSH profile configuration, survive restarts, and apply to the dock
  immediately:
  - **Show call IDs in tool rows** — Show / Hide (default Show).
  - **Treat a main model request as stalled after** — 5 / 10 / 15 / 30 / 60
    seconds (default 10 seconds).
  - **Show live output for built-in shell calls** — Show / Hide (default Show).
  - **Live output limit** — 8,192 / 16,384 / 32,768 / 65,536 characters
    (default 32,768 characters).
- The configuration card and its settings are localized in all eight
  languages. It shows loading, read-only, saving, saved, and save-failed states.

### Changed

- The configuration card now follows the shared settings style of the
  maintained DSH plugins: 16px/600 group titles, 14px labels, muted 12px help,
  theme-token borders and focus rings, and consistent 960px card rhythm.
  **Show call IDs** and **Show live output** are now accessible pill switches;
  their stored values remain the schema's `show` / `hide` strings. The timeout
  and live-output limit remain native selects.
- The package now ships the same card that was added on this branch, with
  loading, read-only, saving, saved, and save-failed feedback in all eight
  locales. The live dock and Host schema are unchanged.
- Refreshed the icon to match the official DSH artwork style: a warm red
  gradient rounded octagon backplate carrying a white stop key. The main
  glyphs are Phosphor Icons Fill `octagon` and `stop` (MIT); the attribution
  and license text are in `docs/THIRD-PARTY-NOTICES.md`.

### Notes

- The existing default behavior is unchanged for installations that do not set
  any preference. The dock still stays visible when idle, and Options/End
  semantics are unchanged.
- Saving goes through DSH's `configForms` and the profile configuration editor;
  the plugin never edits `cordis.patch.yml` directly and stores no credentials.
- `@deepseek-ai/schemastery` is now declared as a Host-provided peer (and a
  development dependency for Schema tests). It is supplied by DSH at runtime;
  no extra package is needed for normal installation.

## [1.3.0] - 2026-12-24

### Changed

- Added compatibility with DeepSeek Harness `0.4.0-alpha.1`. The plugin now
  declares support for the `0.3` line from `0.3.0-rc.2` and the `0.4` line
  from `0.4.0-alpha.1`. Previously DSH `0.4.0-alpha.1` refused to start the
  plugin as incompatible, so the dock did not appear.
- Live output continues to follow foreground built-in `bash` / `pwsh` calls on
  DSH `0.4.0-alpha.1`, where those calls are registered as attached foreground
  jobs. Added a regression test for this job form.

### Notes

- The user-facing **End**, **Options**, **View code**, and **End & retry**
  behavior is unchanged. Existing DSH `0.3` installations remain supported.
- DSH `0.4.0-alpha.1` is an alpha release. Load, wrapper, model-request
  observation, and attached-job live-output checks were run against it; real
  UI clicks of **Options** and cancellation races remain under the general
  verification gaps in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## [1.2.0] - 2026-12-21

### Added

- **Options** on every active tool-call row. Before pressing **End**, you can
  choose whether the agent should retry this call, not retry it, or receive no
  specific follow-up, and add an optional note of up to 280 characters. The
  default **End** button still sends only a plain stop request.
- The dock now stays visible when nothing is active and shows a localized idle
  note in all eight languages. Only the activity rows disappear when calls
  settle.

### Changed

- **Plain End now uses neutral, factual wording.** It reports that the call was
  stopped at your request before a usable result was returned, that
  cancellation is cooperative, that cleanup is not confirmed, and that partial
  side effects may remain. It no longer claims why you stopped or says not to
  retry unless you ask.
- An explicit **Retry this call** asks the agent to retry as a new action and
  reminds it that previous side effects are not guaranteed to be gone. An
  explicit **Do not retry this call** asks it not to retry unless you ask again.
  A note is quoted as a user-supplied reason and is not turned into an intent
  you did not choose.
- If a timeout, the agent, or a parent program was already cancelling the call,
  **End** now reports that the call is already being cancelled. The original
  cancellation result is kept and no manual-stop notice is added.
- The stalled-model **End & retry** message now states the observed long
  silence as a fact before your explicit retry request.

### Unchanged

- No breaking changes for existing users or integrations; the existing
  manual-stop error identity is unchanged.
- **View code**, live output for built-in shell tools, and model **End & retry**
  continue to work as before.

## [1.1.0] - 2026-12-17

### Added

- A **Model request** row when the main model request has produced no new output
  for 10 seconds. It shows the provider/model, silent seconds, and an
  **End & retry** button.
- **End & retry** ends the current agent turn (including the stalled request)
  and queues a visible follow-up message asking the agent to retry from the
  existing conversation history. Already queued input is kept.
- Localized model-request UI and feedback in all eight languages.

### Changed

- Clarified that a tool call still preparing its arguments has no per-call End
  button; use the separate **Model request** row if its model request stalls.
- Updated the plugin descriptions in all eight languages.

## [1.0.0] - 2026-12-15

First public release.

### Added

- A session-scoped **Running tool calls** dock above the message box, listing
  active tool calls (including nested subcalls) with the tool name, argument
  summary, full call ID, and a per-call **End** button.
- **View code** to inspect the active call's command/script/code or formatted
  input arguments, plus **Live output** for built-in `bash` and `pwsh` calls
  while they run.
- Per-call stopping: ending one call leaves parallel calls, the agent's turn,
  and the next model step running.
- **End & retry** was not yet available for model requests in this release.
- Localized plugin metadata and UI copy for `en`, `zh`, `ja`, `es`, `fr`, `de`,
  `ru`, and `pt`, with an original stop-sign icon.
- User and contributor documentation, security policy, and CI workflow.
