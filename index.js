/**
 * Host half of Manual brake.
 *
 * Every dispatched tool call gets its own AbortController. The controller is
 * fused with the existing timeout and Agent signals, so ending one call never
 * cancels the Agent turn and never disables timeout enforcement. The wrapper
 * replaces whatever the aborted body returned with one normalized manual-stop
 * failure plus explicit next-step context for the agent. Nested PTC calls use
 * the same wrapper, and the PTC bridge forwards their attached context to the
 * owning Agent even when the program catches the rejection.
 *
 * A separate model-request watch observes main `llm/stream` calls for activity.
 * When the user ends a long-silent request, the Host aborts the current Agent
 * turn (DSH's only supported way to cancel an in-flight adapter stream) and
 * queues an explicit follow-up turn asking the Agent to retry with the existing
 * conversation history.
 */

import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { createManualBrake, fuseSignals, manualStopResult } from './src/brake.js'
import { createLiveEvents } from './src/live-events.js'
import { readLiveToolOutput } from './src/live-output.js'
import { createModelRequests } from './src/model-requests.js'
import { MODEL_RETRY_TEXT, PLUGIN_NAME } from './src/protocol.js'
import { createRouteHandlers } from './src/routes.js'

/** Cordis plugin name used by Loader diagnostics. */
export const name = PLUGIN_NAME

/** Required Host services: the tool pipeline and the authenticated shared API carrier. */
export const inject = ['tools', 'connection']

/** User message that starts the retry turn after a long-silent model request is ended at the user's request. */
function createModelRetryMessage() {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: MODEL_RETRY_TEXT }],
    source: { kind: 'manual-brake' },
  }
}

/** Selectable values for the user-facing preferences (also mirrored in client.js). */
export const CONFIG_CHOICES = Object.freeze({
  showCallIds: Object.freeze(['show', 'hide']),
  modelIdleSeconds: Object.freeze(['5', '10', '15', '30', '60']),
  liveOutput: Object.freeze(['show', 'hide']),
  liveOutputChars: Object.freeze(['8192', '16384', '32768', '65536']),
})

/** Defaults preserve the behavior of earlier releases without an explicit config row. */
export const CONFIG_DEFAULTS = Object.freeze({
  showCallIds: 'show',
  modelIdleSeconds: '10',
  liveOutput: 'show',
  liveOutputChars: '32768',
})

/**
 * DSH reads this native Schemastery schema and projects only its volatile
 * fields into the Plugins-page Configuration form. Volatile values are live
 * references: the Host callback below reads the current `.get()` on every
 * detail read, and the Client follows the same entry through configForms.
 */
export const Config = z.object({
  showCallIds: z.union(['show', 'hide']).default(CONFIG_DEFAULTS.showCallIds).loose().volatile(),
  modelIdleSeconds: z.union(['5', '10', '15', '30', '60']).default(CONFIG_DEFAULTS.modelIdleSeconds).loose().volatile(),
  liveOutput: z.union(['show', 'hide']).default(CONFIG_DEFAULTS.liveOutput).loose().volatile(),
  liveOutputChars: z.union(['8192', '16384', '32768', '65536']).default(CONFIG_DEFAULTS.liveOutputChars).loose().volatile(),
})

/** Read one live or plain config field with a safe default for injected tests. */
function configChoice(config, key) {
  let raw = config !== null && typeof config === 'object' ? config[key] : undefined
  if (raw !== null && typeof raw === 'object' && typeof raw.get === 'function') {
    try { raw = raw.get() } catch { raw = undefined }
  }
  return typeof raw === 'string' && CONFIG_CHOICES[key].includes(raw) ? raw : CONFIG_DEFAULTS[key]
}

/**
 * Mount the call-tracking pipeline, model-request watch, manual cancellation,
 * and owner-only routes.
 * @param {any} ctx - plugin context.
 * @param {Record<string, unknown>} [config] - parsed live Config fields supplied by DSH.
 */
