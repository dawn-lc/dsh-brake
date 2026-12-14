# Contributing to dsh-manual-brake

Thanks for helping improve Manual brake for tool calls. Bug reports, docs
fixes and focused pull requests are welcome.

## Development setup

- Node.js 24 (matches the DSH Desktop runtime used for verification).
- DeepSeek Harness `0.3.0-rc.2` for manual DSH testing.
- No runtime or development npm dependencies are required.

```sh
git clone https://github.com/dawn-lc/dsh-manual-brake.git
cd dsh-manual-brake
npm test
npm pack --dry-run
```

## Design rules

1. **Stay DOM-free.** The Client must not query, measure, position against or
   mutate another plugin's DOM. Use supported slots (`conversation.input.dock`,
   locale, standard React) and the authenticated Fetch routes. Do not reintroduce
   `data-chat-call-id` or overlay positioning.
2. **Keep cancellation per-call.** Preserve `AbortSignal.any` fusion with the
   upstream signal; never abort the Agent's caller signal from `requestStop`.
   The manual result must keep `ManualBrakeStopError` / `USER_MANUAL_STOP` and
   attach the `manual-brake` notice in `additionalContexts`.
3. **Keep the user-only boundary.** Stopping a call is a user action in the
   dock and must not be exposed as a model-callable tool.
4. **Preserve owner-only access.** New routes go through
   `ctx.connection.fetch.register` under `/api/local/dsh-manual-brake`; handlers
   validate identifiers and never trust the Client for authorization.
5. **Be accurate about limits.** Live output is only read from job-backed
   built-in shell calls. Do not claim streaming output for tools that do not
   expose it; cancellation of in-process tools is cooperative.

## Pull requests

- Keep changes focused and update tests for behavior changes.
- Run `npm test` and `npm pack --dry-run`; include the results in the PR.
- Update `CHANGELOG.md` under `Unreleased` for user-visible changes.
- Update README (both languages) when usage, limits, metadata or install steps
  change.
- For UI changes, include a real DSH screenshot or a clear before/after
  description. Do not commit mock pages or emulated DOM tests as UI evidence.
- Do not commit local scratch directories, tarballs, credentials or user data.

## Commit style

Use short imperative subjects, for example:

```text
Add live output to the call detail panel
Document cooperative cancellation limits
```

## Reporting bugs

Open an issue at
<https://github.com/dawn-lc/dsh-manual-brake/issues> with:

- DSH version and OS;
- affected area (dock, View code, live output, or cancellation);
- expected vs observed behavior;
- relevant tool name and error code, without API keys or full sensitive
  commands.

For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a
public issue.
