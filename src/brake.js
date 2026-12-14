/**
 * Per-call manual cancellation state for the Host half.
 *
 * The registry tracks calls from `tools/execute` until their wrapper settles.
 * `requestStop` cancels only the per-call AbortController; it never touches the
 * Agent turn's caller-owned signal, so the agent keeps running and receives a
 * manual-stop tool result plus explicit next-step context.
 */

import { randomUUID } from 'node:crypto'
import {
  STOP_ERROR_CODE,
  STOP_ERROR_NAME,
  manualStopContext,
  manualStopMessage,
} from './protocol.js'

/** Separator that cannot collide with Session or call identifiers in ordinary use. */
const KEY_SEPARATOR = '\u0000'
/** Bound for one on-demand call-input response. */
export const MAX_DETAIL_CHARS = 65536

/**
 * Compose the internal lookup key for one Session's call.
 * @param {string} sessionId - owning Session id.
 * @param {string} callId - tool call identity within that Session.
 * @returns {string} unique map key.
 */
export function callKey(sessionId, callId) {
  return `${sessionId}${KEY_SEPARATOR}${callId}`
}

/**
 * Produce a short, single-line label for the active-call dock from the call's
 * already-parsed arguments. This is presentation only and never decides which
 * call is stopped; the Session id and call id remain the identity.
 * @param {unknown} args - parsed tool arguments visible at dispatch.
 * @returns {string} a bounded human hint, or an empty string.
 */
export function summarizeCallArguments(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return ''
  const fields = ['description', 'summary', 'title', 'command', 'file_path', 'path', 'query', 'url', 'prompt', 'recipient', 'name']
  for (const field of fields) {
    const value = args[field]
    if (typeof value !== 'string') continue
    const line = value.replace(/\s+/g, ' ').trim()
    if (line === '') continue
    return line.length <= 160 ? line : `${line.slice(0, 159)}…`
  }
  return ''
}

/**
 * Format the on-demand "view code" payload for one running call. Executable
 * calls show their code/command/script directly; other tools show their full
 * parsed input as formatted JSON. The result is bounded so one huge argument
 * cannot bloat the authenticated detail response.
 * @param {unknown} args - parsed tool arguments.
 * @returns {{ code: string, truncated: boolean }} display text and bound flag.
 */
export function formatCallInput(args) {
  let text
  if (typeof args === 'string') {
    text = args
  } else if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
    if (typeof args.code === 'string') text = args.code
    else if (typeof args.command === 'string') text = args.command
    else if (typeof args.script === 'string') text = args.script
    else {
      try { text = JSON.stringify(args, null, 2) } catch { text = String(args) }
    }
  } else {
    try { text = JSON.stringify(args, null, 2) ?? String(args) } catch { text = String(args) }
  }
  const value = typeof text === 'string' ? text : ''
  return {
    code: value.length > MAX_DETAIL_CHARS ? value.slice(0, MAX_DETAIL_CHARS) : value,
    truncated: value.length > MAX_DETAIL_CHARS,
  }
}

/**
 * Create the cancellation reason visible to a stopped tool via `signal.reason`.
 * Its message is meaningful for tools that log the abort reason; `AbortError`
 * lets the standard tool pipeline classify ordinary cooperative cancellation.
 * @returns {Error} a fresh abort reason.
 */
export function createStopReason() {
  const reason = new Error('Tool call ended manually by the user')
  reason.name = 'AbortError'
  return reason
}

/**
 * Fuse the caller or inner-wrapper signal with this call's manual-stop signal.
 * Unlike replacing the signal, fusion preserves timeout and Agent cancellation.
 * @param {AbortSignal} upstream - signal visible when this wrapper was entered.
 * @param {AbortSignal} manual - this call's manual brake signal.
 * @returns {{ signal: AbortSignal, dispose: () => void }} fused signal and cleanup.
 */
