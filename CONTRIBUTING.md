# Contributing to dsh-manual-brake

Thanks for helping improve Manual brake for tool calls. Bug reports,
documentation fixes, and focused pull requests are welcome.

Before changing behavior or internal contracts, read
[docs/DESIGN.md](docs/DESIGN.md). It is the single source for the plugin's
design goals, architecture, boundaries, and design decisions. This guide covers
how to set up, check, and submit a change; it deliberately does not repeat the
design.

## Development setup

- Node.js 24 (matches the DSH Desktop runtime used for verification).
- DeepSeek Harness `0.3.0-rc.2` or later in the `0.3` line, or
  `0.4.0-alpha.1` or later in the `0.4` line, for manual DSH testing.
- For development and tests only, install the package's dev dependencies with
  `npm install` (the Config schema tests use `@deepseek-ai/schemastery`). The
  plugin still requires no additional npm packages at normal runtime; DSH
  supplies Schemastery to Host plugins.

```sh
git clone https://github.com/dawn-lc/dsh-manual-brake.git
cd dsh-manual-brake
npm install
npm test
npm pack --dry-run
```

### Trying a local checkout in DSH

1. In **Plugins → Add plugin**, point the plugin manager at this repository
   directory.
2. After changing Host files, recompose the enabled `manual-brake` row (for
   example, `plugin_manager set_plugin` on `include:manual-brake`).
3. Client changes reach open pages through Client HMR. If a page has not picked
   up a change, refresh it once.

Use this local checkout only for development. Release installations should use
the published npm package. The Desktop profile links the current workspace
during development; switch it back to the released package before treating a
published build as verified.

## Pull requests

- Keep changes focused and update tests for behavior changes.
- Run `npm test` and `npm pack --dry-run`; include the results in the PR.
- Cover new routes and model/stream behavior with both route tests and a fake
  Host wiring test. Do not label a stalled-stream path live-verified until a
  real stall has been exercised end-to-end.
- Keep the client locale dictionaries complete for all eight locales and keep
  the no-DOM contract test passing.
- Update [CHANGELOG.md](CHANGELOG.md) for user-visible changes. Keep entries
  user-facing; details of internal contracts belong in
  [docs/DESIGN.md](docs/DESIGN.md).
- Update [README.md](README.md) and [README.zh.md](README.zh.md) when
  installation, usage, user-visible behavior, limitations, or troubleshooting
  change. Keep both READMEs useful to someone who has never used the plugin:
  no architecture, internal fields, module maps, test counts, or development
  instructions.
- For UI changes, include a real DSH screenshot or a clear before/after
  description. Do not commit mock pages or emulated DOM tests as UI evidence.
- Do not commit local scratch directories, tarballs, credentials, or user data.
- Keep the design and the implementation aligned. If a change alters a design
  goal, contract, boundary, or important tradeoff, update
  [docs/DESIGN.md](docs/DESIGN.md) in the same pull request.

## Documentation ownership

| Document | Update it for |
| --- | --- |
| `README.md`, `README.zh.md` | Install steps and user-facing usage only. |
| `docs/DESIGN.md` | Design goals, architecture, internal contracts, rationale, security design, historical/compatibility analyses. |
| `docs/VERIFICATION.md` | New test results or real DSH evidence. Record facts, not design rationale. |
| `SECURITY.md` | Security reporting process and user-facing security commitments. |
| `CHANGELOG.md` | User-visible release history. |

## Commit style

Use short imperative subjects, for example:

```text
Add live output to the call detail panel
Document cooperative cancellation limits
Keep the dock visible when idle
```

## Reporting bugs

Open an issue at
<https://github.com/dawn-lc/dsh-manual-brake/issues> with:

- DSH version and OS;
- affected area (dock, View code, live output, End, or End & retry);
- expected vs observed behavior;
- relevant tool name and error code if one is shown, without API keys or full
  sensitive commands.

For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a
public issue.
