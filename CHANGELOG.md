# Changelog

All notable changes to `dsh-manual-brake` are documented here. The project
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses
[Semantic Versioning](https://semver.org/).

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
