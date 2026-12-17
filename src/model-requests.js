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
  /** @type {Map<string, { id: string, sessionId: string, provider: string, model: string, startedAt: number, lastActivityAt: number }>} */
  const active = new Map()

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
      let exhausted = false
      try {
        while (true) {
          const step = await iterator.next()
          if (step.done) {
            exhausted = true
            return
          }
          record.lastActivityAt = now()
          yield step.value
        }
      } finally {
        active.delete(record.id)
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
    return { ...record }
  }

  /** Release tracking state when the plugin unloads. */
  function clear() {
    active.clear()
  }

  return { track, snapshot, get, take, clear }
}
