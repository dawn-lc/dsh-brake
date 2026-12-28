# dsh-brake

[![npm](https://img.shields.io/npm/v/dsh-brake.svg)](https://www.npmjs.com/package/dsh-brake)
[![CI](https://github.com/dawn-lc/dsh-brake/actions/workflows/ci.yml/badge.svg)](https://github.com/dawn-lc/dsh-brake/actions/workflows/ci.yml)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

Manual brake for DeepSeek Harness (DSH) gives you two controls while the agent is
working:

- **Stop one tool call** that is taking too long or doing the wrong thing,
  without cancelling the rest of the agent's turn.
- **End a stalled model request and ask for a retry** when the main response has
  produced no new output for 10 seconds (by default).

The controls live in a **Running tool calls** dock directly above the message
box. The dock is always visible, even when nothing is running. It shows a short
idle note in that case.

Read this in [Chinese](README.zh.md).

## Install

1. Open DSH and go to **Plugins → Add plugin**.
2. Install **dsh-brake** from npm, or point the plugin manager at a local
   checkout if you already have one.
3. Make sure **Manual brake for tool calls and model requests** is enabled on
   the Plugins page.

Requires DeepSeek Harness `0.4.0-rc.1` or a later release in the `0.4` line.
The dock and configuration card are built from DSH's shared UI primitives
(`@deepseek-ai/dsh-client-ui-primitives`), which ship with that release. The
earlier `0.3` line and `0.4.0-alpha.1` are no longer supported. No extra
packages need to be installed.

## Use

### The dock

For each session, the dock appears above the message box and stays there. When
there are no running tool calls and no stalled model requests, it says:

> No active tool calls or stalled model requests.

While work is running, each active tool call gets its own row. A row shows the
tool name, a short summary of its arguments, the full call ID, and buttons for
**View code**, **Options**, and **End**. Calls started by a program are marked
**Nested** and get their own rows too.

Only calls that have actually started running are listed. A call that is still
being prepared, waiting for approval, or already finished does not appear. After
the last row disappears, the dock remains in place and returns to its idle note.

### View code and live output

Click **View code** on a row to inspect what the call is doing before you stop
it:

- **Call code / input** shows the command, script, or code for executable
  tools. For other tools it shows the arguments as formatted JSON.
- **Live output** is available for the built-in `bash` and `pwsh` tools while
  they run. It refreshes about every 0.7 seconds while the panel is open.
- Click **Hide code** to collapse the panel.

| Tool | What View code shows | Live output while running |
| --- | --- | --- |
| Built-in `bash` / `pwsh` | The command | **Yes** |
| `run_code` / `cua_run_code` | The program code | No |
| Other tools | The command when available, otherwise formatted input | No |

By default, live output shows the most recent 32,768 characters and marks the
text when it is truncated. The View code panel shows up to 65,536 characters of
call input. You can change the live output limit on the plugin's **Settings**
tab. For tools without live output, wait for the result to appear in the normal
conversation.

### Stop a tool call

Click **End** on the row for the call you want to stop. The button changes to
**Stopping…** and the row disappears once the call has actually settled. The
normal conversation then shows a failed tool result for that call.

By default, **End** sends only a neutral notice: the call was stopped at your
request before a usable result was returned, cleanup is not confirmed, and
partial side effects may remain. It does not guess why you stopped or whether
you want to retry.

If you want to say more, open **Options** on the same row before clicking
**End**:

- **After stopping, ask the agent to:** choose **Nothing specific (default)**,
  **Retry this call**, or **Do not retry this call**.
- **Note for the agent (optional):** add a short reason or instruction, up to
  280 characters. The note is sent as a quoted user-supplied reason.

Your choices apply when you press **End** on that row. They stay with that row
until you change them. With no choice and no note, the default neutral notice
is unchanged.

Parallel calls and nested subcalls have independent rows. Ending one call does
not cancel the other calls in the turn. If you end a parent program, the
program runtime also stops its running subcalls; those subcalls are only marked
as individually stopped if you clicked their own **End** button.

If another cancellation (such as a timeout or the agent being stopped) has
already started, **End** reports that the call is already being cancelled. The
original cancellation result is kept and no manual-stop notice is added.

### End a stalled model request

When a **main** model request has produced no new output for 10 seconds (by
default), the dock shows a **Model request** row with the provider/model, the
silent seconds, and an **End & retry** button. You can change the wait time on
the plugin's **Settings** tab.

Clicking **End & retry** ends the current agent turn, including the stalled
model request, and queues a visible follow-up message asking the agent to retry
using the existing conversation history. Once the cancelled turn has settled,
the retry runs as the next turn.

This action is turn-level. Other work in the same turn also stops, and the
retry appears as a new user turn rather than silently retrying the same step.
Input you had already queued is kept.

Only the main response is tracked. Internal housekeeping requests (such as
session titles, timeline reports, and compaction) are not listed. A tool call
that is still generating its arguments has not started yet, so it has no row
of its own; if its model request stays silent, the **Model request** row is the
one to use.

### What your agent is told

When you click **End**, the agent sees a failed tool result and a persistent
notice that you requested a stop. By default the notice states only the facts:
the call was stopped at your request before a usable result was returned,
cancellation is cooperative, cleanup is not confirmed, and partial side effects
may remain. It does not claim to know your motive and does not forbid retrying.

If you choose an option explicitly:

- **Retry this call** tells the agent that you asked to stop this call and
  retry it, and reminds it that a retry is a new action whose side effects are
  not guaranteed to be absent.
- **Do not retry this call** tells the agent that you asked it not to retry
  unless you ask again.
- A **note** is quoted as a user-supplied reason. It is not turned into a
  retry request or a prohibition on its own.

If you select no follow-up and enter no note, the notice says that no reason
was supplied and no follow-up was requested.

For a stalled model request, **End & retry** adds a visible user message
explaining that the main model request produced no new output for a long period
and was ended at your request, and that you explicitly asked the agent to retry
from the existing conversation history. The cancelled turn ends with DSH's
normal user-cancellation record, not a manual tool stop.

## Configuration

Open **Plugins**, select **Manual brake for tool calls and model requests**, and
open its **Settings** tab. Use the configuration card at the top of that tab.
Changes are stored in your DSH profile and apply to the dock immediately without
a restart.

| Setting | What it controls | Choices | Default |
| --- | --- | --- | --- |
| **Show call IDs in tool rows** | Whether the full call ID is visible in each tool row | Show / Hide | Show |
| **Treat a main model request as stalled after** | How long a main model request must go without new output before its row appears | 5 / 10 / 15 / 30 / 60 seconds | 10 seconds |
| **Show live output for built-in shell calls** | Whether View code shows running output for the built-in `bash` and `pwsh` tools | Show / Hide | Show |
| **Live output limit** | How much of the most recent live output is shown | 8,192 / 16,384 / 32,768 / 65,536 characters | 32,768 characters |

**Show call IDs** and **Show live output** are switches that save as soon as
you toggle them; their stored values remain the schema's `show` / `hide`
strings. **Treat a main model request as stalled after** and **Live output
limit** are compact dropdowns: open one and choose a value from the table.
Every change saves automatically and applies to the dock immediately, and the
card reports loading, read-only, saving, saved, and save-failed states. Hiding
live output still lets you inspect the call code and input; it also disables
the live output dropdown until live output is shown again. The switches,
dropdown menus, icons, code blocks, buttons, and notices come from DSH's
shared UI primitives, so their colors and states follow DSH itself. The
settings card uses the same compact grouped layout as the other DSH plugins,
with muted 12px notes and footnotes. Only the dock card and the settings card's
compact grouped two-column rows and dropdown trigger keep a small scoped layout
stylesheet built from DSH tokens.

## Privacy

- The plugin makes no external network requests. It runs locally inside DSH
  and uses only the local connection to the DSH host.
- Active call state is held in memory for the current DSH process and is
  cleared when DSH restarts. The plugin writes no credentials or call records
  to disk. Preferences you change on the **Settings** tab are stored in your DSH
  profile configuration by DSH.
- The controls are available only to you through the local DSH interface. They
  are not exposed as tools the agent can call.
- An intent or note you enter in **Options** becomes part of the conversation
  history and is visible to the agent, just like a message you send. Do not put
  secrets in a note.

## Limitations

- **Stopping is cooperative.** Built-in shell tools try to stop their child
  processes when asked. JavaScript tools running in the same process cannot be
  force-killed; a tool that does not respond to a stop request may take longer,
  and its row stays on **Stopping…** until it actually finishes. Use DSH's
  normal turn-stop control as a fallback.
- **One call per click.** Ending a call does not cancel parallel calls or the
  agent's turn. Ending a parent program also stops its running subcalls through
  the program runtime; those subcalls are not separately marked as manual stops
  unless you clicked their own **End**.
- **End is a request, not proof of cleanup.** It does not confirm that a tool
  cleaned up or undid partial side effects. If the call was already being
  cancelled by a timeout, the agent, or a parent program, your click reports
  that it is already being cancelled and keeps the original result.
- **Controls are above the message box, not inside each tool card.** This
  placement keeps the controls stable across DSH updates. Only active calls are
  listed; preparing, waiting-for-approval, and finished calls are not.
- **End & retry ends the whole turn.** Anything else running in that turn also
  stops. Already queued input is kept, and the retry starts as a new visible
  user turn. It is not a transparent retry of just one attempt.
- **Only main model requests are tracked.** Auxiliary requests are not listed.
  A model row appears only after the configured wait time without any new
  output (10 seconds by default) and disappears when output resumes. A request
  that has already finished, or is waiting between automatic retries, has no
  active row.
- **Tool End does not change the model request or system prompt.** It produces
  the failed tool result and notice described above. Only model **End & retry**
  adds a visible retry message.
- **The dock never auto-hides.** When nothing is active it stays visible and
  shows its idle note. Only the activity rows are removed.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The dock is not visible | Confirm the bundle is enabled on the Plugins page and refresh the DSH page. When enabled, the dock should always show at least its idle note. |
| A tool is running but has no row | Only calls that have actually started are listed. Calls still being prepared, waiting for approval, or already finished do not appear. |
| A tool is preparing but there is no End button | The call has not started yet. If its model request stays silent for the configured wait time (10 seconds by default), use the separate **Model request** row. |
| **View code** says the input could not be loaded | The call may have finished between the refresh and the click. View code works only while the call is active. |
| Live output is unavailable | Live output is supported only for the built-in `bash` and `pwsh` tools. Wait for the result in the normal conversation for other tools. |
| The button stays on **Stopping…** | The tool has not finished yet. Some in-process tools cannot be stopped quickly; use DSH's turn-stop control as a fallback. |
| No **Model request** row during a long wait | Only the main model request appears, and only after the configured wait time with no new output (10 seconds by default). New output resets the wait. Auxiliary requests are excluded. If the request just finished or is waiting between automatic retries, there is no active row. |
| **End & retry** says the request is no longer running | The request finished, or new output resumed and reset the timer before you clicked. Nothing was cancelled. Check the conversation for the latest state. |
| **End** says the call is already being cancelled | A timeout, the agent, or a parent program began cancelling the call first. Wait for that original result; no manual-stop notice was added. |
| The agent received a different follow-up than expected | Check **Options** before clicking End. By default no reason or follow-up is sent; **Retry this call**, **Do not retry this call**, and the optional note are sent only when you enter them. |
| The interface language is not what I expected | The plugin includes `en`, `zh`, `ja`, `es`, `fr`, `de`, `ru`, and `pt`. If your language is not matched, DSH falls back through its language settings. |

## Support

- Bugs and feature requests:
  <https://github.com/dawn-lc/dsh-brake/issues>
- Source code and releases:
  <https://github.com/dawn-lc/dsh-brake>
- npm package:
  <https://www.npmjs.com/package/dsh-brake>

When reporting a bug, include your DSH version, operating system, the affected
tool name (not its secrets), and whether the problem is with the dock, View
code, live output, End, or End & retry. Do not include API keys or full
sensitive commands.

## License

The original work in this repository is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), a source-available license that is not OSI-approved open source. © dawn-lc. The icon combines Phosphor Icons Fill `octagon` and `stop` glyphs under the MIT License on a custom gradient; those third-party glyphs remain under MIT and are not relicensed under MITNC-1.0. See [THIRD-PARTY-NOTICES.md](docs/THIRD-PARTY-NOTICES.md).
