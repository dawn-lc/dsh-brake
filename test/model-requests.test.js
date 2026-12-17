import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelRequests, isMainModelRequest } from '../src/model-requests.js'

const mainOptions = {
  provider: 'test-provider',
  model: 'test-model',
  sessionId: 'session-one',
  messages: [],
}

test('main model requests are tracked, activity resets idle time, and completion removes them', async () => {
  let now = 1000
  let nextId = 0
  const requests = createModelRequests({ now: () => now, newId: () => `request-${++nextId}` })
  let release
  const gate = new Promise(resolve => { release = resolve })
  async function* inner() {
    yield { type: 'text-delta', index: 0, text: 'hello' }
    await gate
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const stream = requests.track(mainOptions, inner())
  const iterator = stream[Symbol.asyncIterator]()
  assert.deepEqual(await iterator.next(), { value: { type: 'text-delta', index: 0, text: 'hello' }, done: false })
  now = 4200
  assert.deepEqual(requests.snapshot(), [{
    id: 'request-1',
    sessionId: 'session-one',
    provider: 'test-provider',
    model: 'test-model',
    startedAt: 1000,
    lastActivityAt: 1000,
    idleMs: 3200,
  }])

  release()
  now = 5000
  assert.deepEqual(await iterator.next(), { value: { type: 'finish', reason: { kind: 'stop' } }, done: false })
  assert.equal(requests.snapshot()[0].idleMs, 0)
  assert.deepEqual(await iterator.next(), { value: undefined, done: true })
  assert.deepEqual(requests.snapshot(), [])
})

test('auxiliary and unidentified requests pass through unchanged', () => {
  const requests = createModelRequests()
  const inner = { [Symbol.asyncIterator]() { return this } }
  assert.equal(requests.track({ ...mainOptions, purpose: 'timeline-report' }, inner), inner)
  assert.equal(requests.track({ ...mainOptions, sessionId: undefined }, inner), inner)
  assert.equal(requests.track(null, inner), inner)
  assert.equal(isMainModelRequest(mainOptions), true)
  assert.equal(isMainModelRequest({ ...mainOptions, purpose: 'session-title' }), false)
  assert.equal(isMainModelRequest({ ...mainOptions, sessionId: '' }), false)
})

test('tracked streams clean up after an upstream error and after a consumer return', async () => {
  let closed = 0
  const requests = createModelRequests()
  async function* failing() {
    try {
      yield 'first'
      throw new Error('upstream failed')
    } finally {
      closed++
    }
  }
  const failingStream = requests.track(mainOptions, failing())
  const failingIterator = failingStream[Symbol.asyncIterator]()
  assert.equal((await failingIterator.next()).value, 'first')
  assert.equal(requests.snapshot().length, 1)
  await assert.rejects(failingIterator.next(), /upstream failed/)
  assert.equal(requests.snapshot().length, 0)
  assert.equal(closed, 1)

  async function* endless() {
    try {
      yield 'first'
      yield 'second'
    } finally {
      closed++
    }
  }
  const endlessStream = requests.track(mainOptions, endless())
  const endlessIterator = endlessStream[Symbol.asyncIterator]()
  assert.equal((await endlessIterator.next()).value, 'first')
  assert.equal(requests.snapshot().length, 1)
  await endlessIterator.return?.()
  assert.equal(requests.snapshot().length, 0)
  assert.equal(closed, 2)
})

test('take claims only the matching active request and keeps snapshots ordered', async () => {
  let now = 100
  let nextId = 0
  const requests = createModelRequests({ now: () => now, newId: () => `request-${++nextId}` })
  async function* idleStream() {
    await new Promise(() => {})
  }
  const first = requests.track(mainOptions, idleStream())
  const second = requests.track({ ...mainOptions, sessionId: 'session-two' }, idleStream())
  const a = first[Symbol.asyncIterator]()
  const b = second[Symbol.asyncIterator]()
  const p1 = a.next()
  const p2 = b.next()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(requests.snapshot().map(request => request.id), ['request-1', 'request-2'])
  assert.equal(requests.take('request-1', 'session-two'), undefined)
  assert.equal(requests.snapshot().length, 2)
  assert.equal(requests.take('request-1', 'session-one').id, 'request-1')
  assert.deepEqual(requests.snapshot().map(request => request.id), ['request-2'])
  requests.clear()
  assert.deepEqual(requests.snapshot(), [])
})
