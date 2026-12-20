import test from 'node:test'
import assert from 'node:assert/strict'
import { createRouteHandlers } from '../src/routes.js'
import { DETAIL_PATH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from '../src/protocol.js'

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
  assert.deepEqual([...byPath.keys()], [STATUS_PATH, STOP_PATH, DETAIL_PATH, MODEL_RETRY_PATH])
  assert.deepEqual(byPath.get(STATUS_PATH).methods, ['GET'])
  assert.deepEqual(byPath.get(STOP_PATH).methods, ['POST'])
  assert.deepEqual(byPath.get(DETAIL_PATH).methods, ['POST'])
  assert.deepEqual(byPath.get(MODEL_RETRY_PATH).methods, ['POST'])
  assert.equal(byPath.get(STATUS_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(STOP_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(DETAIL_PATH).requestBody, 'buffered')
  assert.equal(byPath.get(MODEL_RETRY_PATH).requestBody, 'buffered')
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
