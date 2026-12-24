import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_LIVE_OUTPUT_CHARS, readLiveToolOutput } from '../src/live-output.js'

function fakeCtx(jobs) {
  return { get: name => name === 'jobs' ? jobs : undefined }
}

function record(overrides = {}) {
  return {
    toolName: 'pwsh',
    sessionId: 'session-one',
    startedAt: 1000,
    arguments: { command: 'for ($i=0; $i -lt 5; $i++) { Write-Output $i }' },
    ...overrides,
  }
}

test('live output matches the job created for the exact active shell call', () => {
  const reads = []
  const jobs = {
    list: sessionId => {
      assert.equal(sessionId, 'session-one')
      return [
        { id: 'old', kind: 'pwsh', label: record().arguments.command, startedAt: 500 },
        { id: 'other', kind: 'pwsh', label: 'other command', startedAt: 1001 },
        { id: 'later', kind: 'pwsh', label: record().arguments.command, startedAt: 1200 },
        { id: 'first', kind: 'pwsh', label: record().arguments.command, startedAt: 1002 },
      ]
    },
    readAt: (id, from, sessionId) => {
      reads.push({ id, from, sessionId })
      return { chunks: [{ text: '0\n1\n', channel: 'stdout' }], next: 4, lossy: false }
    },
  }
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record()), { text: '0\n1\n', truncated: false })
  assert.deepEqual(reads, [{ id: 'first', from: 0, sessionId: 'session-one' }])
})

test('live output still reads a DSH 0.4 attached foreground job from the raw registry list', () => {
  const command = record().arguments.command
  const reads = []
  const jobs = {
    list: sessionId => {
      assert.equal(sessionId, 'session-one')
      return [
        // DSH 0.4: the raw list includes attached foreground jobs. The UI roster
        // and model job list filter them, but the plugin intentionally reads
        // them to follow the currently executing call.
        { id: 'attached-foreground', kind: 'pwsh', label: command, startedAt: 1000, attached: true },
        { id: 'other', kind: 'pwsh', label: 'other command', startedAt: 1001, attached: true },
      ]
    },
    readAt: (id, from, sessionId) => {
      reads.push({ id, from, sessionId })
      return { chunks: [{ text: 'attached output\n', channel: 'stdout' }], next: 16, lossy: false }
    },
  }
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record()), { text: 'attached output\n', truncated: false })
  assert.deepEqual(reads, [{ id: 'attached-foreground', from: 0, sessionId: 'session-one' }])
})

test('live output is optional and only applies to supported shell tools', () => {
  const jobs = { list: () => [], readAt: () => { throw new Error('must not read') } }
  assert.equal(readLiveToolOutput(fakeCtx(jobs), record({ toolName: 'fl_bash' })), undefined)
  assert.equal(readLiveToolOutput(fakeCtx(jobs), record({ arguments: { command: '' } })), undefined)
  assert.equal(readLiveToolOutput(fakeCtx(jobs), record({ arguments: null })), undefined)
  assert.equal(readLiveToolOutput({ get: () => undefined }, record()), undefined)
  assert.equal(readLiveToolOutput(fakeCtx({ list: () => { throw new Error('gone') } }), record()), undefined)
  assert.equal(readLiveToolOutput(fakeCtx({ list: () => [{ id: 'a', kind: 'pwsh', label: 'same', startedAt: 1 }] }), record({ startedAt: 1000 })), undefined)
})

test('live output keeps the newest tail and reports truncation/loss', () => {
  const huge = 'a'.repeat(MAX_LIVE_OUTPUT_CHARS) + 'TAIL'
  const jobs = {
    list: () => [{ id: 'job-1', kind: 'pwsh', label: record().arguments.command, startedAt: 1000 }],
    readAt: () => ({ chunks: [{ text: huge, channel: 'stdout' }], next: huge.length, lossy: false }),
  }
  const result = readLiveToolOutput(fakeCtx(jobs), record())
  assert.equal(result.truncated, true)
  assert.equal(result.text.length, MAX_LIVE_OUTPUT_CHARS)
  assert.equal(result.text.endsWith('TAIL'), true)
  assert.equal(result.text.startsWith('a'), true)

  const lossyJobs = {
    list: () => [{ id: 'job-1', kind: 'bash', label: 'echo hi', startedAt: 1000 }],
    readAt: () => ({ chunks: [{ text: 'partial', channel: 'stdout' }], next: 7, lossy: true }),
  }
  assert.deepEqual(
    readLiveToolOutput(fakeCtx(lossyJobs), record({ toolName: 'bash', arguments: { command: 'echo hi' } })),
    { text: 'partial', truncated: true },
  )
})

test('live output respects an explicit tail limit and falls back for invalid values', () => {
  const jobs = {
    list: () => [{ id: 'job-1', kind: 'pwsh', label: record().arguments.command, startedAt: 1000 }],
    readAt: () => ({ chunks: [{ text: '0123456789ABCDEF', channel: 'stdout' }], next: 16, lossy: false }),
  }
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record(), 8), { text: '89ABCDEF', truncated: true })
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record(), 16), { text: '0123456789ABCDEF', truncated: false })
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record(), 0), { text: '0123456789ABCDEF', truncated: false })
  assert.deepEqual(readLiveToolOutput(fakeCtx(jobs), record(), 1.5), { text: '0123456789ABCDEF', truncated: false })
})
