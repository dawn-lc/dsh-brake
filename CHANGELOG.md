# Changelog

All notable changes to `dsh-brake` are documented here. The project
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses
[Semantic Versioning](https://semver.org/).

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
