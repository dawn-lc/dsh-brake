import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const encoder = new TextEncoder()

function createClock(start = 1000) {
  let now = start
  let nextId = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(callback, ms) {
      const id = ++nextId
      timers.set(id, { callback, due: now + Math.max(0, Number(ms) || 0) })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    advance(ms = 0) {
      now += ms
      while (true) {
        const due = [...timers.entries()].filter(([, timer]) => timer.due <= now).sort((a, b) => a[1].due - b[1].due)[0]
        if (due === undefined) break
        timers.delete(due[0])
        due[1].callback()
      }
    },
    get pending() { return timers.size },
  }
}

function makePrimitives() {
  const stub = {}
  for (const name of [
    'Button', 'CodeBlock', 'DisclosureRow', 'FailureNotice',
    'IconChevronDownOutlineRegular', 'IconCodeOutlineRegular', 'IconRefreshOutlineRegular',
    'IconSlidersTwoOutlineRegular', 'IconStopFillRegular', 'IconTerminalOutlineRegular',
    'IconWarningOutlineRegular', 'Input', 'Menu', 'Switch', 'Tag',
  ]) stub[name] = function Primitive() {}
  return stub
}

function walk(value, visit) {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) { for (const child of value) walk(child, visit); return }
  if (typeof value.type !== 'undefined' && value.props !== null && typeof value.props === 'object') {
    visit(value)
    walk(value.props, visit)
    walk(value.children, visit)
    return
  }
  for (const child of Object.values(value)) walk(child, visit)
}

function collect(tree, predicate) {
  const out = []
  walk(tree, node => { if (predicate(node)) out.push(node) })
  return out
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node !== null && typeof node === 'object') return textOf(node.children)
  return ''
}

function translate(dictionaries) {
  return (key, params) => {
    let value = dictionaries.en[key] ?? key
    if (params !== undefined) {
      for (const [name, replacement] of Object.entries(params)) value = value.replace('{' + name + '}', String(replacement))
    }
    return value
  }
}

function abortError() {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve))
}

function createDockHarness(options = {}) {
  const clock = createClock()
  const requests = []
  const connections = { events: [], detailEvents: [] }
  const fetch = async (url, init = {}) => {
    requests.push({ url, init })
    const path = new URL(url, 'http://local').pathname
    if (typeof options.fetch === 'function') {
      const custom = await options.fetch({ url, path, init, openStream })
      if (custom !== undefined) return custom
    }
    if (path === '/api/local/dsh-brake/events') return openStream('events', init.signal)
    if (path === '/api/local/dsh-brake/detail-events') return openStream('detailEvents', init.signal)
    if (path === '/api/local/dsh-brake/stop') return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path === '/api/local/dsh-brake/model-retry') return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error('unexpected fetch ' + url)
  }
  function openStream(kind, signal) {
    let controllerRef = null
    const record = {
      kind,
      cancelled: false,
      aborted: false,
      response: null,
      push(event, data) {
        controllerRef.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
      },
      pushRaw(bytes) { controllerRef.enqueue(bytes) },
      close() { try { controllerRef.close() } catch {} },
    }
    const stream = new ReadableStream({
      start(controller) {
        controllerRef = controller
        if (signal !== undefined && signal !== null) {
          if (signal.aborted) controller.error(abortError())
          else signal.addEventListener('abort', () => {
            record.aborted = true
            try { controller.error(abortError()) } catch {}
          }, { once: true })
        }
      },
      cancel() { record.cancelled = true },
    })
    record.response = new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
    connections[kind].push(record)
    return record.response
  }

  let definition
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    AbortController,
    TextDecoder,
    TextEncoder: undefined,
    Response,
    ReadableStream,
    Date: { now: clock.now },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval() { throw new Error('setInterval must not be used') },
    clearInterval() {},
    console,
    fetch,
  }
  sandbox.TextEncoder = class { encode(value) { return encoder.encode(value) } }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })

  const primitives = makePrimitives()
  const hooks = []
  let cursor = 0
  let dirty = true
  let tree = null
  let currentProps = null
  let pendingEffects = []
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useRef(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: initial }
      return hooks[index]
    },
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
      const setter = (value) => {
        const next = typeof value === 'function' ? value(hooks[index].value) : value
        if (Object.is(next, hooks[index].value)) return
        hooks[index].value = next
        dirty = true
      }
      return [hooks[index].value, setter]
    },
    useEffect(fn, deps) {
      const index = cursor++
      pendingEffects.push({ index, fn, deps })
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      cursor += 1
      return getSnapshot()
    },
  }
  const dictionaries = {}
  let registration = null
  const ctx = {
    effect(callback) { const cleanup = callback(); if (typeof cleanup === 'function') cleanup(); return cleanup },
    locale: { register(namespace, strings) { Object.assign(dictionaries, strings); return () => {} } },
    slots: {
      inject(_name, callback) { callback() },
      register(options, renderer) { if (options.name === 'conversation.input.dock') registration = renderer; return () => {} },
    },
  }
  const exported = definition.factory((name) => {
    if (name === 'react') return fakeReact
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error('unexpected client require ' + name)
  })
  exported.apply(ctx)
  const t = translate(dictionaries)

  function runEffects() {
    for (const effect of pendingEffects) {
      const previous = hooks[effect.index]
      const changed = previous === undefined || effect.deps === undefined || previous.deps === undefined
        || effect.deps.length !== previous.deps.length
        || effect.deps.some((dep, at) => !Object.is(dep, previous.deps[at]))
      if (!changed) continue
      if (typeof previous?.cleanup === 'function') previous.cleanup()
      hooks[effect.index] = { deps: effect.deps, cleanup: undefined }
      const cleanup = effect.fn()
      hooks[effect.index].cleanup = cleanup
    }
  }
  function flush() {
    let guard = 0
    while (dirty) {
      if (guard++ > 50) throw new Error('render loop')
      dirty = false
      cursor = 0
      pendingEffects = []
      tree = registration({ ...currentProps, t })
      runEffects()
    }
    return tree
  }
  return {
    clock,
    requests,
    connections,
    primitives,
    mount(sessionId = 'session-one') {
      currentProps = { sessionId }
      dirty = true
      return flush()
    },
    flush,
    unmount() {
      for (const hook of hooks) if (typeof hook?.cleanup === 'function') hook.cleanup()
    },
    get tree() { return tree },
  }
}

