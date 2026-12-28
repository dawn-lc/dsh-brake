import test from 'node:test'
import assert from 'node:assert/strict'
import { createManualBrake } from '../src/brake.js'
import { createModelRequests } from '../src/model-requests.js'
import { createLiveEvents } from '../src/live-events.js'
import { findLiveJob } from '../src/live-output.js'

function createClock(start = 1000) {
  let now = start
  let nextId = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimer(callback, ms) {
      const id = ++nextId
      timers.set(id, { callback, due: now + ms })
      return id
    },
    clearTimer(id) {
      timers.delete(id)
    },
    tick(ms = 0) {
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

function execution(overrides = {}) {
  return {
    token: Symbol('execution'),
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'bash',
    agent: { id: 'session-one' },
    arguments: { command: 'echo hi' },
    signal: new AbortController().signal,
    ...overrides,
  }
}

function createQueueStream() {
  const queue = []
  let wake = null
  let done = false
  return {
    push(chunk) {
      queue.push(chunk)
      wake?.()
      wake = null
    },
    end() {
      done = true
      wake?.()
      wake = null
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()
          continue
        }
        if (done) return
        await new Promise((resolve) => { wake = resolve })
      }
    },
  }
}

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setImmediate(resolve))
}

function fakeJobs() {
  const records = new Map()
  const subscribers = new Set()
  return {
    records,
    subscribers,
    subscribeCalls: [],
    list(sessionId) {
      return [...records.values()].filter(job => job.owner === sessionId)
    },
    readAt(id, from, sessionId) {
      const job = records.get(id)
      assert.ok(job, 'known job ' + id)
      assert.equal(sessionId, job.owner)
      return { chunks: [{ text: job.text }], lossy: false }
    },
    events: {
      subscribe(filter, listener) {
        const entry = { filter, listener }
        subscribers.add(entry)
        return () => { subscribers.delete(entry) }
      },
    },
    emit(event) {
      for (const entry of [...subscribers]) {
        if ('owner' in entry.filter && event.owner !== undefined && event.owner !== entry.filter.owner) continue
        entry.listener(event)
      }
    },
  }
}

test('session rows are pushed on committed call changes and stay session scoped', () => {
  const clock = createClock()
  const registry = createManualBrake({ now: clock.now })
  const modelRequests = createModelRequests({ now: clock.now })
  const hub = createLiveEvents({ registry, modelRequests, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, activityWindowMs: 250, detailCoalesceMs: 100 })
  const seen = []
  const other = []
  const unsubscribe = hub.subscribeSession('session-one', snapshot => seen.push(snapshot))
  const unsubscribeOther = hub.subscribeSession('session-two', snapshot => other.push(snapshot))
  try {
    const first = registry.begin(execution())
    assert.equal(seen.length, 1)
    assert.equal(seen[0].calls.length, 1)
    assert.equal(seen[0].calls[0].callId, 'call-1')
    assert.equal(seen[0].calls[0].stopping, false)
    assert.deepEqual(seen[0].requests, [])
    assert.equal(other.length, 0)

    const foreign = registry.begin(execution({ agent: { id: 'session-two' }, callId: 'call-foreign' }))
    assert.equal(seen.length, 1, 'another Session\'s call must not push this stream')
    assert.equal(other.length, 1)

    const stop = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
    assert.equal(stop.ok, true)
    assert.equal(seen.length, 2)
    assert.equal(seen[1].calls[0].stopping, true)

    const again = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
    assert.equal(again.ok, true)
    assert.equal(seen.length, 2, 'idempotent stop does not republish an unchanged row')

    registry.finish(first)
    assert.equal(seen.length, 3)
    assert.deepEqual(seen[2].calls, [])
    registry.finish(foreign)
    assert.equal(other.length, 2)
    assert.equal(clock.pending, 0, 'no periodic timer is armed for row state')
  } finally {
    unsubscribe()
    unsubscribeOther()
    hub.dispose()
    registry.dispose()
  }
})

test('model chunk activity is coalesced into an accurate trailing snapshot without polling', async () => {
  const clock = createClock(1000)
  const registry = createManualBrake({ now: clock.now })
  const modelRequests = createModelRequests({ now: clock.now })
  const hub = createLiveEvents({ registry, modelRequests, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, activityWindowMs: 250, detailCoalesceMs: 100 })
  const seen = []
  const unsubscribe = hub.subscribeSession('session-one', snapshot => seen.push(snapshot))
  const stream = createQueueStream()
  const tracked = modelRequests.track({ sessionId: 'session-one', provider: 'acme', model: 'm1' }, stream)
  const iterator = tracked[Symbol.asyncIterator]()
  try {
    const firstNext = iterator.next()
    await settle()
    assert.equal(seen.length, 1)
    assert.equal(seen[0].requests.length, 1)
    assert.equal(seen[0].requests[0].provider, 'acme')
    assert.equal(seen[0].requests[0].idleMs, 0)
    assert.equal(clock.pending, 0)

    // Two chunks inside the 250 ms window: leading edge was already published
    // by the start event, so only one trailing snapshot is scheduled.
    clock.tick(100)
    stream.push({ type: 'text', text: 'a' })
    await firstNext
    const secondNext = iterator.next()
    await settle()
    clock.tick(50)
    stream.push({ type: 'text', text: 'b' })
    await secondNext
    await settle()
    assert.equal(seen.length, 1)
    assert.equal(clock.pending, 1)
    clock.tick(100)
    assert.equal(seen.length, 2)
    const idleAtTrailing = seen[1].requests[0].idleMs
    assert.equal(idleAtTrailing, 100, 'trailing snapshot carries idle measured from the last chunk at send time')
    assert.equal(clock.pending, 0)

    // Quiet time does not produce more pushes: the Client anchors its own
    // one-shot threshold timer on the last pushed idle value.
    clock.tick(9000)
    assert.equal(seen.length, 2)
    assert.equal(clock.pending, 0)

    // A chunk after a long quiet period publishes immediately (leading edge).
    const thirdNext = iterator.next()
    await settle()
    stream.push({ type: 'text', text: 'c' })
    await thirdNext
    await settle()
    assert.equal(seen.length, 3)
    assert.equal(seen[2].requests[0].idleMs, 0)

    const lastNext = iterator.next()
    await settle()
    stream.end()
    await lastNext
    await settle()
    assert.equal(seen.at(-1).requests.length, 0)
    assert.equal(clock.pending, 0)
  } finally {
    unsubscribe()
    hub.dispose()
    modelRequests.clear()
  }
})

