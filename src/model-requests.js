/**
 * Live main-conversation model request tracking.
 *
 * DSH's `llm/stream` waterfall wraps every model stream. Auxiliary calls
 * (session titles, timeline reports, compaction, ...) declare a `purpose`;
 * ordinary Agent-step requests omit it and carry the owning `sessionId`.
 * Watching those streams gives us chunk-level activity without changing the
 * adapter or the Agent loop. The Client can then see how long a request has
 * been silent and ask the Host to stop-and-retry it.
 */

import { randomUUID } from 'node:crypto'

/** Whether a model request belongs to an ordinary Agent step. */
export function isMainModelRequest(options) {
  return options !== null
    && typeof options === 'object'
    && options.purpose === undefined
    && typeof options.sessionId === 'string'
    && options.sessionId !== ''
}

/**
 * Create one per-plugin model request registry.
 * @param {{ now?: () => number, newId?: () => string }} [options] - injectable clock/id source for tests.
 */
export function createModelRequests(options = {}) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? randomUUID
  const onListenerError = typeof options.onListenerError === 'function' ? options.onListenerError : () => {}
  const changeListeners = new Set()
  /** @type {Map<string, { id: string, sessionId: string, provider: string, model: string, startedAt: number, lastActivityAt: number }>} */
  const active = new Map()

  /** Notify live subscribers about request lifecycle and chunk activity. */
  function notify(change) {
    for (const listener of [...changeListeners]) {
      try { listener(change) } catch (error) { onListenerError(error) }
    }
  }

  /** Subscribe to model request changes; the returned function unsubscribes. */
  function subscribe(listener) {
    changeListeners.add(listener)
    return () => { changeListeners.delete(listener) }
  }

  /**
   * Wrap a main model stream for activity tracking; auxiliary streams pass
   * through untouched. The yielded chunks and thrown errors stay unchanged.
   * @param {any} options - GenerateOptions supplied to `llm/stream`.
   * @param {AsyncIterable<any>} inner - downstream model stream.
   * @returns {AsyncIterable<any>}
   */
  function track(options_, inner) {
    if (!isMainModelRequest(options_)) return inner
    return (async function* tracked() {
      const iterator = inner[Symbol.asyncIterator]()
      const record = {
        id: newId(),
        sessionId: options_.sessionId,
        provider: typeof options_.provider === 'string' ? options_.provider : '',
        model: typeof options_.model === 'string' ? options_.model : '',
        startedAt: now(),
        lastActivityAt: now(),
      }
      active.set(record.id, record)
      notify({ type: 'started', sessionId: record.sessionId, requestId: record.id })
      let exhausted = false
      try {
        while (true) {
          const step = await iterator.next()
          if (step.done) {
            exhausted = true
            return
          }
          record.lastActivityAt = now()
          notify({ type: 'activity', sessionId: record.sessionId, requestId: record.id, at: record.lastActivityAt })
          yield step.value
        }
      } finally {
        const removed = active.delete(record.id)
        if (removed) notify({ type: 'ended', sessionId: record.sessionId, requestId: record.id })
        if (!exhausted) {
          const close = iterator.return?.bind(iterator)
          if (close !== undefined) await close()
        }
      }
    })()
  }

  /** @returns {Array<object>} fresh per-request views with current idle durations. */
  function snapshot() {
    const at = now()
    return [...active.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(record => ({
        ...record,
        idleMs: Math.max(0, at - record.lastActivityAt),
      }))
  }

  /** @param {unknown} requestId - registry-issued id. @returns {object | undefined} fresh view. */
  function get(requestId) {
    if (typeof requestId !== 'string') return undefined
    const record = active.get(requestId)
    return record === undefined ? undefined : { ...record }
  }

  /** Remove one active request immediately (used when a retry claims it). */
  function take(requestId, sessionId) {
    const record = active.get(requestId)
    if (record === undefined || record.sessionId !== sessionId) return undefined
    active.delete(requestId)
    notify({ type: 'taken', sessionId: record.sessionId, requestId: record.id })
    return { ...record }
  }

  /** Release tracking state when the plugin unloads. */
  function clear() {
    const records = [...active.values()]
    active.clear()
    for (const record of records) notify({ type: 'cleared', sessionId: record.sessionId, requestId: record.id })
  }

  return { track, snapshot, get, take, clear, subscribe }
}
