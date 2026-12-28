/**
 * Host-side event bridge for the dock.
 *
 * The call registry, main model request watch, and DSH Job output events are
 * the only sources of truth. This module turns their committed changes into
 * session row snapshots and per-call detail snapshots for long-lived push
 * streams. It never schedules a periodic read: timers exist only to coalesce
 * a burst of already-announced changes (model chunk activity, Job output) into
 * one snapshot, and to push once when that burst ends.
 */

import { findLiveJob, matchesLiveJob } from './live-output.js'

/** Shortest gap between snapshots pushed for continuous model chunk activity. */
export const MODEL_ACTIVITY_PUSH_MS = 250
/** Coalescing window for Job output events before one detail snapshot is pushed. */
export const DETAIL_PUSH_COALESCE_MS = 100

const KEY_SEPARATOR = '\u0000'

function detailKey(sessionId, callId) {
  return `${sessionId}${KEY_SEPARATOR}${callId}`
}

/**
 * Create the live event bridge.
 * @param {{
 *   registry: any,
 *   modelRequests: any,
 *   getJobs?: () => any,
 *   isLiveOutputEnabled?: () => boolean,
 *   now?: () => number,
 *   setTimer?: (callback: () => void, ms: number) => any,
 *   clearTimer?: (timer: any) => void,
 *   activityWindowMs?: number,
 *   detailCoalesceMs?: number,
 *   onListenerError?: (error: unknown) => void,
 * }} options - live sources and injectable timing for tests.
 */
