import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { CONFIG_CHOICES, CONFIG_DEFAULTS, Config, apply, inject, name } from '../index.js'
import { DETAIL_EVENTS_PATH, DETAIL_PATH, EVENTS_PATH, MODEL_RETRY_PATH, STATUS_PATH, STOP_PATH } from '../src/protocol.js'

function createHost(config = {}, options = {}) {
  const listeners = new Map()
  const routes = new Map()
  const disposers = []
  const agents = new Map()
  const jobs = options.jobs
  const settings = options.settings
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: id => agents.get(id) }
      if (name === 'jobs') return jobs
      if (name === 'settings') return settings
      return undefined
    },
    fiber: {},
    inject(deps, callback) {
      if (deps.includes('settings') && settings !== undefined) {
        callback({
          settings,
          get: name => name === 'settings' ? settings : undefined,
          effect(callback) {
            const dispose = callback()
            if (typeof dispose === 'function') disposers.push(dispose)
            return dispose
          },
        })
      }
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
  apply(ctx, config)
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

async function stop(host, sessionId, callId, extra = {}) {
  const response = await host.routes.get(STOP_PATH).fetch(new Request('http://local' + STOP_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, callId, ...extra }),
  }))
  return { status: response.status, body: await response.json() }
}

async function status(host) {
  const response = await host.routes.get(STATUS_PATH).fetch(new Request('http://local' + STATUS_PATH))
  return response.json()
}

async function detail(host, sessionId, callId) {
  const response = await host.routes.get(DETAIL_PATH).fetch(new Request('http://local' + DETAIL_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, callId }),
  }))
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
    assert.deepEqual([...host.routes.keys()], [STATUS_PATH, STOP_PATH, DETAIL_PATH, MODEL_RETRY_PATH, EVENTS_PATH, DETAIL_EVENTS_PATH])
    assert.equal(host.listeners.get('tools/execute').length, 1)
    assert.equal(host.listeners.get('llm/stream').length, 1)
  } finally {
    return host.cleanup()
  }
})

test('host Config is a native live schema with stable defaults and bounded choices', () => {
  const parsed = Config({})
  assert.equal(Config.dict.showCallIds.meta.volatile, true)
  for (const key of Object.keys(CONFIG_DEFAULTS)) {
    assert.equal(Config.dict[key].meta.volatile, true)
    assert.equal(parsed[key].get(), CONFIG_DEFAULTS[key])
    assert.ok(Array.isArray(CONFIG_CHOICES[key]))
    assert.ok(CONFIG_CHOICES[key].includes(CONFIG_DEFAULTS[key]))
  }
  assert.deepEqual([...CONFIG_CHOICES.showCallIds], ['show', 'hide'])
  assert.deepEqual([...CONFIG_CHOICES.liveOutput], ['show', 'hide'])
  assert.equal(CONFIG_CHOICES.modelIdleSeconds.includes('10'), true)
  assert.equal(CONFIG_CHOICES.liveOutputChars.includes('32768'), true)
  assert.equal(Config({ modelIdleSeconds: '30', showCallIds: 'hide' }).modelIdleSeconds.get(), '30')
  assert.equal(Config({ showCallIds: 'hide' }).showCallIds.get(), 'hide')
})

