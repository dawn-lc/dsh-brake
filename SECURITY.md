# Security policy

## Supported versions

Security fixes are provided for the latest published `1.x` release of
`dsh-manual-brake`.

## Reporting a vulnerability

Please report security issues privately using GitHub's
[private vulnerability reporting](https://github.com/dawn-lc/dsh-manual-brake/security/advisories/new).
Do not open a public issue for a suspected vulnerability, and do not include
API keys, tokens, user prompts, or full command output in reports.

Include the DSH version, OS, `dsh-manual-brake` version, a minimal description
of impact, and reproduction steps. You can expect an initial response within a
reasonable best-effort window; this is a volunteer-maintained project.

## Security commitments

- **Local only.** The plugin runs inside DSH, makes no external network
  requests, and uses only the local connection to the DSH host. It writes no
  credentials or call records to disk. Preferences you save on the plugin's
  **Settings** tab are written to your DSH profile configuration by DSH's own
  configuration editor, not by a private plugin file or external storage.
  Active call state is kept in the current DSH process memory and is cleared on
  restart.
- **Owner-only controls.** The dock's controls are available through the local
  DSH interface to the owner of that DSH instance. They are not exposed as
  model-callable tools. The plugin adds no privilege beyond the DSH owner's
  existing authority.
- **No new runtime dependencies to install.** The Host schema uses
  `@deepseek-ai/schemastery`, which DSH supplies to its plugins; the package
  needs no additional npm packages installed at runtime.
- **Bounded, local call data.** The dock reads active-call metadata, the call's
  code/input, and available live output only for the current DSH session. This
  information stays on the local host.
- **Explicit notes are conversation content.** An intent or note you enter in
  **Options** is included in the model-visible tool result and notice, and
  therefore becomes part of the DSH conversation history. It is treated like a
  message you sent. Notes are limited to 280 characters, trimmed, and quoted as
  user-supplied text, but they are not redacted. Do not put secrets in a note.
- **Cancellation is cooperative.** A tool stop is a request delivered to that
  call; it does not forcibly terminate in-process JavaScript and does not prove
  that cleanup completed. Model **End & retry** cancels the selected running
  agent turn and queues a visible retry message; it cannot target an idle,
  foreign, or missing agent.

The technical security model (authenticated routes, input validation, data
boundaries, and owner-only access) is documented in
[docs/DESIGN.md §8](docs/DESIGN.md#8-安全设计). Implementation details are not
repeated here.

## Out of scope

- Vulnerabilities in DeepSeek Harness itself or third-party tools should be
  reported to their maintainers.
- A user who can already act as the DSH owner peer can use the same controls as
  the UI; this plugin adds no privilege beyond that owner authority.
- Tools that ignore a stop request may continue running. That is a limitation
  of cooperative cancellation, not a sandbox bypass provided by this plugin.