export function apply(ctx, config = {}) {
  const registry = createManualBrake({
    liveOutput: record => {
      if (configChoice(config, 'liveOutput') === 'hide') return undefined
      return readLiveToolOutput(ctx, record, Number(configChoice(config, 'liveOutputChars')))
    },
  })
  const modelRequests = createModelRequests()
  const liveEvents = createLiveEvents({
    registry,
    modelRequests,
    getJobs: () => typeof ctx.get === 'function' ? ctx.get('jobs') : undefined,
    isLiveOutputEnabled: () => configChoice(config, 'liveOutput') === 'show',
    onListenerError: (error) => {
      ctx.logger?.warn?.('manual-brake: live listener failed (%s)', error instanceof Error ? error.name : typeof error)
    },
  })

  /**
   * Abort the stalled request's turn and queue a retry turn. The request record
   * must still be active and its Agent must still be running at click time.
   */
  function retryModelRequest({ sessionId, requestId }) {
    const notRunning = {
      ok: false,
      error: 'not_running',
      message: 'No matching running model request is available to retry.',
    }
    const record = modelRequests.get(requestId)
    if (record === undefined || record.sessionId !== sessionId) return notRunning
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const agent = agents !== null && typeof agents === 'object' && typeof agents.get === 'function'
      ? agents.get(sessionId)
      : undefined
    if (agent === undefined || agent === null || agent.status !== 'running') return notRunning

    try {
      // The same prompt-level cancel as DSH's Stop: it aborts options.signal and
      // therefore cancels the adapter stream promptly. keepInbox preserves work
      // the user had already queued; the follow-up below is the retry turn.
      agent.cancel({ kind: 'user' }, { keepInbox: true })
      agent.followup(createModelRetryMessage())
    } catch (error) {
      ctx.logger?.warn?.(
        'manual-brake: could not restart model request %s in %s (%s)',
        String(requestId), String(sessionId), error instanceof Error ? error.name : typeof error,
      )
      return { ok: false, error: 'retry_failed', message: 'Could not restart the model request.' }
    }
    modelRequests.take(requestId, sessionId)
    return { ok: true, sessionId, requestId, state: 'retrying' }
  }

  const handlers = createRouteHandlers(registry, { modelRequests, retryModelRequest, liveEvents })

  ctx.effect(() => {
    const offExecute = ctx.on('tools/execute', async (exec, next) => {
      const record = registry.begin(exec)
      if (record === undefined) return next()
      const upstream = exec.signal
      const fused = fuseSignals(upstream, record.controller.signal)
      exec.signal = fused.signal
      try {
        const result = await next()
        // Only a manual request that won first-abort attribution may replace
        // the native result. Upstream timeout/Agent/parent cancellation keeps
        // DSH's own cancellation result and wording.
        return record.firstAbort?.source === 'manual' ? manualStopResult(record) : result
      } catch (error) {
        // A manual request that won first-abort attribution finalizes the call
        // as a user-requested stop even if an inner wrapper reacts by throwing.
        if (record.firstAbort?.source === 'manual') return manualStopResult(record)
        throw error
      } finally {
        registry.finish(record)
        exec.signal = upstream
        fused.dispose()
      }
    })
    return () => {
      offExecute()
      registry.dispose()
    }
  }, 'manual-brake: tool execution')

  ctx.effect(() => {
    const offStream = ctx.on('llm/stream', (options, next) => {
      const inner = next()
      return modelRequests.track(options, inner)
    })
    return () => {
      offStream()
      modelRequests.clear()
    }
  }, 'manual-brake: model requests')

  ctx.effect(() => {
    const disposers = handlers.routes.map(route => ctx.connection.fetch.register(route))
    return async () => {
      await Promise.allSettled(disposers.map(dispose => Promise.resolve().then(() => dispose())))
    }
  }, 'manual-brake: owner-only routes')

  ctx.effect(() => () => { liveEvents.dispose() }, 'manual-brake: live events')

  // We ship a dedicated configuration page (registered by the Client below).
  // Tell the optional DSH Settings service not to generate a second generic
  // page for this same entry. If Settings is absent, everything still works.
  if (typeof ctx.inject === 'function' && ctx.fiber !== undefined) {
    ctx.inject(['settings'], child => {
      if (typeof child.effect !== 'function') return
      const settings = child.get?.('settings') ?? child.settings
      if (settings === null || typeof settings !== 'object' || typeof settings.configure !== 'function') return
      child.effect(() => settings.configure({ auto: false }, ctx.fiber), 'manual-brake: config page policy')
    })
  }
}