function requestsTo(harness, suffix) {
  return harness.requests.filter(entry => entry.url.includes(suffix))
}

test('dock opens one pushed row stream, applies snapshots, reconnects only after loss, and never polls', async () => {
  const h = createDockHarness()
  h.mount()
  await settle()
  h.flush()
  assert.equal(requestsTo(h, '/status').length, 0)
  assert.equal(requestsTo(h, '/detail').length, 0)
  assert.equal(h.connections.events.length, 1)
  const first = h.connections.events[0]
  const firstUrl = new URL(h.requests[0].url, 'http://local')
  assert.equal(firstUrl.pathname, '/api/local/dsh-brake/events')
  assert.equal(firstUrl.searchParams.get('sessionId'), 'session-one')
  assert.equal(h.requests[0].init.method, 'GET')
  assert.equal(h.requests[0].init.credentials, 'include')
  assert.ok(JSON.stringify(h.tree).includes('"data-manual-brake-idle":""'))

  // One frame split across two transport chunks (including a multibyte
  // character) is reassembled before it is applied.
  const frame = encoder.encode('event: state\ndata: ' + JSON.stringify({
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_1', rootCallId: 'call_1', toolName: 'bash', title: 'echo 你好', stopping: false }],
    requests: [],
  }) + '\n\n')
  const cut = frame.indexOf(0xe4) + 1
  first.pushRaw(frame.slice(0, cut))
  await settle()
  h.flush()
  assert.equal(JSON.stringify(h.tree).includes('"data-manual-brake-call"'), false, 'partial frame is not applied')
  first.pushRaw(frame.slice(cut))
  await settle()
  h.flush()
  let row = collect(h.tree, node => node.props?.['data-manual-brake-call'] === 'call_1')[0]
  assert.ok(row)
  assert.ok(JSON.stringify(row).includes('echo 你好'))
  assert.equal(requestsTo(h, '/events').length, 1, 'applying state does not request again')

  // Time passing with an open stream must not issue any periodic request.
  h.clock.advance(60000)
  await settle()
  h.flush()
  assert.equal(h.requests.length, 1)
  assert.equal(h.clock.pending, 0, 'idle dock arms no clock timer')

  first.push('state', {
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_1', rootCallId: 'call_1', toolName: 'bash', title: 'echo 你好', stopping: true }],
    requests: [],
  })
  await settle()
  h.flush()
  let end = collect(h.tree, node => node.props?.['data-manual-brake-state'] === 'stopping')[0]
  assert.ok(end)
  assert.equal(end.props.disabled, true)

  first.push('state', { ok: true, calls: [], requests: [] })
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-call'] !== undefined).length, 0)
  assert.ok(JSON.stringify(h.tree).includes('"data-manual-brake-idle":""'))

  // Server-side stream loss: the last confirmed rows stay until the one-shot
  // reconnect opens and its fresh snapshot arrives.
  first.push('state', {
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_2', rootCallId: 'call_2', toolName: 'bash', title: 'long', stopping: false }],
    requests: [],
  })
  await settle()
  h.flush()
  assert.ok(collect(h.tree, node => node.props?.['data-manual-brake-call'] === 'call_2')[0])
  first.close()
  await settle()
  h.flush()
  assert.ok(collect(h.tree, node => node.props?.['data-manual-brake-call'] === 'call_2')[0], 'confirmed row survives stream loss')
  assert.equal(h.requests.length, 1)
  h.clock.advance(1000)
  await settle()
  h.flush()
  assert.equal(h.connections.events.length, 2, 'one reconnect after the backoff')
  const second = h.connections.events[1]
  second.push('state', { ok: true, calls: [], requests: [] })
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-call'] !== undefined).length, 0)

  h.unmount()
  await settle()
  assert.equal(second.aborted, true, 'unmount aborts the push stream')
  const before = h.requests.length
  h.clock.advance(30000)
  await settle()
  assert.equal(h.requests.length, before, 'no reconnect timer survives unmount')
})