export function fuseSignals(upstream, manual) {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([upstream, manual]), dispose() {} }
  }
  const controller = new AbortController()
  const listeners = []
  const abort = (source) => { if (!controller.signal.aborted) controller.abort(source.reason) }
  const fromUpstream = () => abort(upstream)
  const fromManual = () => abort(manual)
  upstream.addEventListener('abort', fromUpstream, { once: true })
  manual.addEventListener('abort', fromManual, { once: true })
  listeners.push([upstream, fromUpstream], [manual, fromManual])
  if (upstream.aborted) abort(upstream)
  else if (manual.aborted) abort(manual)
  return {
    signal: controller.signal,
    dispose() {
      for (const [source, listener] of listeners) source.removeEventListener('abort', listener)
      listeners.length = 0
    },
  }
}

/**
 * Build the normalized failed tool result for a manually stopped execution.
 * It replaces any successful or tool-specific failure the body produced after
 * the user's action, carries durable error identity, and attaches an explicit
 * notice that survives nested PTC dispatch through `additionalContexts`.
 * @param {{ toolName: string, callId: string, sessionId: string }} record - stopped call.
 * @param {() => string} [createId] - fresh MessageId generator.
 * @returns {object} a `ToolExecutionFailure` accepted by the engine.
 */
export function manualStopResult(record, createId = randomUUID) {
  const message = manualStopMessage(record.toolName)
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${message}` }],
    error: {
      message,
      info: { name: STOP_ERROR_NAME, code: STOP_ERROR_CODE },
    },
    additionalContexts: [manualStopContext(record, createId)],
  }
}

/**
 * @typedef {object} BrakeRecord
 * @property {string} key
 * @property {string} sessionId
 * @property {string} callId
 * @property {string} rootCallId
 * @property {string} toolName
 * @property {string} title
 * @property {symbol | undefined} token
 * @property {'running' | 'settled'} state
 * @property {boolean} stopping
 * @property {boolean} manuallyStopped
 * @property {number} startedAt
 * @property {number | undefined} stoppedAt
 * @property {number} order
 * @property {AbortController | undefined} controller
 * @property {unknown} arguments
 */

/**
 * Create one isolated registry. A plugin instance owns exactly one registry.
 * @param {{ now?: () => number, liveOutput?: (record: BrakeRecord) => ({ text: string, truncated?: boolean } | undefined) }} [options] - injectable clock and optional live-output provider.
 * @returns {ReturnType<typeof registryApi>} registry operations.
 */
export function createManualBrake(options = {}) {
  const now = options.now ?? Date.now
  const liveOutput = typeof options.liveOutput === 'function' ? options.liveOutput : () => undefined
  /** @type {Map<string, BrakeRecord>} */
  const active = new Map()
  let order = 0

  /** @param {any} exec - pipeline execution with an owning Agent. */
  function identityOf(exec) {
    const sessionId = exec?.agent?.id
    const callId = exec?.callId
    if (typeof sessionId !== 'string' || sessionId === '' || typeof callId !== 'string' || callId === '') {
      return undefined
    }
    return { sessionId, callId }
  }

  /** Build a fresh record from a pipeline execution input. */
  function makeRecord(exec) {
    const { sessionId, callId } = identityOf(exec)
    return {
      key: callKey(sessionId, callId),
      sessionId,
      callId,
      rootCallId: typeof exec.rootCallId === 'string' && exec.rootCallId !== '' ? String(exec.rootCallId) : callId,
      toolName: typeof exec.name === 'string' ? exec.name : '',
      title: summarizeCallArguments(exec.arguments),
      token: exec.token,
      state: 'running',
      stopping: false,
      manuallyStopped: false,
      startedAt: now(),
      stoppedAt: undefined,
      order: ++order,
      controller: undefined,
      arguments: exec.arguments,
    }
  }

  /**
   * Start tracking one execution about to dispatch.
   * @param {any} exec - execution entering tools/execute.
   * @returns {BrakeRecord | undefined} record, or undefined for agent-less calls.
   */
  function begin(exec) {
    const identity = identityOf(exec)
    if (identity === undefined) return undefined
    const record = makeRecord(exec)
    record.controller = new AbortController()
    active.set(record.key, record)
    return record
  }

  /** Build the public accepted response for an active call. */
  function accepted(record) {
    return {
      ok: true,
      sessionId: record.sessionId,
      callId: record.callId,
      toolName: record.toolName,
      state: 'stopping',
      stopping: true,
    }
  }

  /** Mark a record and abort its per-call signal exactly once. */
  function stopRecord(record) {
    if (!record.manuallyStopped) {
      record.manuallyStopped = true
      record.stopping = true
      record.stoppedAt = now()
    }
    if (record.controller !== undefined && !record.controller.signal.aborted) {
      record.controller.abort(createStopReason())
    }
  }

  /**
   * Ask the Host to end one currently dispatched call.
   * The abort itself is synchronous; the tool body decides how quickly it
   * reaches quiescence, and its wrapper reports when it has settled.
   * @param {{ sessionId: string, callId: string }} target - owning Session and call id.
   * @returns {{ ok: true, sessionId: string, callId: string, toolName: string, state: 'stopping', stopping: true }
   *   | { ok: false, error: 'not_running', message: string }} outcome.
   */
  function requestStop({ sessionId, callId }) {
    const key = callKey(sessionId, callId)
    const activeRecord = active.get(key)
    if (activeRecord !== undefined) {
      stopRecord(activeRecord)
      return accepted(activeRecord)
    }
    return {
      ok: false,
      error: 'not_running',
      message: 'No running tool call matches this Session and call id.',
    }
  }

  /**
   * Return the on-demand input/code of one active call. Only live calls can be
   * inspected; settling removes the record so stale panels fail explicitly.
   * @param {{ sessionId: string, callId: string }} target - Session and call id.
   * @returns {{ ok: true, sessionId: string, callId: string, toolName: string, code: string, truncated: boolean,
   *   output: { available: boolean, text: string, truncated: boolean } }
   *   | { ok: false, error: 'not_running', message: string }} detail result.
   */
  function detail({ sessionId, callId }) {
    const record = active.get(callKey(sessionId, callId))
    if (record === undefined) {
      return {
        ok: false,
        error: 'not_running',
        message: 'No running tool call matches this Session and call id.',
      }
    }
    const input = formatCallInput(record.arguments)
    const live = liveOutput(record)
    const output = live !== undefined && live !== null && typeof live.text === 'string'
      ? { available: true, text: live.text, truncated: live.truncated === true }
      : { available: false, text: '', truncated: false }
    return {
      ok: true,
      sessionId: record.sessionId,
      callId: record.callId,
      toolName: record.toolName,
      code: input.code,
      truncated: input.truncated,
      output,
    }
  }

  /**
   * Stop tracking a dispatch that has reached quiescence.
   * @param {BrakeRecord} record - record returned by begin().
   */
  function finish(record) {
    if (active.get(record.key) === record) active.delete(record.key)
    record.state = 'settled'
  }

  /**
   * Public live view used by the Client dock; contains no AbortControllers.
   * Only calls that have entered dispatch are listed; calls still preparing or
   * waiting for approval are not shown as stoppable processes.
   * @returns {Array<object>} running calls ordered by start.
   */
  function snapshot() {
    return [...active.values()]
      .sort((a, b) => a.order - b.order)
      .map(record => ({
        sessionId: record.sessionId,
        callId: record.callId,
        rootCallId: record.rootCallId,
        toolName: record.toolName,
        title: record.title,
        state: record.state,
        stopping: record.stopping,
        startedAt: record.startedAt,
      }))
  }

  /** Release maps on plugin unload; in-flight wrappers still restore their own state. */
  function dispose() {
    active.clear()
  }

  return {
    begin,
    requestStop,
    detail,
    finish,
    snapshot,
    dispose,
  }
}
