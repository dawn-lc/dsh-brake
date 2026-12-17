import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { apply, inject, name } from '../index.js'
import { DETAIL_PATH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from '../src/protocol.js'

function createHost() {
  const listeners = new Map()
  const routes = new Map()
  const disposers = []
  const agents = new Map()
  const ctx = {
    get(name) {
      return name === 'agents' ? { get: id => agents.get(id) } : undefined
    },
    logger: { warn() {} },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        listeners.set(event, current.filter(item => item !== listener))
      }
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      },
    },
  }
  apply(ctx)
  return {
    listeners,
    routes,
    agents,
    async cleanup() {
      for (const dispose of disposers.reverse()) await dispose()
    },
  }
}

function execution(overrides = {}) {
  return {
    token: Symbol('execution'),
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'bash',
    agent: { id: 'session-one' },
    signal: new AbortController().signal,
    ...overrides,
  }
}

async function stop(host, sessionId, callId) {
  const response = await host.routes.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, callId }),
  }))
  return { status: response.status, body: await response.json() }
}

async function status(host) {
  const response = await host.routes.get(STATUS_PATH).fetch(new Request('http://local' + STATUS_PATH))
  return response.json()
}

async function retryModel(host, sessionId, requestId) {
  const response = await host.routes.get(MODEL_RETRY_PATH).fetch(new Request('http://local' + MODEL_RETRY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, requestId }),
  }))
  return { status: response.status, body: await response.json() }
}

test('host registration exposes the four routes and declares its dependencies', () => {
  assert.equal(name, 'manual-brake')
  assert.deepEqual(inject, ['tools', 'connection'])
  const host = createHost()
  try {
    assert.deepEqual([...host.routes.keys()], [STATUS_PATH, STOP_PATH, DETAIL_PATH, MODEL_RETRY_PATH])
    assert.equal(host.listeners.get('tools/execute').length, 1)
    assert.equal(host.listeners.get('llm/stream').length, 1)
  } finally {
    return host.cleanup()
  }
})

test('stopping a live process-backed call ends its child process and keeps the caller signal live', async () => {
  const host = createHost()
  const caller = new AbortController()
  const exec = execution({
    signal: caller.signal,
    arguments: { command: 'node -e "setTimeout(() => process.exit(0), 30000)"' },
  })
  let childPid
  let childExit
  let childExited
  const exited = new Promise(resolve => { childExited = resolve })
  try {
    const execute = host.listeners.get('tools/execute')[0]
    const bodyStarted = Promise.withResolvers()
    const pending = execute(exec, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 30000)'], {
        stdio: 'ignore',
      })
      childPid = child.pid
      // The tool body observes the signal it receives exactly like a cooperative tool.
      exec.signal.addEventListener('abort', () => { child.kill() }, { once: true })
      child.once('spawn', () => bodyStarted.resolve())
      child.once('exit', () => {
        resolve({ isError: false, value: {}, content: [{ type: 'text', text: 'finished' }] })
        childExited()
      })
    }))
    await bodyStarted.promise
    const live = await status(host)
    assert.equal(live.calls.length, 1)
    assert.equal(live.calls[0].callId, 'call-1')
    assert.equal(live.calls[0].state, 'running')
    const detailResponse = await host.routes.get(DETAIL_PATH).fetch(new Request('http://local' + DETAIL_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-one', callId: 'call-1' }),
    }))
    assert.equal(detailResponse.status, 200)
    const detail = await detailResponse.json()
    assert.equal(detail.ok, true)
    assert.match(detail.code, /setTimeout/)
    assert.equal(detail.truncated, false)
    assert.deepEqual(detail.output, { available: false, text: '', truncated: false })

    const before = Date.now()
    const stopped = await stop(host, 'session-one', 'call-1')
    assert.equal(stopped.status, 200)
    assert.equal(stopped.body.ok, true)
    assert.equal(stopped.body.stopping, true)

    const result = await pending
    const elapsed = Date.now() - before
    assert.ok(elapsed < 5000, `stop should not wait for the 30s command (took ${elapsed}ms)`)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /manually ended by the user/)
    assert.equal(result.error.info.code, 'USER_MANUAL_STOP')
    assert.equal(result.additionalContexts.length, 1)
    assert.equal(result.additionalContexts[0].role, 'user')
    assert.match(result.additionalContexts[0].content[0].text, /user manually ended a running tool call/i)
    assert.equal(caller.signal.aborted, false)
    assert.equal(Number.isInteger(childPid), true)
    await exited
    assert.equal(exec.signal, caller.signal)
    assert.deepEqual((await status(host)).calls, [])
  } finally {
    await host.cleanup()
  }
})