test('model rows derive from pushed idle anchors, appear at the local threshold, tick locally, and reset on activity', async () => {
  const h = createDockHarness()
  h.mount()
  await settle()
  h.flush()
  const stream = h.connections.events[0]
  const request = { id: 'req_1', sessionId: 'session-one', provider: 'acme', model: 'm1', idleMs: 0 }
  stream.push('state', { ok: true, calls: [], requests: [request] })
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  assert.equal(h.clock.pending, 1, 'one one-shot threshold timer is armed')

  h.clock.advance(9999)
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  h.clock.advance(1)
  await settle()
  h.flush()
  let entry = collect(h.tree, node => node.props?.['data-manual-brake-model'] === 'req_1')[0]
  assert.ok(entry)
  assert.equal(entry.props['data-manual-brake-idle'], '10')
  assert.ok(JSON.stringify(entry).includes('10s silent'))

  h.clock.advance(1000)
  await settle()
  h.flush()
  entry = collect(h.tree, node => node.props?.['data-manual-brake-model'] === 'req_1')[0]
  assert.equal(entry.props['data-manual-brake-idle'], '11')
  assert.equal(requestsTo(h, '/events').length, 1, 'threshold and second ticks make no network request')
  assert.equal(requestsTo(h, '/status').length, 0)

  // A pushed activity snapshot resets the anchor immediately.
  stream.push('state', { ok: true, calls: [], requests: [{ ...request, idleMs: 0 }] })
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  h.clock.advance(10000)
  await settle()
  h.flush()
  entry = collect(h.tree, node => node.props?.['data-manual-brake-model'] === 'req_1')[0]
  assert.equal(entry.props['data-manual-brake-idle'], '10')

  stream.push('state', { ok: true, calls: [], requests: [] })
  await settle()
  h.flush()
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  assert.equal(h.clock.pending, 0, 'no timer remains after the request ends')
  h.unmount()
})

test('an expanded detail opens one pushed stream, updates live output, and stops on collapse without polling', async () => {
  const h = createDockHarness()
  h.mount()
  await settle()
  h.flush()
  const rows = h.connections.events[0]
  rows.push('state', {
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_1', rootCallId: 'call_1', toolName: 'bash', title: 'echo hi', stopping: false }],
    requests: [],
  })
  await settle()
  h.flush()
  const view = collect(h.tree, node => node.props?.['data-manual-brake-view'] === 'code')[0]
  assert.ok(view)
  view.props.onClick()
  await settle()
  h.flush()
  assert.equal(h.connections.detailEvents.length, 1)
  const detailRequest = requestsTo(h, '/detail-events').at(-1)
  const detailUrl = new URL(detailRequest.url, 'http://local')
  assert.equal(detailUrl.searchParams.get('sessionId'), 'session-one')
  assert.equal(detailUrl.searchParams.get('callId'), 'call_1')
  assert.equal(detailRequest.init.method, 'GET')
  let detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  assert.ok(detail)
  assert.ok(JSON.stringify(detail).includes('Loading call input'))

  const detailStream = h.connections.detailEvents[0]
  detailStream.push('detail', { ok: true, code: 'echo hi', truncated: false, output: { available: true, text: 'hi', truncated: false } })
  await settle()
  h.flush()
  detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  let blocks = collect(detail, node => node.type === h.primitives.CodeBlock)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].props.code, 'echo hi')
  assert.equal(blocks[1].props.code, 'hi')

  detailStream.push('detail', { ok: true, code: 'echo hi', truncated: false, output: { available: true, text: 'hi\nthere', truncated: false } })
  await settle()
  h.flush()
  detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  blocks = collect(detail, node => node.type === h.primitives.CodeBlock)
  assert.equal(blocks[1].props.code, 'hi\nthere')

  // No periodic detail request while the panel stays open.
  h.clock.advance(60000)
  await settle()
  h.flush()
  assert.equal(requestsTo(h, '/detail-events').length, 1)
  assert.equal(requestsTo(h, '/events').length, 1)
  assert.equal(h.clock.pending, 0)

  const hide = collect(h.tree, node => node.props?.['data-manual-brake-view'] === 'code')[0]
  hide.props.onClick()
  await settle()
  h.flush()
  assert.equal(detailStream.aborted, true, 'collapsing aborts the detail stream')
  assert.equal(collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '').length, 0)
  const before = h.requests.length
  h.clock.advance(30000)
  await settle()
  assert.equal(h.requests.length, before, 'no retry or refresh after collapse')
  h.unmount()
})

