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
import { createManualBrake, fuseSignals, manualStopResult } from './src/brake.js'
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

/**
 * Mount the call-tracking pipeline, model-request watch, manual cancellation,
 * and owner-only routes.
 * @param {any} ctx - plugin context.
 */
export function apply(ctx) {
  const registry = createManualBrake({
    liveOutput: record => readLiveToolOutput(ctx, record),
  })
  const modelRequests = createModelRequests()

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

  const handlers = createRouteHandlers(registry, { modelRequests, retryModelRequest })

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
}
