import test from 'node:test'
import assert from 'node:assert/strict'
import { createRouteHandlers } from '../src/routes.js'
import { DETAIL_EVENTS_PATH, DETAIL_PATH, EVENTS_PATH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from '../src/protocol.js'

function fixture(result, options = {}) {
  const calls = []
  const detailCalls = []
  const retryCalls = []
  const registry = {
    snapshot: () => [{ sessionId: 's', callId: 'c', toolName: 'bash', state: 'running', stopping: false }],
    requestStop: (request) => {
      calls.push(request)
      return result ?? {
        ok: true,
        sessionId: 's',
        callId: 'c',
        toolName: 'bash',
        state: 'stopping',
        stopping: true,
      }
    },
    detail: (request) => {
      detailCalls.push(request)
      return {
        ok: true,
        sessionId: 's',
        callId: 'c',
        toolName: 'bash',
        code: 'sleep 1',
        truncated: false,
        output: { available: false, text: '', truncated: false },
      }
    },
  }
  const handlers = createRouteHandlers(registry, {
    ...options,
    retryModelRequest: options.retryModelRequest ?? ((request) => {
      retryCalls.push(request)
      return { ok: true, sessionId: request.sessionId, requestId: request.requestId, state: 'retrying' }
    }),
  })
  const byPath = new Map(handlers.routes.map(route => [route.path, route]))
  return { handlers, byPath, calls, detailCalls, retryCalls }
}

test('routes expose only the intended paths and methods', () => {
  const { byPath } = fixture()
  assert.deepEqual([...byPath.keys()], [STATUS_PATH, STOP_PATH, DETAIL_PATH, MODEL_RETRY_PATH, EVENTS_PATH, DETAIL_EVENTS_PATH])
  assert.deepEqual(byPath.get(STATUS_PATH).methods, ['GET'])
  assert.deepEqual(byPath.get(STOP_PATH).methods, ['POST'])
  assert.deepEqual(byPath.get(DETAIL_PATH).methods, ['POST'])
  assert.deepEqual(byPath.get(MODEL_RETRY_PATH).methods, ['POST'])
  assert.deepEqual(byPath.get(EVENTS_PATH).methods, ['GET'])
  assert.deepEqual(byPath.get(DETAIL_EVENTS_PATH).methods, ['GET'])
  assert.equal(byPath.get(STATUS_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(STOP_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(DETAIL_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(MODEL_RETRY_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(EVENTS_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(DETAIL_EVENTS_PATH).requestBody, 'buffered')
})

test('status returns the live registry snapshot without caching', async () => {
  const { byPath } = fixture()
  const response = await byPath.get(STATUS_PATH).fetch(new Request('http://local' + STATUS_PATH, { method: 'GET' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), {
    ok: true,
    calls: [{ sessionId: 's', callId: 'c', toolName: 'bash', state: 'running', stopping: false }],
    requests: [],
  })
  const post = await byPath.get(STATUS_PATH).fetch(new Request('http://local' + STATUS_PATH, { method: 'POST' }))
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
})

test('status includes active main model requests with their idle times', async () => {
  const requests = [{ id: 'request-1', sessionId: 's', provider: 'p', model: 'm', idleMs: 12000 }]
  const { byPath } = fixture(undefined, { modelRequests: { snapshot: () => requests } })
  const response = await byPath.get(STATUS_PATH).fetch(new Request('http://local' + STATUS_PATH))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).requests, requests)
})

function sseReader(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let ended = false
  const frames = []
  const parse = () => {
    let index
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      let event = 'message'
      const data = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7)
        else if (line.startsWith('data: ')) data.push(line.slice(6))
      }
      if (data.length > 0) frames.push({ event, data: JSON.parse(data.join('\n')) })
    }
  }
  return {
    async next(timeout = 100) {
      const deadline = Date.now() + timeout
      while (frames.length === 0) {
        if (ended) return null
        const remaining = deadline - Date.now()
        if (remaining <= 0) return null
        const result = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), remaining)),
        ])
        if (result.timeout === true) return null
        if (result.done === true) {
          ended = true
          break
        }
        buffer += decoder.decode(result.value, { stream: true })
        parse()
      }
      return frames.shift() ?? null
    },
    async close() {
      try { await reader.cancel() } catch {}
    },
  }
}

