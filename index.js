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
 */

import { createManualBrake, fuseSignals, manualStopResult } from './src/brake.js'
import { readLiveToolOutput } from './src/live-output.js'
import { PLUGIN_NAME } from './src/protocol.js'
import { createRouteHandlers } from './src/routes.js'

/** Cordis plugin name used by Loader diagnostics. */
export const name = PLUGIN_NAME

/** Required Host services: the tool pipeline and the authenticated shared API carrier. */
export const inject = ['tools', 'connection']

/**
 * Mount the call-tracking pipeline, manual cancellation, and owner-only routes.
 * @param {any} ctx - plugin context.
 */
export function apply(ctx) {
  const registry = createManualBrake({
    liveOutput: record => readLiveToolOutput(ctx, record),
  })
  const handlers = createRouteHandlers(registry)

  ctx.effect(() => {
    const offExecute = ctx.on('tools/execute', async (exec, next) => {
      const record = registry.begin(exec)
      if (record === undefined) return next()
      const upstream = exec.signal
      const fused = fuseSignals(upstream, record.controller.signal)
      exec.signal = fused.signal
      try {
        const result = await next()
        return record.manuallyStopped ? manualStopResult(record) : result
      } catch (error) {
        // The user's explicit stop is the authoritative outcome even if an
        // inner wrapper reacts to the abort by throwing instead of returning.
        if (record.manuallyStopped) return manualStopResult(record)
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
    const disposers = handlers.routes.map(route => ctx.connection.fetch.register(route))
    return async () => {
      await Promise.allSettled(disposers.map(dispose => Promise.resolve().then(() => dispose())))
    }
  }, 'manual-brake: owner-only routes')
}