test('detail streams read the initial snapshot and push coalesced Job output, then gone', () => {
  const clock = createClock(1000)
  const jobs = fakeJobs()
  let liveEnabled = true
  const registry = createManualBrake({
    now: clock.now,
    liveOutput: record => {
      if (!liveEnabled) return undefined
      const job = findLiveJob(jobs, record)
      return job === undefined ? undefined : { text: job.text, truncated: false }
    },
  })
  const modelRequests = createModelRequests({ now: clock.now })
  const hub = createLiveEvents({
    registry,
    modelRequests,
    getJobs: () => jobs,
    isLiveOutputEnabled: () => liveEnabled,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    detailCoalesceMs: 100,
  })
  try {
    const record = registry.begin(execution())
    jobs.records.set('job-1', { id: 'job-1', kind: 'bash', label: 'echo hi', owner: 'session-one', startedAt: 1005, text: 'hel' })
    const seen = []
    const opened = hub.subscribeDetail('session-one', 'call-1', detail => seen.push(detail))
    assert.equal(opened.initial.ok, true)
    assert.equal(opened.initial.output.available, true)
    assert.equal(opened.initial.output.text, 'hel')
    assert.equal(seen.length, 0, 'initial snapshot is returned once, not pushed twice')
    assert.equal(jobs.subscribers.size, 1)
    const only = [...jobs.subscribers][0]
    assert.deepEqual(only.filter, { owner: 'session-one' })

    // Several output announcements inside one coalescing window produce one read.
    jobs.records.get('job-1').text = 'hello'
    jobs.emit({ type: 'output', id: 'job-1', owner: 'session-one', total: 5 })
    jobs.records.get('job-1').text = 'hello world'
    jobs.emit({ type: 'output', id: 'job-1', owner: 'session-one', total: 11 })
    assert.equal(seen.length, 0)
    assert.equal(clock.pending, 1)
    clock.tick(100)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].output.text, 'hello world')
    assert.equal(clock.pending, 0)

    // An unrelated Job event is ignored.
    jobs.emit({ type: 'output', id: 'other-job', owner: 'session-one', total: 1 })
    assert.equal(clock.pending, 0)
    assert.equal(seen.length, 1)

    // Settling removes the record; the open detail receives one terminal gone
    // notice and the Job subscription is released.
    jobs.emit({ type: 'settled', job: { id: 'job-1', kind: 'bash', label: 'echo hi', owner: 'session-one', startedAt: 1005 } })
    assert.equal(clock.pending, 1)
    registry.finish(record)
    assert.equal(seen.length, 2)
    assert.equal(seen[1].ok, false)
    assert.equal(seen[1].error, 'not_running')
    assert.equal(jobs.subscribers.size, 0)
    assert.equal(clock.pending, 0)
    opened.unsubscribe()
  } finally {
    hub.dispose()
  }
})

test('a pending Job registration is matched later and hidden live output never subscribes', () => {
  const clock = createClock(1000)
  const jobs = fakeJobs()
  let liveEnabled = true
  const registry = createManualBrake({
    now: clock.now,
    liveOutput: record => {
      if (!liveEnabled) return undefined
      const job = findLiveJob(jobs, record)
      return job === undefined ? undefined : { text: job.text, truncated: false }
    },
  })
  const modelRequests = createModelRequests({ now: clock.now })
  const hub = createLiveEvents({
    registry,
    modelRequests,
    getJobs: () => jobs,
    isLiveOutputEnabled: () => liveEnabled,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    detailCoalesceMs: 100,
  })
  try {
    registry.begin(execution())
    const seen = []
    const opened = hub.subscribeDetail('session-one', 'call-1', detail => seen.push(detail))
    assert.equal(opened.initial.output.available, false)
    assert.equal(jobs.subscribers.size, 1)

    jobs.records.set('job-late', { id: 'job-late', kind: 'bash', label: 'echo hi', owner: 'session-one', startedAt: 1010, text: 'first' })
    jobs.emit({ type: 'registered', job: { id: 'job-late', kind: 'bash', label: 'echo hi', owner: 'session-one', startedAt: 1010, attached: true } })
    clock.tick(100)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].output.text, 'first')

    liveEnabled = false
    const hidden = hub.subscribeDetail('session-one', 'call-1', () => {})
    assert.equal(hidden.initial.output.available, false)
    assert.equal(jobs.subscribers.size, 1, 'hiding live output does not attach a second Job subscription')
    hidden.unsubscribe()
    opened.unsubscribe()
    assert.equal(jobs.subscribers.size, 0)
  } finally {
    hub.dispose()
  }
})