test('manual stop preserves an upstream timeout signal and fuses it with the per-call stop', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const timeout = new AbortController()
    const exec = execution({ callId: 'call-timeout', signal: timeout.signal })
    let observedSignal
    const execute = host.listeners.get('tools/execute')[0]
    const pending = execute(exec, () => new Promise(resolve => {
      observedSignal = exec.signal
      exec.signal.addEventListener('abort', () => {
        resolve({ isError: true, content: [{ type: 'text', text: 'Error: aborted' }], error: { message: 'aborted' } })
      }, { once: true })
    }))
    assert.notEqual(observedSignal, caller.signal)
    assert.notEqual(observedSignal, timeout.signal)
    timeout.abort(new Error('timeout fired'))
    await pending
    assert.equal(observedSignal.aborted, true)
    assert.equal(observedSignal.reason.message, 'timeout fired')
    assert.equal(caller.signal.aborted, false)
    assert.equal(exec.signal, timeout.signal)
  } finally {
    await host.cleanup()
  }
})

test('nested PTC subcalls are distinguishable and stopping one leaves its parent program active', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const rootExec = execution({ token: Symbol('root'), callId: 'root', signal: caller.signal })
    const nestedExec = execution({
      token: Symbol('nested'),
      callId: 'root:ptc:1',
      rootCallId: 'root',
      name: 'bash',
      signal: caller.signal,
    })
    const execute = host.listeners.get('tools/execute')[0]
    let releaseRoot
    const rootPending = execute(rootExec, () => new Promise(resolve => { releaseRoot = resolve }))
    let nestedObserved
    const nestedPending = execute(nestedExec, () => new Promise(resolve => {
      nestedObserved = nestedExec.signal
      nestedExec.signal.addEventListener('abort', () => resolve({
        isError: true,
        content: [{ type: 'text', text: 'Error: aborted' }],
        error: { message: 'aborted' },
      }), { once: true })
    }))
    assert.deepEqual((await status(host)).calls.map(call => call.callId), ['root', 'root:ptc:1'])

    const stopped = await stop(host, 'session-one', 'root:ptc:1')
    assert.equal(stopped.body.state, 'stopping')
    const nestedResult = await nestedPending
    assert.equal(nestedObserved.aborted, true)
    assert.equal(caller.signal.aborted, false)
    assert.equal(rootExec.signal.aborted, false)
    assert.equal(nestedResult.isError, true)
    assert.equal(nestedResult.error.info.code, 'USER_MANUAL_STOP')
    // The PTC bridge forwards this attached context to the enclosing run_code result.
    assert.equal(nestedResult.additionalContexts.length, 1)
    assert.deepEqual((await status(host)).calls.map(call => call.callId), ['root'])
    releaseRoot({ isError: false, value: {}, content: [] })
    await rootPending
    assert.deepEqual((await status(host)).calls, [])
  } finally {
    await host.cleanup()
  }
})

test('cleanup removes routes and listeners and an unknown call reports not_running', async () => {
  const host = createHost()
  assert.deepEqual(await stop(host, 'missing', 'missing'), {
    status: 409,
    body: { ok: false, error: 'not_running', message: 'No running tool call matches this Session and call id.' },
  })
  await host.cleanup()
  assert.equal(host.routes.size, 0)
  assert.equal(host.listeners.get('tools/execute').length, 0)
  assert.equal(host.listeners.get('llm/stream').length, 0)
})

