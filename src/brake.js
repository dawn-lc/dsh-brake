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
import { createStopRequest, normalizeStopOptions } from './stop-request.js'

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
 * @param {object} [stopRequest] - structured stop request carried on the reason.
 * @returns {Error} a fresh abort reason; its `stopRequest` property carries intent/note.
 */
export function createStopReason(stopRequest = createStopRequest()) {
  const reason = new Error("Tool call stopped at the user's request (manual-brake)")
  reason.name = 'AbortError'
  reason.stopRequest = stopRequest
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
  const request = record.stopRequest ?? record.firstAbort?.request ?? { intent: 'stop' }
  const message = manualStopMessage(record.toolName, request)
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${message}` }],
    error: {
      message,
      info: { name: STOP_ERROR_NAME, code: STOP_ERROR_CODE },
    },
    additionalContexts: [manualStopContext({ ...record, stopRequest: request }, createId)],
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
 * @property {{ source: 'upstream' | 'manual', at: number, reason?: unknown, request?: object } | undefined} firstAbort
 * @property {{ version: 1, requestId: string, origin: 'manual-brake', actor: 'user', intent: string, userNote?: string, requestedAt: number } | undefined} stopRequest
 * @property {(() => void) | undefined} detachUpstream
 * @property {number} startedAt
 * @property {number | undefined} stoppedAt
 * @property {number} order
 * @property {AbortController | undefined} controller
 * @property {unknown} arguments
 */

/**
 * Create one isolated registry. A plugin instance owns exactly one registry.
 * @param {{ now?: () => number, newId?: () => string, liveOutput?: (record: BrakeRecord) => ({ text: string, truncated?: boolean } | undefined) }} [options] - injectable clock, id source and optional live-output provider.
 * @returns {ReturnType<typeof registryApi>} registry operations.
 */
export function createManualBrake(options = {}) {
  const now = options.now ?? Date.now
  const newId = typeof options.newId === 'function' ? options.newId : randomUUID
  const liveOutput = typeof options.liveOutput === 'function' ? options.liveOutput : () => undefined
  /** @type {Map<string, BrakeRecord>} */
  const active = new Map()
  const changeListeners = new Set()
  const onListenerError = typeof options.onListenerError === 'function' ? options.onListenerError : () => {}
  let order = 0

  /** Tell live subscribers that the active-call set or one row changed. */
  function notify(change) {
    for (const listener of [...changeListeners]) {
      try { listener(change) } catch (error) { onListenerError(error) }
    }
  }

  /** Subscribe to row changes; the returned function unsubscribes. */
  function subscribe(listener) {
    changeListeners.add(listener)
    return () => { changeListeners.delete(listener) }
  }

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
      firstAbort: undefined,
      stopRequest: undefined,
      detachUpstream: undefined,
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
    // First-abort attribution: observe the caller/upstream signal before this
    // wrapper fuses its per-call controller with it. Only a manual request
    // that wins this race may finalize the call as a manual stop.
    const upstream = exec.signal
    if (upstream !== undefined && upstream !== null && typeof upstream === 'object') {
      if (upstream.aborted === true) {
        record.firstAbort = { source: 'upstream', at: now(), reason: upstream.reason }
      } else if (typeof upstream.addEventListener === 'function') {
        const onUpstreamAbort = () => {
          if (record.firstAbort === undefined) {
            record.firstAbort = { source: 'upstream', at: now(), reason: upstream.reason }
          }
        }
        upstream.addEventListener('abort', onUpstreamAbort, { once: true })
        record.detachUpstream = () => {
          if (typeof upstream.removeEventListener === 'function') {
            upstream.removeEventListener('abort', onUpstreamAbort)
          }
        }
      }
    }
    active.set(record.key, record)
    notify({ type: 'started', sessionId: record.sessionId, callId: record.callId, key: record.key, record })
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

  /**
   * Ask the Host to end one currently dispatched call.
   * The abort itself is synchronous; the tool body decides how quickly it
   * reaches quiescence, and its wrapper reports when it has settled.
   * If the upstream timeout/Agent/parent signal aborted first, the manual stop
   * is refused (`already_cancelling`) so the native cancellation attribution
   * and result are preserved.
   * @param {{ sessionId: string, callId: string, intent?: string, note?: string }} target - owning Session, call id, and optional explicit stop options.
   * @returns {{ ok: true, sessionId: string, callId: string, toolName: string, state: 'stopping', stopping: true }
   *   | { ok: false, error: 'not_running' | 'already_cancelling' | 'invalid_request', message: string }} outcome.
   */
  function requestStop({ sessionId, callId, intent, note }) {
    const key = callKey(sessionId, callId)
    const activeRecord = active.get(key)
    if (activeRecord !== undefined) {
      if (activeRecord.firstAbort !== undefined) {
        if (activeRecord.firstAbort.source === 'manual') return accepted(activeRecord)
        return {
          ok: false,
          error: 'already_cancelling',
          message: 'This tool call is already being cancelled upstream.',
        }
      }
      const options = normalizeStopOptions({ intent, note })
      if (!options.ok) {
        return { ok: false, error: 'invalid_request', message: options.message }
      }
      const requestedAt = now()
      const request = createStopRequest({
        intent: options.intent,
        ...(options.note !== undefined ? { note: options.note } : {}),
        requestedAt,
        requestId: newId(),
      })
      activeRecord.firstAbort = { source: 'manual', at: requestedAt, request }
      activeRecord.stopRequest = request
      activeRecord.manuallyStopped = true
      activeRecord.stopping = true
      activeRecord.stoppedAt = requestedAt
      if (activeRecord.controller !== undefined && !activeRecord.controller.signal.aborted) {
        activeRecord.controller.abort(createStopReason(request))
      }
      notify({ type: 'stopping', sessionId: activeRecord.sessionId, callId: activeRecord.callId, key: activeRecord.key, record: activeRecord })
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
    const removed = active.get(record.key) === record
    if (removed) active.delete(record.key)
    if (typeof record.detachUpstream === 'function') record.detachUpstream()
    record.detachUpstream = undefined
    record.state = 'settled'
    if (removed) notify({ type: 'finished', sessionId: record.sessionId, callId: record.callId, key: record.key, record })
  }

  /** Return the live record for one call, for event bridging only. */
  function getRecord({ sessionId, callId }) {
    return active.get(callKey(sessionId, callId))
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
    const records = [...active.values()]
    active.clear()
    for (const record of records) {
      if (typeof record.detachUpstream === 'function') record.detachUpstream()
      record.detachUpstream = undefined
      notify({ type: 'disposed', sessionId: record.sessionId, callId: record.callId, key: record.key, record })
    }
  }

  return {
    begin,
    requestStop,
    detail,
    finish,
    snapshot,
    subscribe,
    getRecord,
    dispose,
  }
}
