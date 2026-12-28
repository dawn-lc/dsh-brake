/** Shared vocabulary for the Host, HTTP bridge, and Client half of Manual brake. */

/** Cordis row/plugin name used in diagnostics (bundle row id: manual-brake; npm package: dsh-brake). */
export const PLUGIN_NAME = 'manual-brake'

/** Client locale namespace owned by this plugin. */
export const CLIENT_LOCALE_NAMESPACE = 'manualBrake'

/** Exact owner-only Fetch routes registered on the shared /api channel. */
export const ROUTE_BASE = '/api/local/dsh-brake'
export const STATUS_PATH = `${ROUTE_BASE}/status`
export const STOP_PATH = `${ROUTE_BASE}/stop`
export const DETAIL_PATH = `${ROUTE_BASE}/detail`
export const MODEL_RETRY_PATH = `${ROUTE_BASE}/model-retry`
/** Long-lived Server-Sent Events stream of one Session's active rows. */
export const EVENTS_PATH = `${ROUTE_BASE}/events`
/** Long-lived Server-Sent Events stream of one active call's code and live output. */
export const DETAIL_EVENTS_PATH = `${ROUTE_BASE}/detail-events`

/** Durable structured identity of a tool call finalized as stopped at the user's request. */
export const STOP_ERROR_NAME = 'ManualBrakeStopError'
export const STOP_ERROR_CODE = 'USER_MANUAL_STOP'

/** Producer identity for the next-step notice attached to the stopped result. */
export const NOTICE_SOURCE_KIND = 'manual-brake'

/** Model-visible user message that starts the retry turn after a stalled model request is ended. */
export const MODEL_RETRY_TEXT = "A previous main model request produced no new output for a long period and was ended at the user's request. The user explicitly asked you to retry it. Retry the model request now using the existing conversation history."

/** Upper bound for the opaque Session and call identifiers accepted over HTTP. */
export const MAX_IDENTIFIER_LENGTH = 512

/** Upper bound for one context summary, matching DSH's context-summary convention. */
export const SUMMARY_MAX_CHARS = 120

/** Quote a user-supplied note as a JSON string so newlines and quotes stay inert. */
function quotedNote(userNote) {
  return JSON.stringify(userNote)
}

/**
 * Render only the follow-up sentence the user explicitly selected.
 * @param {string | undefined} intent - structured stop intent.
 * @returns {string | undefined} requested follow-up statement, if any.
 */
function followUpStatement(intent) {
  if (intent === 'stop-and-retry') {
    return 'Requested follow-up: the user explicitly asked to stop this call and retry it. A retry is a new action; do not assume the previous attempt produced no side effects.'
  }
  if (intent === 'do-not-retry') {
    return 'Requested follow-up: the user explicitly asked not to retry this call unless they ask again.'
  }
  return undefined
}

/**
 * Model-facing failure text for a tool call the user stopped.
 *
 * The default text states only observable facts: the user requested a stop,
 * the per-call signal was fired, and cleanup/side effects are not confirmed.
 * A reason or a follow-up request appears only when the user explicitly
 * supplied one in the structured stop request.
 * @param {string} toolName - wire name of the stopped tool.
 * @param {{ intent?: string, userNote?: string }} [request] - structured stop request.
 * @returns {string} a self-contained message for the tool result and the agent.
 */
export function manualStopMessage(toolName, request = {}) {
  const name = toolName === '' ? 'the tool' : `"${toolName}"`
  const parts = [
    `Tool call ${name} was stopped at the user's request before a usable result was returned.`,
    'Cancellation is cooperative; cleanup is not confirmed and partial side effects may remain.',
  ]
  const followUp = followUpStatement(request?.intent)
  if (followUp !== undefined) parts.push(followUp)
  if (typeof request?.userNote === 'string' && request.userNote !== '') {
    parts.push(`User-supplied reason (quoted): ${quotedNote(request.userNote)}.`)
  }
  return parts.join(' ')
}

/**
 * Bound a one-line notice summary the same way DSH prompt context does.
 * @param {string} summary - producer account of the event.
 * @returns {string} the summary, ellipsized above the shared bound.
 */
export function boundSummary(summary) {
  return summary.length <= SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * Build the additional, durable factual notice for a user-requested stop.
 * The message uses the documented `notice` context form and a merge-extensible source kind.
 * @param {{ toolName: string, callId: string, sessionId: string, stopRequest?: { intent?: string, userNote?: string } }} record - stopped call identity and structured request.
 * @param {() => string} createId - fresh MessageId generator.
 * @returns {object} a UserMessage-shaped context accepted by `additionalContexts`.
 */
export function manualStopContext(record, createId) {
  const toolName = record.toolName === '' ? 'unknown tool' : record.toolName
  const request = record.stopRequest
    ?? record.firstAbort?.request
    ?? { intent: 'stop' }
  const userNote = typeof request?.userNote === 'string' && request.userNote !== ''
    ? request.userNote
    : undefined
  const followUp = followUpStatement(request?.intent)
  return {
    id: createId(),
    role: 'user',
    content: [{
      type: 'text',
      text: [
        '[manual-brake] Cancellation notice',
        `Tool: ${JSON.stringify(toolName)}`,
        `Call ID: ${JSON.stringify(record.callId)}`,
        `Session: ${JSON.stringify(record.sessionId)}`,
        'A user stop was requested through manual-brake while this call was active.',
        'The plugin fired the per-call abort signal and finalized the call as a user-requested stop.',
        'Process cleanup is not confirmed; partial side effects may remain.',
        userNote !== undefined
          ? `User-supplied reason (quoted): ${quotedNote(userNote)}.`
          : 'User-supplied reason: none.',
        followUp ?? 'Requested follow-up: none stated.',
      ].join('\n'),
    }],
    source: {
      kind: NOTICE_SOURCE_KIND,
      form: 'notice',
      summary: boundSummary(`User requested stop for ${toolName} (${record.callId})`),
    },
  }
}
