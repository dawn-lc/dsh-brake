import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_USER_NOTE_LENGTH,
  STOP_INTENTS,
  createStopRequest,
  normalizeStopOptions,
} from '../src/stop-request.js'

test('normal stop options default to stop and accept only explicit valid fields', () => {
  assert.deepEqual(STOP_INTENTS, ['stop', 'stop-and-retry', 'do-not-retry'])
  assert.deepEqual(normalizeStopOptions({}), { ok: true, intent: 'stop' })
  for (const intent of STOP_INTENTS) {
    assert.deepEqual(normalizeStopOptions({ intent }), { ok: true, intent })
  }
  assert.deepEqual(
    normalizeStopOptions({ intent: 'do-not-retry', note: '  stop changing files  ' }),
    { ok: true, intent: 'do-not-retry', note: 'stop changing files' },
  )
  assert.deepEqual(normalizeStopOptions({ note: '   \n\t ' }), { ok: true, intent: 'stop' })
  assert.deepEqual(normalizeStopOptions({ extra: 'ignored', intent: 'stop', note: '' }), { ok: true, intent: 'stop' })
})

test('stop options reject unknown intents, wrong types, and overlong notes', () => {
  for (const intent of ['', 'retry', 'stop_and_retry', 'STOP', null, 1, {}]) {
    const result = normalizeStopOptions({ intent })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_intent')
  }
  for (const note of [null, 42, true, ['x']]) {
    const result = normalizeStopOptions({ note })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_note')
  }
  const limit = 'x'.repeat(MAX_USER_NOTE_LENGTH)
  assert.equal(normalizeStopOptions({ note: `  ${limit}  ` }).note, limit)
  const tooLong = normalizeStopOptions({ note: 'x'.repeat(MAX_USER_NOTE_LENGTH + 1) })
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.error, 'note_too_long')
})

test('structured stop requests carry origin, actor, intent, and only explicit notes', () => {
  const defaultRequest = createStopRequest()
  assert.equal(defaultRequest.version, 1)
  assert.equal(defaultRequest.origin, 'manual-brake')
  assert.equal(defaultRequest.actor, 'user')
  assert.equal(defaultRequest.intent, 'stop')
  assert.equal(typeof defaultRequest.requestId, 'string')
  assert.ok(defaultRequest.requestId.length > 0)
  assert.equal(typeof defaultRequest.requestedAt, 'number')
  assert.equal('userNote' in defaultRequest, false)

  const explicit = createStopRequest({
    requestId: 'request-1',
    requestedAt: 1234,
    intent: 'stop-and-retry',
    note: '  命令卡住了\n第二行 "引号"  ',
  })
  assert.deepEqual(explicit, {
    version: 1,
    requestId: 'request-1',
    origin: 'manual-brake',
    actor: 'user',
    intent: 'stop-and-retry',
    userNote: '命令卡住了\n第二行 "引号"',
    requestedAt: 1234,
  })
  assert.deepEqual(
    createStopRequest({ requestId: 'r2', requestedAt: 2, intent: 'unknown', note: '   ' }),
    {
      version: 1,
      requestId: 'r2',
      origin: 'manual-brake',
      actor: 'user',
      intent: 'stop',
      requestedAt: 2,
    },
  )
})
