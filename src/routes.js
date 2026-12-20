/** Exact authenticated Fetch handlers for the manual-brake Client dock. */

import { DETAIL_PATH, MAX_IDENTIFIER_LENGTH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from './protocol.js'
import { normalizeStopOptions } from './stop-request.js'

/** JSON response with no-store caching. */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** Whether a value is a bounded non-empty wire identifier. */
function identifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH
}

/**
 * Build the four Fetch routes. The carrier has already enforced owner-only
 * admission before these handlers run; no caller-supplied path or selector is
 * used to reach arbitrary Host state.
 * @param {{ snapshot: () => Array<object>, requestStop: (target: { sessionId: string, callId: string, intent?: string, note?: string }) => object, detail: (target: { sessionId: string, callId: string }) => object }} registry - live call registry.
 * @param {{ modelRequests?: { snapshot: () => Array<object> }, retryModelRequest?: (target: { sessionId: string, requestId: string }) => object }} [options] - model request registry and stop-and-retry action.
 * @returns {{ routes: Array<object>, handleStatus: Function, handleStop: Function, handleDetail: Function, handleModelRetry: Function }} routes and direct handlers.
 */
export function createRouteHandlers(registry, options = {}) {
  const modelRequests = options.modelRequests
  const retryModelRequest = typeof options.retryModelRequest === 'function'
    ? options.retryModelRequest
    : () => ({ ok: false, error: 'unavailable', message: 'Model request controls are not available.' })

  async function handleStatus(request) {
    if (request.method !== 'GET') {
      return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
        status: 405,
        headers: { allow: 'GET', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    return json({
      ok: true,
      calls: registry.snapshot(),
      requests: typeof modelRequests?.snapshot === 'function' ? modelRequests.snapshot() : [],
    })
  }

  async function handleStop(request) {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
        status: 405,
        headers: { allow: 'POST', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    let body
    try {
      body = await request.json()
    } catch {
      return json({ ok: false, error: 'invalid_json', message: 'Expected a JSON request body.' }, 400)
    }
    if (body === null || typeof body !== 'object' || !identifier(body.sessionId) || !identifier(body.callId)) {
      return json({
        ok: false,
        error: 'invalid_request',
        message: 'Expected JSON with string sessionId and callId.',
      }, 400)
    }
    const options = normalizeStopOptions({ intent: body.intent, note: body.note })
    if (!options.ok) {
      return json({ ok: false, error: 'invalid_request', message: options.message }, 400)
    }
    const target = { sessionId: body.sessionId, callId: body.callId }
    if (body.intent !== undefined) target.intent = options.intent
    if (options.note !== undefined) target.note = options.note
    const result = registry.requestStop(target)
    return json(result, result.ok ? 200 : 409)
  }

  async function handleDetail(request) {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
        status: 405,
        headers: { allow: 'POST', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    let body
    try {
      body = await request.json()
    } catch {
      return json({ ok: false, error: 'invalid_json', message: 'Expected a JSON request body.' }, 400)
    }
    if (body === null || typeof body !== 'object' || !identifier(body.sessionId) || !identifier(body.callId)) {
      return json({
        ok: false,
        error: 'invalid_request',
        message: 'Expected JSON with string sessionId and callId.',
      }, 400)
    }
    const result = registry.detail({ sessionId: body.sessionId, callId: body.callId })
    return json(result, result.ok ? 200 : 409)
  }

  async function handleModelRetry(request) {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
        status: 405,
        headers: { allow: 'POST', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    let body
    try {
      body = await request.json()
    } catch {
      return json({ ok: false, error: 'invalid_json', message: 'Expected a JSON request body.' }, 400)
    }
    if (body === null || typeof body !== 'object' || !identifier(body.sessionId) || !identifier(body.requestId)) {
      return json({
        ok: false,
        error: 'invalid_request',
        message: 'Expected JSON with string sessionId and requestId.',
      }, 400)
    }
    const result = retryModelRequest({ sessionId: body.sessionId, requestId: body.requestId })
    const status = result.ok ? 200 : result.error === 'unavailable' ? 503 : 409
    return json(result, status)
  }

  const routes = [
    {
      path: STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: handleStatus,
    },
    {
      path: STOP_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handleStop,
    },
    {
      path: DETAIL_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handleDetail,
    },
    {
      path: MODEL_RETRY_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handleModelRetry,
    },
  ]
  return { routes, handleStatus, handleStop, handleDetail, handleModelRetry }
}