test('host reads live preferences on every detail read and the settings policy is registered', async () => {
  const values = { showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'hide', liveOutputChars: '8192' }
  const config = {}
  for (const key of Object.keys(values)) {
    config[key] = { get: () => values[key] }
  }
  const reads = []
  const jobs = {
    list: sessionId => {
      assert.equal(sessionId, 'session-one')
      return [{
        id: 'job-config',
        kind: 'bash',
        label: 'echo configured',
        startedAt: Date.now(),
        attached: true,
      }]
    },
    readAt: (id, from, sessionId) => {
      reads.push({ id, from, sessionId })
      return { chunks: [{ text: 'x'.repeat(20000) + 'TAIL', channel: 'stdout' }], lossy: false }
    },
  }
  let registeredPolicy
  const settings = {
    configure(presentation, owner) {
      registeredPolicy = { presentation, owner }
      return () => {}
    },
  }
  const host = createHost(config, { jobs, settings })
  try {
    assert.deepEqual(registeredPolicy.presentation, { auto: false })
    assert.ok(registeredPolicy.owner !== undefined && registeredPolicy.owner !== null)
    let release
    const pending = host.listeners.get('tools/execute')[0](execution({
      callId: 'call-config',
      name: 'bash',
      arguments: { command: 'echo configured' },
    }), () => new Promise(resolve => { release = resolve }))
    const hidden = await detail(host, 'session-one', 'call-config')
    assert.equal(hidden.ok, true)
    assert.equal(hidden.output.available, false)
    assert.equal(reads.length, 0)

    values.liveOutput = 'show'
    values.liveOutputChars = '8192'
    const capped = await detail(host, 'session-one', 'call-config')
    assert.equal(capped.output.available, true)
    assert.equal(capped.output.text.length, 8192)
    assert.equal(capped.output.truncated, true)
    assert.equal(capped.output.text.endsWith('TAIL'), true)
    assert.deepEqual(reads, [{ id: 'job-config', from: 0, sessionId: 'session-one' }])

    values.liveOutputChars = '16384'
    const raised = await detail(host, 'session-one', 'call-config')
    assert.equal(raised.output.text.length, 16384)
    assert.equal(raised.output.truncated, true)
    release({ isError: false, value: {}, content: [] })
    await pending
  } finally {
    await host.cleanup()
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
    assert.match(result.content[0].text, /was stopped at the user's request before a usable result was returned/)
    assert.match(result.content[0].text, /Cancellation is cooperative; cleanup is not confirmed and partial side effects may remain/)
    assert.doesNotMatch(result.content[0].text, /do not retry/i)
    assert.equal(result.error.info.code, 'USER_MANUAL_STOP')
    assert.equal(result.additionalContexts.length, 1)
    assert.equal(result.additionalContexts[0].role, 'user')
    assert.match(result.additionalContexts[0].content[0].text, /\[manual-brake\] Cancellation notice/)
    assert.match(result.additionalContexts[0].content[0].text, /finalized the call as a user-requested stop/)
    assert.match(result.additionalContexts[0].content[0].text, /Requested follow-up: none stated\./)
    assert.doesNotMatch(result.additionalContexts[0].content[0].text, /do not retry/i)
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

test('upstream abort that fires first keeps its native result and rejects a late manual stop', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const exec = execution({ callId: 'call-upstream', signal: caller.signal })
    const execute = host.listeners.get('tools/execute')[0]
    const entered = Promise.withResolvers()
    let release
    let observedSignal
    const pending = execute(exec, () => new Promise(resolve => {
      observedSignal = exec.signal
      entered.resolve()
      release = resolve
    }))
    await entered.promise
    caller.abort(new Error('timeout fired'))
    assert.equal(observedSignal.aborted, true)

    const refused = await stop(host, 'session-one', 'call-upstream', { intent: 'do-not-retry', note: 'late' })
    assert.equal(refused.status, 409)
    assert.deepEqual(refused.body, {
      ok: false,
      error: 'already_cancelling',
      message: 'This tool call is already being cancelled upstream.',
    })

    const native = {
      isError: true,
      content: [{ type: 'text', text: 'Error: tool call aborted' }],
      error: { message: 'aborted', info: { name: 'AbortError', code: 'ABORTED' } },
    }
    release(native)
    const result = await pending
    assert.equal(result, native)
    assert.equal(result.additionalContexts, undefined)
    assert.equal(exec.signal, caller.signal)
    assert.deepEqual((await status(host)).calls, [])
  } finally {
    await host.cleanup()
  }
})

test('an upstream signal already aborted at entry is never rewritten as a manual stop', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const original = new Error('agent cancelled before dispatch')
    caller.abort(original)
    const exec = execution({ callId: 'call-prealready', signal: caller.signal })
    const execute = host.listeners.get('tools/execute')[0]
    let release
    const pending = execute(exec, () => new Promise(resolve => { release = resolve }))
    const refused = await stop(host, 'session-one', 'call-prealready')
    assert.equal(refused.status, 409)
    assert.equal(refused.body.error, 'already_cancelling')
    const native = {
      isError: true,
      content: [{ type: 'text', text: 'Error: tool call aborted' }],
      error: { message: 'aborted', info: { name: 'AbortError', code: 'ABORTED' } },
    }
    release(native)
    assert.equal(await pending, native)
    assert.equal(caller.signal.reason, original)
    assert.equal(exec.signal, caller.signal)
  } finally {
    await host.cleanup()
  }
})