test('ending a stalled model request cancels the Agent turn and queues a retry follow-up', async () => {
  const host = createHost()
  try {
    const events = []
    const agent = {
      status: 'running',
      cancel(cause, options) { events.push(['cancel', cause, options]) },
      followup(message) { events.push(['followup', message]) },
    }
    host.agents.set('session-one', agent)
    let release
    const gate = new Promise(resolve => { release = resolve })
    async function* downstream() {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      await gate
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    const onStream = host.listeners.get('llm/stream')[0]
    const options = {
      provider: 'test-provider',
      model: 'test-model',
      sessionId: 'session-one',
      messages: [],
    }

    // Auxiliary requests (title/timeline/compaction) pass through and are not listed.
    const auxiliary = { async *[Symbol.asyncIterator]() { yield 'aux' } }
    assert.equal(onStream({ ...options, purpose: 'timeline-report' }, () => auxiliary), auxiliary)
    assert.deepEqual((await status(host)).requests, [])

    const stream = onStream(options, () => downstream())
    const iterator = stream[Symbol.asyncIterator]()
    assert.deepEqual(await iterator.next(), { value: { type: 'text-delta', index: 0, text: 'partial' }, done: false })
    const live = await status(host)
    assert.equal(live.requests.length, 1)
    const request = live.requests[0]
    assert.equal(request.sessionId, 'session-one')
    assert.equal(request.provider, 'test-provider')
    assert.equal(request.model, 'test-model')
    assert.equal(typeof request.id, 'string')
    assert.equal(Number.isFinite(request.idleMs), true)

    const result = await retryModel(host, 'session-one', request.id)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, {
      ok: true,
      sessionId: 'session-one',
      requestId: request.id,
      state: 'retrying',
    })
    assert.deepEqual((await status(host)).requests, [])
    assert.equal(events.length, 2)
    assert.deepEqual(events[0], ['cancel', { kind: 'user' }, { keepInbox: true }])
    const followup = events[1][1]
    assert.equal(events[1][0], 'followup')
    assert.equal(followup.role, 'user')
    assert.match(followup.content[0].text, /Retry the model request now using the existing conversation history/)
    assert.deepEqual(followup.source, { kind: 'manual-brake' })

    // The same request token cannot be claimed twice.
    const again = await retryModel(host, 'session-one', request.id)
    assert.equal(again.status, 409)
    assert.equal(again.body.error, 'not_running')
    assert.equal(events.length, 2)

    release()
    await iterator.next()
    await iterator.next()
    assert.deepEqual((await status(host)).requests, [])
  } finally {
    await host.cleanup()
  }
})

test('model retry refuses idle or foreign Agents without cancelling anything', async () => {
  const host = createHost()
  try {
    const events = []
    host.agents.set('session-one', {
      status: 'idle',
      cancel() { events.push('cancel') },
      followup() { events.push('followup') },
    })
    async function* downstream() {
      yield 'partial'
      await new Promise(() => {})
    }
    const stream = host.listeners.get('llm/stream')[0]({
      provider: 'p', model: 'm', sessionId: 'session-one', messages: [],
    }, () => downstream())
    const iterator = stream[Symbol.asyncIterator]()
    await iterator.next()
    const live = await status(host)
    assert.equal(live.requests.length, 1)

    const wrongSession = await retryModel(host, 'session-other', live.requests[0].id)
    assert.equal(wrongSession.status, 409)
    const idle = await retryModel(host, 'session-one', live.requests[0].id)
    assert.equal(idle.status, 409)
    assert.deepEqual(events, [])
    assert.equal((await status(host)).requests.length, 1)
  } finally {
    await host.cleanup()
  }
})