export function createLiveEvents(options) {
  const {
    registry,
    modelRequests,
    getJobs = () => undefined,
    isLiveOutputEnabled = () => true,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    activityWindowMs = MODEL_ACTIVITY_PUSH_MS,
    detailCoalesceMs = DETAIL_PUSH_COALESCE_MS,
    onListenerError = () => {},
  } = options

  /** @type {Map<string, Set<(snapshot: object | null) => void>>} */
  const sessionListeners = new Map()
  /** @type {Map<string, any>} pending model activity trailing flush per Session. */
  const modelTimers = new Map()
  /** @type {Map<string, number>} last row snapshot pushed per Session. */
  const modelLastPublish = new Map()
  /** @type {Map<string, Set<object>>} detail subscriptions by Session + call id. */
  const detailSubs = new Map()
  let disposed = false

  function safeCall(listener, value) {
    try { listener(value) } catch (error) { onListenerError(error) }
  }

  function armTimer(callback, ms) {
    const timer = setTimer(callback, ms)
    if (timer !== null && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref()
    return timer === undefined ? 0 : timer
  }

  function snapshotFor(sessionId) {
    return {
      ok: true,
      calls: registry.snapshot().filter(call => call.sessionId === sessionId),
      requests: modelRequests.snapshot().filter(request => request.sessionId === sessionId),
    }
  }

  function hasSessionListeners(sessionId) {
    const listeners = sessionListeners.get(sessionId)
    return listeners !== undefined && listeners.size > 0
  }

  function emitSession(sessionId) {
    if (disposed) return
    const listeners = sessionListeners.get(sessionId)
    if (listeners === undefined || listeners.size === 0) return
    let snapshot
    try { snapshot = snapshotFor(sessionId) } catch { return }
    for (const listener of [...listeners]) safeCall(listener, snapshot)
  }

  function clearModelTimer(sessionId) {
    const timer = modelTimers.get(sessionId)
    if (timer === undefined) return
    modelTimers.delete(sessionId)
    clearTimer(timer)
  }

  /** Push the current rows immediately (structurally changed state). */
  function publishSessionNow(sessionId) {
    clearModelTimer(sessionId)
    modelLastPublish.set(sessionId, now())
    emitSession(sessionId)
  }

  /**
   * Coalesce continuous model activity: push the leading change immediately,
   * then at most one trailing snapshot per window. The trailing snapshot is
   * built from the live registry, so it carries the exact idle time and the
   * Client can anchor local threshold timers without receiving every token.
   */
  function onModelActivity(sessionId) {
    if (!hasSessionListeners(sessionId) || modelTimers.has(sessionId)) return
    const at = now()
    const last = modelLastPublish.get(sessionId)
    if (last === undefined || at - last >= activityWindowMs) {
      modelLastPublish.set(sessionId, at)
      emitSession(sessionId)
      return
    }
    const delay = Math.max(1, activityWindowMs - (at - last))
    let timer
    timer = armTimer(() => {
      if (modelTimers.get(sessionId) === timer) modelTimers.delete(sessionId)
      if (disposed) return
      modelLastPublish.set(sessionId, now())
      emitSession(sessionId)
    }, delay)
    modelTimers.set(sessionId, timer)
  }

  function onModelEvent(event) {
    if (disposed || event === null || typeof event !== 'object') return
    if (event.type === 'activity') {
      if (typeof event.sessionId === 'string') onModelActivity(event.sessionId)
      return
    }
    if (typeof event.sessionId === 'string' && event.sessionId !== '') publishSessionNow(event.sessionId)
  }

  function closeDetails(sessionId, callId, finalValue) {
    const set = detailSubs.get(detailKey(sessionId, callId))
    if (set === undefined) return
    for (const sub of [...set]) closeDetailSub(sub, finalValue)
  }

  function onRegistryEvent(event) {
    if (disposed || event === null || typeof event !== 'object') return
    if (event.type === 'finished' || event.type === 'disposed') {
      closeDetails(event.sessionId, event.callId, {
        ok: false,
        error: 'not_running',
        message: 'No running tool call matches this Session and call id.',
      })
    }
    if (typeof event.sessionId === 'string' && event.sessionId !== '') publishSessionNow(event.sessionId)
  }

  /* --------------------------------------------------------- session rows */

  /**
   * Subscribe to committed row changes for one Session. The listener receives
   * a full row snapshot on every change and `null` when the bridge is disposed.
   * @returns {() => void} unsubscribe.
   */
  function subscribeSession(sessionId, listener) {
    if (disposed) return () => {}
    let set = sessionListeners.get(sessionId)
    if (set === undefined) {
      set = new Set()
      sessionListeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
      const current = sessionListeners.get(sessionId)
      if (current === undefined) return
      current.delete(listener)
      if (current.size === 0) {
        sessionListeners.delete(sessionId)
        clearModelTimer(sessionId)
        modelLastPublish.delete(sessionId)
      }
    }
  }

  /* --------------------------------------------------------------- detail */

  function cancelDetailTimer(sub) {
    if (sub.timer === null) return
    clearTimer(sub.timer)
    sub.timer = null
  }

  function releaseDetailSub(sub) {
    if (sub.released) return
    sub.released = true
    cancelDetailTimer(sub)
    const unsubscribeJobs = sub.unsubscribeJobs
    sub.unsubscribeJobs = null
    if (typeof unsubscribeJobs === 'function') {
      try { unsubscribeJobs() } catch (error) { onListenerError(error) }
    }
    const set = detailSubs.get(sub.key)
    if (set !== undefined) {
      set.delete(sub)
      if (set.size === 0) detailSubs.delete(sub.key)
    }
  }

  function closeDetailSub(sub, finalValue) {
    if (sub.closed) return
    sub.closed = true
    releaseDetailSub(sub)
    if (finalValue !== undefined) safeCall(sub.listener, finalValue)
  }

  function flushDetail(sub) {
    if (sub.closed || disposed) return
    let result
    try {
      result = registry.detail({ sessionId: sub.sessionId, callId: sub.callId })
    } catch {
      return
    }
    if (result === null || typeof result !== 'object') return
    if (result.ok !== true) {
      closeDetailSub(sub, {
        ok: false,
        error: 'not_running',
        message: 'No running tool call matches this Session and call id.',
      })
      return
    }
    const serialized = JSON.stringify(result)
    if (sub.lastSerialized === serialized) return
    sub.lastSerialized = serialized
    safeCall(sub.listener, result)
  }

  function scheduleDetail(sub) {
    if (sub.closed || disposed || sub.timer !== null) return
    const timer = armTimer(() => {
      if (sub.timer !== timer) return
      sub.timer = null
      flushDetail(sub)
    }, detailCoalesceMs)
    sub.timer = timer
  }

  function onJobEvent(sub, record, event) {
    if (sub.closed || disposed || event === null || typeof event !== 'object') return
    if (event.type === 'output') {
      if (sub.jobId !== undefined && event.id === sub.jobId) scheduleDetail(sub)
      return
    }
    const job = event.job
    if (job === null || typeof job !== 'object') return
    if (sub.jobId === undefined) {
      if (event.type === 'registered' && matchesLiveJob(record, job)) {
        sub.jobId = job.id
        scheduleDetail(sub)
      }
      return
    }
    if (job.id !== sub.jobId) return
    // A settlement's final output is announced by an output event as well;
    // schedule one coalesced read so the last tail is included.
    if (event.type === 'settled' || event.type === 'removed') scheduleDetail(sub)
  }

  function detailSnapshot(sessionId, callId) {
    try {
      return registry.detail({ sessionId, callId })
    } catch {
      return {
        ok: false,
        error: 'not_running',
        message: 'No running tool call matches this Session and call id.',
      }
    }
  }

  /**
   * Subscribe to one active call's code/live-output snapshots. The current
   * detail is returned as `initial` and pushed on every Job output change
   * (coalesced); the listener receives `{ ok: false, error: 'not_running' }`
   * when the call settles and `null` when the bridge is disposed.
   * @returns {{ initial: object, unsubscribe: () => void }} initial snapshot and cleanup.
   */
  function subscribeDetail(sessionId, callId, listener) {
    const initial = detailSnapshot(sessionId, callId)
    if (disposed || initial.ok !== true) {
      return { initial, unsubscribe() {} }
    }
    let record
    try {
      record = typeof registry.getRecord === 'function' ? registry.getRecord({ sessionId, callId }) : undefined
    } catch { record = undefined }

    const sub = {
      key: detailKey(sessionId, callId),
      sessionId,
      callId,
      listener,
      closed: false,
      released: false,
      timer: null,
      unsubscribeJobs: null,
      jobId: undefined,
      lastSerialized: JSON.stringify(initial),
    }
    let set = detailSubs.get(sub.key)
    if (set === undefined) {
      set = new Set()
      detailSubs.set(sub.key, set)
    }
    set.add(sub)

    // Observe the Job stream only while a panel is open and live output is
    // enabled. The registry read still enforces identity and its own fence.
    const jobs = record === undefined ? undefined : getJobs()
    const isShellCall = record !== undefined
      && (record.toolName === 'bash' || record.toolName === 'pwsh')
      && record.arguments !== null && typeof record.arguments === 'object'
      && typeof record.arguments.command === 'string' && record.arguments.command !== ''
    if (isShellCall && jobs !== undefined && jobs !== null
      && typeof jobs.events?.subscribe === 'function'
      && typeof jobs.list === 'function'
      && isLiveOutputEnabled() === true) {
      const matched = findLiveJob(jobs, record)
      if (matched !== undefined) sub.jobId = matched.id
      try {
        const unsubscribe = jobs.events.subscribe({ owner: sessionId }, event => onJobEvent(sub, record, event))
        if (typeof unsubscribe === 'function') sub.unsubscribeJobs = unsubscribe
      } catch (error) {
        onListenerError(error)
      }
    }

    return { initial, unsubscribe: () => closeDetailSub(sub) }
  }

  const unsubscribeRegistry = typeof registry.subscribe === 'function' ? registry.subscribe(onRegistryEvent) : () => {}
  const unsubscribeModels = typeof modelRequests.subscribe === 'function' ? modelRequests.subscribe(onModelEvent) : () => {}

  /** Stop observing sources, notify every open stream, and clear timers. */
  function dispose() {
    if (disposed) return
    disposed = true
    try { unsubscribeRegistry() } catch {}
    try { unsubscribeModels() } catch {}
    for (const set of [...detailSubs.values()]) {
      for (const sub of [...set]) closeDetailSub(sub, null)
    }
    detailSubs.clear()
    for (const sessionId of [...modelTimers.keys()]) clearModelTimer(sessionId)
    modelTimers.clear()
    modelLastPublish.clear()
    for (const [sessionId, set] of [...sessionListeners]) {
      sessionListeners.delete(sessionId)
      for (const listener of [...set]) safeCall(listener, null)
    }
  }

  return {
    sessionSnapshot: snapshotFor,
    subscribeSession,
    detailSnapshot,
    subscribeDetail,
    dispose,
  }
}