test('explicit intent and note reach the structured reason and final manual result', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const exec = execution({ callId: 'call-explicit', signal: caller.signal })
    const execute = host.listeners.get('tools/execute')[0]
    const entered = Promise.withResolvers()
    let release
    let observedSignal
    let observedReason
    const pending = execute(exec, () => new Promise(resolve => {
      observedSignal = exec.signal
      observedSignal.addEventListener('abort', () => { observedReason = observedSignal.reason }, { once: true })
      entered.resolve()
      release = resolve
    }))
    await entered.promise
    const stopped = await stop(host, 'session-one', 'call-explicit', {
      intent: 'stop-and-retry',
      note: '  命令卡住了  ',
    })
    assert.equal(stopped.status, 200)
    assert.equal(stopped.body.ok, true)

    // A later upstream abort must not steal attribution from the manual request.
    caller.abort(new Error('late upstream timeout'))
    release({ isError: false, value: {}, content: [{ type: 'text', text: 'finished' }] })
    const result = await pending
    assert.equal(result.isError, true)
    assert.equal(result.error.info.code, 'USER_MANUAL_STOP')
    assert.equal(observedReason.name, 'AbortError')
    const request = observedReason.stopRequest
    assert.equal(request.version, 1)
    assert.equal(request.origin, 'manual-brake')
    assert.equal(request.actor, 'user')
    assert.equal(request.intent, 'stop-and-retry')
    assert.equal(request.userNote, '命令卡住了')
    assert.equal(typeof request.requestId, 'string')
    assert.equal(typeof request.requestedAt, 'number')
    assert.match(result.content[0].text, /Requested follow-up: the user explicitly asked to stop this call and retry it\./)
    assert.match(result.content[0].text, /A retry is a new action; do not assume the previous attempt produced no side effects\./)
    assert.match(result.content[0].text, /User-supplied reason \(quoted\): "命令卡住了"\./)
    assert.match(result.additionalContexts[0].content[0].text, /Requested follow-up: the user explicitly asked to stop this call and retry it\./)
    assert.match(result.additionalContexts[0].content[0].text, /User-supplied reason \(quoted\): "命令卡住了"\./)
    assert.equal(result.additionalContexts[0].source.kind, 'manual-brake')
    assert.equal(result.additionalContexts[0].source.form, 'notice')
    assert.equal(exec.signal, caller.signal)
  } finally {
    await host.cleanup()
  }
})

