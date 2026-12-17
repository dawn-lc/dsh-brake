/** Shared vocabulary for the Host, HTTP bridge, and Client half of Manual brake. */

/** Cordis plugin name and package identity used in diagnostics. */
export const PLUGIN_NAME = 'manual-brake'

/** Client locale namespace owned by this plugin. */
export const CLIENT_LOCALE_NAMESPACE = 'manualBrake'

/** Exact owner-only Fetch routes registered on the shared /api channel. */
export const ROUTE_BASE = '/api/local/dsh-manual-brake'
export const STATUS_PATH = `${ROUTE_BASE}/status`
export const STOP_PATH = `${ROUTE_BASE}/stop`
export const DETAIL_PATH = `${ROUTE_BASE}/detail`
export const MODEL_RETRY_PATH = `${ROUTE_BASE}/model-retry`

/** Durable structured identity of a manually ended tool call. */
export const STOP_ERROR_NAME = 'ManualBrakeStopError'
export const STOP_ERROR_CODE = 'USER_MANUAL_STOP'

/** Producer identity for the next-step notice attached to the stopped result. */
export const NOTICE_SOURCE_KIND = 'manual-brake'

/** Model-visible user message that starts the retry turn after a stalled model request is ended. */
export const MODEL_RETRY_TEXT = 'The previous model request was manually ended by the user because it had not produced any output for a long time. The user asked you to retry it. Retry the model request now using the existing conversation history.'

/** Upper bound for the opaque Session and call identifiers accepted over HTTP. */
export const MAX_IDENTIFIER_LENGTH = 512

/** Upper bound for one context summary, matching DSH's context-summary convention. */
export const SUMMARY_MAX_CHARS = 120

/**
 * Model-facing failure text for a tool call the user ended.
 * @param {string} toolName - wire name of the ended tool.
 * @returns {string} a self-contained sentence for the tool result and the agent.
 */
export function manualStopMessage(toolName) {
  const name = toolName === '' ? 'the tool' : `"${toolName}"`
  return `Tool call ${name} was manually ended by the user. Its abort signal fired, and any process it had started was asked to stop. `
    + 'Treat this call as cancelled by the user: do not assume it completed or that partial side effects were undone, '
    + 'and do not retry it unless the user explicitly asks.'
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
 * Build the additional, durable context that tells the agent a call was ended by a user action.
 * The message uses the documented `notice` context form and a merge-extensible source kind.
 * @param {{ toolName: string, callId: string, sessionId: string }} record - ended call identity.
 * @param {() => string} createId - fresh MessageId generator.
 * @returns {object} a UserMessage-shaped context accepted by `additionalContexts`.
 */
export function manualStopContext(record, createId) {
  const toolName = record.toolName === '' ? 'unknown tool' : record.toolName
  return {
    id: createId(),
    role: 'user',
    content: [{
      type: 'text',
      text: [
        '[manual-brake] The user manually ended a running tool call by pressing its End button.',
        `Tool: ${JSON.stringify(toolName)}`,
        `Call ID: ${JSON.stringify(record.callId)}`,
        `Session: ${JSON.stringify(record.sessionId)}`,
        'The call\'s abort signal fired, and any process it had started was asked to stop. Treat this call as cancelled by the user. Do not assume it completed, do not assume its partial side effects were undone, and do not retry it unless the user explicitly asks.',
      ].join('\n'),
    }],
    source: {
      kind: NOTICE_SOURCE_KIND,
      form: 'notice',
      summary: boundSummary(`User manually ended ${toolName} (${record.callId})`),
    },
  }
}