test('a terminal gone detail reports the failure and does not reconnect while the panel stays open', async () => {
  const h = createDockHarness()
  h.mount()
  await settle()
  h.flush()
  const rows = h.connections.events[0]
  rows.push('state', {
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_1', rootCallId: 'call_1', toolName: 'bash', title: 'echo hi', stopping: false }],
    requests: [],
  })
  await settle()
  h.flush()
  const view = collect(h.tree, node => node.props?.['data-manual-brake-view'] === 'code')[0]
  view.props.onClick()
  await settle()
  h.flush()
  const firstDetail = h.connections.detailEvents[0]
  firstDetail.push('gone', { ok: false, error: 'not_running', message: 'finished' })
  await settle()
  h.flush()
  const detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  const notice = collect(detail, node => node.type === h.primitives.FailureNotice)[0]
  assert.ok(notice)
  assert.equal(notice.props.message, 'Could not load this call input (it may have finished).')
  const count = h.connections.detailEvents.length
  h.clock.advance(30000)
  await settle()
  assert.equal(h.connections.detailEvents.length, count, 'a terminal gone does not reconnect')
  h.unmount()
})

test('a transient detail stream failure reports the error and self-heals after one backoff retry', async () => {
  let detailAttempts = 0
  const h = createDockHarness({
    fetch: ({ path, init, openStream }) => {
      if (path !== '/api/local/dsh-brake/detail-events') return undefined
      detailAttempts += 1
      if (detailAttempts === 1) return new Response('temporarily unavailable', { status: 500, headers: { 'content-type': 'text/plain' } })
      return openStream('detailEvents', init.signal)
    },
  })
  h.mount()
  await settle()
  h.flush()
  h.connections.events[0].push('state', {
    ok: true,
    calls: [{ sessionId: 'session-one', callId: 'call_1', rootCallId: 'call_1', toolName: 'bash', title: 'echo hi', stopping: false }],
    requests: [],
  })
  await settle()
  h.flush()
  const view = collect(h.tree, node => node.props?.['data-manual-brake-view'] === 'code')[0]
  view.props.onClick()
  await settle()
  h.flush()
  assert.equal(detailAttempts, 1)
  let detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  let notice = collect(detail, node => node.type === h.primitives.FailureNotice)[0]
  assert.ok(notice)
  assert.equal(notice.props.message, 'Could not load this call input (it may have finished).')
  assert.equal(h.clock.pending, 1, 'one one-shot backoff timer is armed; no periodic retry')

  h.clock.advance(1000)
  await settle()
  h.flush()
  assert.equal(detailAttempts, 2)
  assert.equal(h.connections.detailEvents.length, 1)
  h.connections.detailEvents[0].push('detail', {
    ok: true, code: 'echo hi', truncated: false, output: { available: true, text: 'recovered', truncated: false },
  })
  await settle()
  h.flush()
  detail = collect(h.tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  notice = collect(detail, node => node.type === h.primitives.FailureNotice)[0]
  assert.equal(notice, undefined, 'the error clears when the pushed detail arrives')
  const blocks = collect(detail, node => node.type === h.primitives.CodeBlock)
  assert.equal(blocks[0].props.code, 'echo hi')
  assert.equal(blocks[1].props.code, 'recovered')
  assert.equal(h.clock.pending, 0)
  h.unmount()
})
