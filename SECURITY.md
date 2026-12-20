# Security policy

## Supported versions

Security fixes are provided for the latest published `1.x` release of
`dsh-manual-brake`.

## Reporting a vulnerability

Please report security issues privately using GitHub's
[private vulnerability reporting](https://github.com/dawn-lc/dsh-manual-brake/security/advisories/new).
Do not open a public issue for a suspected vulnerability, and do not include
API keys, tokens, user prompts or full command output in reports.

Include the DSH version, OS, `dsh-manual-brake` version, a minimal description
of impact and reproduction steps. You can expect an initial response within a
reasonable best-effort window; this is a volunteer-maintained project.

## Security model

- The Host registers exact Fetch routes under `/api/local/dsh-manual-brake`
  through DSH's shared Connection carrier, which only admits owner peers.
  Unauthenticated or non-owner requests are rejected before the handlers run.
- `/status` returns active call metadata for the current Host.
  `/detail` returns code/input and available live output for one active call.
  `/stop` validates optional `intent` (one of `stop`, `stop-and-retry`,
  `do-not-retry`) and optional `note` (string, at most 280 UTF-16 code units
  after trimming) and aborts one call's per-call signal only when manual wins
  first-abort attribution; an upstream cancellation that already won returns
  `409 already_cancelling`. `/model-retry` matches one active
  main model request by `sessionId` + `requestId`, then cancels its Agent turn
  and queues the retry follow-up. The call routes validate a bounded
  `sessionId` + `callId`; the model route validates a bounded
  `sessionId` + `requestId`.
- The plugin makes no external network requests and stores no credentials,
  configuration or session data on disk. Active-call records exist only in the
  Host process while calls run. An explicit stop `note` and `intent` are
  rendered into the model-visible tool result and durable notice context, so
  they become part of the DSH conversation history just like any user message.
  The note is bounded, trimmed, and JSON-quoted as user-supplied text.
- The controls are user-only UI. No model-callable tool is registered for
  stopping other tool calls or retrying model requests.
- Cancellation is cooperative for same-process tools. The Agent turn's caller
  signal is not aborted by the tool-call stop path. Model **End & retry**
  intentionally calls the public `Agent.cancel({ kind: 'user' }, { keepInbox:
  true })` on the selected live Session's running Agent, then queues a visible
  retry user message; it can only be triggered by the owner-authenticated UI
  and cannot target an idle, foreign or missing Agent.
- A manual stop does not claim to prove the cause of every tool-internal error
  or that cleanup completed. First-abort attribution only decides which
  cancellation result the plugin may finalize; it is not a security boundary.

## Out of scope

- Vulnerabilities in DeepSeek Harness itself or third-party tools should be
  reported to their maintainers.
- A user who can already act as the DSH owner peer can use the same controls as
  the UI; this plugin adds no privilege beyond that owner authority.
- Tools that ignore `AbortSignal` may continue running; that is a limitation of
  cooperative cancellation, not a sandbox bypass provided by this plugin.