test('row events validate their Session and refuse to run without a bridge', async () => {
  const { byPath } = fixture()
  const route = byPath.get(EVENTS_PATH)
  const missing = await route.fetch(new Request('http://local' + EVENTS_PATH))
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).error, 'invalid_request')
  const empty = await route.fetch(new Request('http://local' + EVENTS_PATH + '?sessionId='))
  assert.equal(empty.status, 400)
  const tooLong = await route.fetch(new Request('http://local' + EVENTS_PATH + '?sessionId=' + 'x'.repeat(513)))
  assert.equal(tooLong.status, 400)
  const valid = await route.fetch(new Request('http://local' + EVENTS_PATH + '?sessionId=s'))
  assert.equal(valid.status, 503)
  assert.equal((await valid.json()).error, 'unavailable')
  const post = await route.fetch(new Request('http://local' + EVENTS_PATH + '?sessionId=s', { method: 'POST' }))
  assert.equal(post.status, 405)
})

test('row events push the initial snapshot and every later Host snapshot as SSE', async () => {
  let listener
  let unsubscribed = 0
  const liveEvents = {
    subscribeSession(sessionId, callback) {
      assert.equal(sessionId, 's')
      listener = callback
      return () => { unsubscribed += 1 }
    },
    sessionSnapshot(sessionId) {
      return { ok: true, calls: [{ sessionId, callId: 'c', stopping: false }], requests: [] }
    },
  }
  const { byPath } = fixture(undefined, { liveEvents })
  const response = await byPath.get(EVENTS_PATH).fetch(new Request('http://local' + EVENTS_PATH + '?sessionId=s'))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform')
  const reader = sseReader(response)
  const first = await reader.next()
  assert.equal(first.event, 'state')
  assert.equal(first.data.calls[0].stopping, false)
  listener({ ok: true, calls: [{ sessionId: 's', callId: 'c', stopping: true }], requests: [] })
  const second = await reader.next()
  assert.equal(second.event, 'state')
  assert.equal(second.data.calls[0].stopping, true)
  // Two committed changes announced before the next pull coalesce to the
  // newest snapshot rather than growing a queue.
  listener({ ok: true, calls: [{ sessionId: 's', callId: 'c', stopping: true }], requests: [] })
  listener({ ok: true, calls: [], requests: [] })
  const third = await reader.next()
  assert.equal(third.event, 'state')
  assert.equal(third.data.calls.length, 0)
  await reader.close()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(unsubscribed, 1)
})

test('detail events push snapshots, then a terminal gone frame, and reject unknown calls', async () => {
  let listener
  let unsubscribed = 0
  let running = true
  const liveEvents = {
    detailSnapshot() {
      return running ? { ok: true, code: 'echo hi', truncated: false, output: { available: true, text: 'hi', truncated: false } } : { ok: false, error: 'not_running', message: 'gone' }
    },
    subscribeDetail(sessionId, callId, callback) {
      assert.equal(sessionId, 's')
      assert.equal(callId, 'c')
      listener = callback
      return { initial: liveEvents.detailSnapshot(), unsubscribe: () => { unsubscribed += 1 } }
    },
  }
  const { byPath } = fixture(undefined, { liveEvents })
  const route = byPath.get(DETAIL_EVENTS_PATH)
  const missing = await route.fetch(new Request('http://local' + DETAIL_EVENTS_PATH + '?sessionId=s'))
  assert.equal(missing.status, 400)
  const gone = await route.fetch(new Request('http://local' + DETAIL_EVENTS_PATH + '?sessionId=s&callId=c', { method: 'GET', signal: undefined }))
  assert.equal(gone.status, 200)
  const reader = sseReader(gone)
  const first = await reader.next()
  assert.equal(first.event, 'detail')
  assert.equal(first.data.code, 'echo hi')
  listener({ ok: true, code: 'echo hi (pushed)', truncated: false, output: { available: true, text: 'more', truncated: false } })
  const second = await reader.next()
  assert.equal(second.event, 'detail')
  assert.equal(second.data.output.text, 'more')
  listener({ ok: false, error: 'not_running', message: 'gone' })
  const last = await reader.next()
  assert.equal(last.event, 'gone')
  assert.equal(last.data.error, 'not_running')
  assert.equal(await reader.next(50), null)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(unsubscribed, 1)

  // A call that is not running when the stream opens gets a JSON 409.
  running = false
  const refused = await route.fetch(new Request('http://local' + DETAIL_EVENTS_PATH + '?sessionId=s&callId=c'))
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).error, 'not_running')
})