test('a manual request that wins first abort still finalizes a throwing body as a user-requested stop', async () => {
  const host = createHost()
  try {
    const caller = new AbortController()
    const exec = execution({ callId: 'call-throw', signal: caller.signal })
    const execute = host.listeners.get('tools/execute')[0]
    const pending = execute(exec, () => new Promise((_resolve, reject) => {
      exec.signal.addEventListener('abort', () => reject(new Error('inner wrapper threw after abort')), { once: true })
    }))
    const stopped = await stop(host, 'session-one', 'call-throw')
    assert.equal(stopped.status, 200)
    const result = await pending
    assert.equal(result.isError, true)
    assert.equal(result.error.info.name, 'ManualBrakeStopError')
    assert.equal(result.error.info.code, 'USER_MANUAL_STOP')
    assert.doesNotMatch(result.content[0].text, /because/)
    assert.doesNotMatch(result.content[0].text, /do not retry/i)
    assert.equal(result.additionalContexts.length, 1)
    assert.match(result.additionalContexts[0].content[0].text, /Requested follow-up: none stated\./)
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

    const stopped = await stop(host, 'session-one', 'root:ptc:1', {
      intent: 'do-not-retry',
      note: '参数要改',
    })
    assert.equal(stopped.body.state, 'stopping')
    const nestedResult = await nestedPending
    assert.equal(nestedObserved.aborted, true)
    assert.equal(caller.signal.aborted, false)
    assert.equal(rootExec.signal.aborted, false)
    assert.equal(nestedResult.isError, true)
    assert.equal(nestedResult.error.info.code, 'USER_MANUAL_STOP')
    // The PTC bridge forwards this attached context to the enclosing run_code result.
    assert.equal(nestedResult.additionalContexts.length, 1)
    assert.match(nestedResult.additionalContexts[0].content[0].text, /Requested follow-up: the user explicitly asked not to retry this call unless they ask again\./)
    assert.match(nestedResult.additionalContexts[0].content[0].text, /User-supplied reason \(quoted\): "参数要改"\./)
    assert.match(nestedResult.content[0].text, /Requested follow-up: the user explicitly asked not to retry this call unless they ask again\./)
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
    assert.match(followup.content[0].text, /^A previous main model request produced no new output for a long period and was ended at the user's request\./)
    assert.match(followup.content[0].text, /The user explicitly asked you to retry it\./)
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
    async next(timeout = 300) {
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
        if (result.done === true) { ended = true; break }
        buffer += decoder.decode(result.value, { stream: true })
        parse()
      }
      return frames.shift() ?? null
    },
    async close() { try { await reader.cancel() } catch {} },
  }
}

test('host row event route pushes a call through start, stop request, and settlement without polling', async () => {
  const host = createHost()
  try {
    const response = await host.routes.get(EVENTS_PATH).fetch(new Request('http://local' + EVENTS_PATH + '?sessionId=session-one'))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    const reader = sseReader(response)
    const initial = await reader.next()
    assert.equal(initial.event, 'state')
    assert.deepEqual(initial.data.calls, [])

    let release
    const pending = host.listeners.get('tools/execute')[0](execution({
      callId: 'call-events', arguments: { command: 'echo events' },
    }), () => new Promise((resolve) => { release = resolve }))
    const started = await reader.next()
    assert.equal(started.event, 'state')
    assert.equal(started.data.calls.length, 1)
    assert.equal(started.data.calls[0].callId, 'call-events')
    assert.equal(started.data.calls[0].stopping, false)

    const stopped = await stop(host, 'session-one', 'call-events')
    assert.equal(stopped.status, 200)
    const stopping = await reader.next()
    assert.equal(stopping.data.calls[0].callId, 'call-events')
    assert.equal(stopping.data.calls[0].stopping, true)

    release({ isError: false, value: {}, content: [] })
    await pending
    const finished = await reader.next()
    assert.deepEqual(finished.data.calls, [])
    await reader.close()
  } finally {
    await host.cleanup()
  }
})

test('host detail event route streams live shell output from Job events and ends with gone', async () => {
  const subscribers = new Set()
  const jobs = {
    record: { id: 'job-events', kind: 'bash', label: 'echo live', startedAt: 0, owner: 'session-one', text: 'first' },
    list(sessionId) { return sessionId === 'session-one' ? [this.record] : [] },
    readAt(id, from, sessionId) {
      assert.equal(id, 'job-events')
      assert.equal(sessionId, 'session-one')
      return { chunks: [{ text: this.record.text }], lossy: false }
    },
    events: {
      subscribe(filter, listener) {
        const entry = { filter, listener }
        subscribers.add(entry)
        return () => { subscribers.delete(entry) }
      },
    },
    emit(event) {
      for (const entry of [...subscribers]) entry.listener(event)
    },
  }
  const host = createHost({}, { jobs })
  try {
    let release
    const pending = host.listeners.get('tools/execute')[0](execution({
      callId: 'call-detail', arguments: { command: 'echo live' },
    }), () => new Promise((resolve) => { release = resolve }))
    jobs.record.startedAt = Date.now()

    const response = await host.routes.get(DETAIL_EVENTS_PATH).fetch(new Request('http://local' + DETAIL_EVENTS_PATH + '?sessionId=session-one&callId=call-detail'))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    const reader = sseReader(response)
    const first = await reader.next()
    assert.equal(first.event, 'detail')
    assert.equal(first.data.code, 'echo live')
    assert.equal(first.data.output.available, true)
    assert.equal(first.data.output.text, 'first')
    assert.equal(subscribers.size, 1)
    assert.deepEqual([...subscribers][0].filter, { owner: 'session-one' })

    jobs.record.text = 'first\nsecond'
    jobs.emit({ type: 'output', id: 'job-events', owner: 'session-one', total: 13 })
    const pushed = await reader.next()
    assert.equal(pushed.event, 'detail')
    assert.equal(pushed.data.output.text, 'first\nsecond')

    release({ isError: false, value: {}, content: [] })
    await pending
    const gone = await reader.next()
    assert.equal(gone.event, 'gone')
    assert.equal(gone.data.error, 'not_running')
    assert.equal(await reader.next(80), null)
    assert.equal(subscribers.size, 0)
  } finally {
    await host.cleanup()
  }
})
