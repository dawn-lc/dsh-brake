/** Exact authenticated Fetch handlers for the manual-brake Client dock. */

import { DETAIL_EVENTS_PATH, DETAIL_PATH, EVENTS_PATH, MAX_IDENTIFIER_LENGTH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from './protocol.js'
import { normalizeStopOptions } from './stop-request.js'

const SSE_HEADERS = Object.freeze({
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store, no-transform',
  'x-accel-buffering': 'no',
})
const encoder = new TextEncoder()

/** Encode one Server-Sent Events frame. JSON escapes newlines, so one data line is enough. */
function encodeEvent(event, data) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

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

/** Method rejection shared by the exact routes. */
function methodNotAllowed(method) {
  return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
    status: 405,
    headers: { allow: method, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Whether a value is a bounded non-empty wire identifier. */
function identifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH
}

/**
 * Build a pull-driven Server-Sent Events response. The producer receives
 * `emit(event, data, final)` and `close()`; only the newest unsent snapshot is
 * retained, so a slow consumer cannot grow an unbounded queue. No timer is
 * scheduled here: frames are written when the Host announces a change.
 * @param {Request} request - incoming request; its signal cancels the stream.
 * @param {(emit: Function, close: () => void) => (() => void) | undefined} start - subscribe and emit the initial frame.
 * @returns {Response} streaming SSE response.
 */
function sseResponse(request, start) {
  let cleanup = null
  let settled = false
  let pending = null
  let wake = null
  let controllerRef = null
  let removeAbort = null
  const wakeUp = () => {
    if (wake === null) return
    const resolve = wake
    wake = null
    resolve()
  }
  const stop = () => {
    if (settled) return
    settled = true
    if (removeAbort !== null) {
      removeAbort()
      removeAbort = null
    }
    if (typeof cleanup === 'function') {
      const release = cleanup
      cleanup = null
      try { release() } catch {}
    }
    wakeUp()
  }
  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller
      const signal = request.signal
      if (signal !== undefined && signal !== null) {
        if (signal.aborted) {
          stop()
          return
        }
        const onAbort = () => {
          stop()
          try { controllerRef?.close() } catch {}
        }
        signal.addEventListener('abort', onAbort, { once: true })
        removeAbort = () => signal.removeEventListener('abort', onAbort)
      }
    },
    async pull(controller) {
      while (pending === null && !settled) {
        await new Promise((resolve) => { wake = resolve })
      }
      if (pending === null) {
        try { controller.close() } catch {}
        return
      }
      const frame = pending
      pending = null
      try { controller.enqueue(encodeEvent(frame.event, frame.data)) } catch {}
      if (settled && pending === null) {
        try { controller.close() } catch {}
      }
    },
    cancel() { stop() },
  }, { highWaterMark: 0 })

  const emit = (event, data, final = false) => {
    if (settled) return
    pending = { event, data }
    if (final) stop()
    wakeUp()
  }

  let registered = null
  try {
    registered = start(emit, stop)
  } catch (error) {
    stop()
    try { controllerRef?.error(error) } catch {}
    return new Response(stream, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }
  if (typeof registered === 'function') {
    if (settled) {
      try { registered() } catch {}
    } else {
      cleanup = registered
    }
  }
  return new Response(stream, { status: 200, headers: SSE_HEADERS })
}

/**
 * Build the authenticated Fetch routes. The carrier has already enforced
 * owner-only admission before these handlers run; no caller-supplied path or
 * selector is used to reach arbitrary Host state.
 * @param {{ snapshot: () => Array<object>, requestStop: (target: { sessionId: string, callId: string, intent?: string, note?: string }) => object, detail: (target: { sessionId: string, callId: string }) => object }} registry - live call registry.
 * @param {{ modelRequests?: { snapshot: () => Array<object> }, retryModelRequest?: (target: { sessionId: string, requestId: string }) => object, liveEvents?: any }} [options] - model request registry, stop-and-retry action, and row event bridge.
 * @returns {{ routes: Array<object>, handleStatus: Function, handleStop: Function, handleDetail: Function, handleModelRetry: Function, handleEvents: Function, handleDetailEvents: Function }} routes and direct handlers.
 */
export function createRouteHandlers(registry, options = {}) {
  const modelRequests = options.modelRequests
  const liveEvents = options.liveEvents
  const retryModelRequest = typeof options.retryModelRequest === 'function'
    ? options.retryModelRequest
    : () => ({ ok: false, error: 'unavailable', message: 'Model request controls are not available.' })

  async function handleStatus(request) {
    if (request.method !== 'GET') return methodNotAllowed('GET')
    return json({
      ok: true,
      calls: registry.snapshot(),
      requests: typeof modelRequests?.snapshot === 'function' ? modelRequests.snapshot() : [],
    })
  }

  async function handleStop(request) {
    if (request.method !== 'POST') return methodNotAllowed('POST')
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
    if (request.method !== 'POST') return methodNotAllowed('POST')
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
    if (request.method !== 'POST') return methodNotAllowed('POST')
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

  /** Long-lived row push stream for one Session. */
  async function handleEvents(request) {
    if (request.method !== 'GET') return methodNotAllowed('GET')
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId')
    if (!identifier(sessionId)) {
      return json({ ok: false, error: 'invalid_request', message: 'Expected a bounded sessionId query parameter.' }, 400)
    }
    if (liveEvents === undefined || liveEvents === null) {
      return json({ ok: false, error: 'unavailable', message: 'Live row events are not available.' }, 503)
    }
    return sseResponse(request, (emit, close) => {
      const unsubscribe = liveEvents.subscribeSession(sessionId, (snapshot) => {
        if (snapshot === null) {
          close()
          return
        }
        emit('state', snapshot)
      })
      emit('state', liveEvents.sessionSnapshot(sessionId))
      return unsubscribe
    })
  }

  /** Long-lived code/live-output push stream for one active call. */
  async function handleDetailEvents(request) {
    if (request.method !== 'GET') return methodNotAllowed('GET')
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId')
    const callId = url.searchParams.get('callId')
    if (!identifier(sessionId) || !identifier(callId)) {
      return json({ ok: false, error: 'invalid_request', message: 'Expected bounded sessionId and callId query parameters.' }, 400)
    }
    if (liveEvents === undefined || liveEvents === null) {
      return json({ ok: false, error: 'unavailable', message: 'Live detail events are not available.' }, 503)
    }
    const probe = liveEvents.detailSnapshot(sessionId, callId)
    if (probe === null || typeof probe !== 'object' || probe.ok !== true) {
      return json(probe !== null && typeof probe === 'object' ? probe : {
        ok: false,
        error: 'not_running',
        message: 'No running tool call matches this Session and call id.',
      }, 409)
    }
    return sseResponse(request, (emit, close) => {
      const opened = liveEvents.subscribeDetail(sessionId, callId, (detail) => {
        if (detail === null) {
          close()
          return
        }
        if (detail.ok === true) {
          emit('detail', detail)
          return
        }
        emit('gone', detail, true)
      })
      if (opened.initial.ok === true) emit('detail', opened.initial)
      else emit('gone', opened.initial, true)
      return opened.unsubscribe
    })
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
    {
      path: EVENTS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: handleEvents,
    },
    {
      path: DETAIL_EVENTS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: handleDetailEvents,
    },
  ]
  return { routes, handleStatus, handleStop, handleDetail, handleModelRetry, handleEvents, handleDetailEvents }
}