test('detail events deliver an immediate terminal gone frame when the call settles', async () => {
  let listener
  const liveEvents = {
    detailSnapshot: () => ({ ok: true, code: 'x', truncated: false, output: { available: false, text: '', truncated: false } }),
    subscribeDetail(sessionId, callId, callback) {
      listener = callback
      return { initial: liveEvents.detailSnapshot(), unsubscribe() {} }
    },
  }
  const { byPath } = fixture(undefined, { liveEvents })
  const response = await byPath.get(DETAIL_EVENTS_PATH).fetch(new Request('http://local' + DETAIL_EVENTS_PATH + '?sessionId=s&callId=c'))
  assert.equal(response.status, 200)
  const reader = sseReader(response)
  const first = await reader.next()
  assert.equal(first.event, 'detail')
  assert.equal(first.data.code, 'x')
  listener({ ok: false, error: 'not_running', message: 'gone' })
  const second = await reader.next()
  assert.equal(second.event, 'gone')
  assert.equal(second.data.error, 'not_running')
  assert.equal(await reader.next(50), null)
})

test('stop validates its JSON body before reaching the registry', async () => {
  const { byPath, calls } = fixture()
  const route = byPath.get(STOP_PATH)
  const cases = [
    { body: 'not json', status: 400, error: 'invalid_json' },
    { body: 'null', status: 400, error: 'invalid_request' },
    { body: '{"sessionId":"s"}', status: 400, error: 'invalid_request' },
    { body: '{"sessionId":"","callId":"c"}', status: 400, error: 'invalid_request' },
    { body: JSON.stringify({ sessionId: 's', callId: 'c'.repeat(513) }), status: 400, error: 'invalid_request' },
    { body: '{"sessionId":"s","callId":42}', status: 400, error: 'invalid_request' },
  ]
  for (const item of cases) {
    const response = await route.fetch(new Request('http://local' + STOP_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: item.body,
    }))
    assert.equal(response.status, item.status)
    const json = await response.json()
    assert.equal(json.ok, false)
    assert.equal(json.error, item.error)
  }
  assert.equal(calls.length, 0)
})

test('stop forwards only sessionId and callId and reports conflicts with 409', async () => {
  const accepted = fixture()
  const ok = await accepted.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c', extra: 'ignored' }),
  }))
  assert.equal(ok.status, 200)
  assert.deepEqual(accepted.calls, [{ sessionId: 's', callId: 'c' }])
  assert.equal((await ok.json()).ok, true)

  const conflict = fixture({ ok: false, error: 'not_running', message: 'gone' })
  const missing = await conflict.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c' }),
  }))
  assert.equal(missing.status, 409)
  assert.deepEqual(await missing.json(), { ok: false, error: 'not_running', message: 'gone' })

  const upstream = fixture({ ok: false, error: 'already_cancelling', message: 'already cancelling' })
  const already = await upstream.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c' }),
  }))
  assert.equal(already.status, 409)
  assert.deepEqual(await already.json(), { ok: false, error: 'already_cancelling', message: 'already cancelling' })
  assert.equal((await conflict.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, { method: 'GET' }))).status, 405)
})

test('stop forwards explicit valid intent and a trimmed note only when supplied', async () => {
  const explicit = fixture()
  const ok = await explicit.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: 's',
      callId: 'c',
      intent: 'stop-and-retry',
      note: '  命令卡住了\n第二行  ',
      extra: 'ignored',
    }),
  }))
  assert.equal(ok.status, 200)
  assert.deepEqual(explicit.calls, [{
    sessionId: 's',
    callId: 'c',
    intent: 'stop-and-retry',
    note: '命令卡住了\n第二行',
  }])

  const noteOnly = fixture()
  const noteResponse = await noteOnly.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c', note: '  just a note  ' }),
  }))
  assert.equal(noteResponse.status, 200)
  assert.deepEqual(noteOnly.calls, [{ sessionId: 's', callId: 'c', note: 'just a note' }])

  const blank = fixture()
  const blankResponse = await blank.byPath.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c', intent: 'stop', note: '   \n' }),
  }))
  assert.equal(blankResponse.status, 200)
  assert.deepEqual(blank.calls, [{ sessionId: 's', callId: 'c', intent: 'stop' }])
})

test('stop rejects invalid intent or note before reaching the registry', async () => {
  const { byPath, calls } = fixture()
  const route = byPath.get(STOP_PATH)
  const invalid = [
    { intent: '' },
    { intent: 'retry' },
    { intent: 'stop_and_retry' },
    { intent: null },
    { intent: 1 },
    { intent: {} },
    { note: null },
    { note: 42 },
    { note: ['x'] },
    { note: 'x'.repeat(281) },
  ]
  for (const extra of invalid) {
    const response = await route.fetch(new Request('http://local' + STOP_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 's', callId: 'c', ...extra }),
    }))
    assert.equal(response.status, 400)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.equal(body.error, 'invalid_request')
    assert.equal(typeof body.message, 'string')
  }
  assert.equal(calls.length, 0)
  const atLimit = await route.fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c', note: 'x'.repeat(280) }),
  }))
  assert.equal(atLimit.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].note.length, 280)
})

test('detail returns the active call input on demand after validating its body', async () => {
  const { byPath, detailCalls } = fixture()
  const route = byPath.get(DETAIL_PATH)
  const ok = await route.fetch(new Request('http://local' + DETAIL_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', callId: 'c', extra: 'ignored' }),
  }))
  assert.equal(ok.status, 200)
  assert.deepEqual(detailCalls, [{ sessionId: 's', callId: 'c' }])
  assert.deepEqual(await ok.json(), {
    ok: true,
    sessionId: 's',
    callId: 'c',
    toolName: 'bash',
    code: 'sleep 1',
    truncated: false,
    output: { available: false, text: '', truncated: false },
  })

  for (const body of ['not json', '{"sessionId":"s"}', '{"sessionId":"","callId":"c"}']) {
    const response = await route.fetch(new Request('http://local' + DETAIL_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).ok, false)
  }
  assert.equal(detailCalls.length, 1)
  assert.equal((await route.fetch(new Request('http://local' + DETAIL_PATH, { method: 'GET' }))).status, 405)
})

test('model retry validates its body and forwards only sessionId and requestId', async () => {
  const { byPath, retryCalls } = fixture()
  const route = byPath.get(MODEL_RETRY_PATH)
  const ok = await route.fetch(new Request('http://local' + MODEL_RETRY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', requestId: 'request-1', extra: 'ignored' }),
  }))
  assert.equal(ok.status, 200)
  assert.deepEqual(retryCalls, [{ sessionId: 's', requestId: 'request-1' }])
  assert.deepEqual(await ok.json(), {
    ok: true,
    sessionId: 's',
    requestId: 'request-1',
    state: 'retrying',
  })

  for (const body of ['not json', 'null', '[]', '{"sessionId":"s"}', '{"sessionId":"","requestId":"r"}', '{"sessionId":42,"requestId":"r"}']) {
    const response = await route.fetch(new Request('http://local' + MODEL_RETRY_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).ok, false)
  }
  assert.equal(retryCalls.length, 1)
  assert.equal((await route.fetch(new Request('http://local' + MODEL_RETRY_PATH, { method: 'GET' }))).status, 405)

  const handlers = createRouteHandlers({
    snapshot: () => [],
    requestStop: () => ({}),
    detail: () => ({}),
  }, {
    retryModelRequest: () => ({ ok: false, error: 'not_running', message: 'gone' }),
  })
  const missing = await handlers.handleModelRetry(new Request('http://local' + MODEL_RETRY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', requestId: 'r' }),
  }))
  assert.equal(missing.status, 409)
  assert.deepEqual(await missing.json(), { ok: false, error: 'not_running', message: 'gone' })
})

test('model retry reports unavailable controls without inventing a request', async () => {
  const registry = {
    snapshot: () => [],
    requestStop: () => ({}),
    detail: () => ({}),
  }
  const handlers = createRouteHandlers(registry)
  const response = await handlers.handleModelRetry(new Request('http://local' + MODEL_RETRY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', requestId: 'r' }),
  }))
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'unavailable')
})
