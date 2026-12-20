import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import {
  callKey,
  createManualBrake,
  formatCallInput,
  fuseSignals,
  manualStopResult,
  summarizeCallArguments,
} from '../src/brake.js'
import {
  NOTICE_SOURCE_KIND,
  STOP_ERROR_CODE,
  STOP_ERROR_NAME,
  manualStopContext,
  manualStopMessage,
} from '../src/protocol.js'

const AGENT = { id: 'session-one' }

function execution(overrides = {}) {
  return {
    token: Symbol('execution'),
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'bash',
    agent: AGENT,
    signal: new AbortController().signal,
    ...overrides,
  }
}

test('stopping one active call aborts only its controller and is idempotent', () => {
  const registry = createManualBrake()
  const first = execution({ token: Symbol('first'), callId: 'call-1' })
  const second = execution({ token: Symbol('second'), callId: 'call-2', name: 'read' })
  const firstRecord = registry.begin(first)
  const secondRecord = registry.begin(second)
  assert.equal(getEventListeners(first.signal, 'abort').length, 1)

  const stopped = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
  assert.equal(stopped.ok, true)
  assert.equal(firstRecord.manuallyStopped, true)
  assert.equal(firstRecord.controller.signal.aborted, true)
  assert.equal(firstRecord.firstAbort.source, 'manual')
  assert.equal(firstRecord.stopRequest.intent, 'stop')
  assert.equal(firstRecord.controller.signal.reason.name, 'AbortError')
  assert.equal(firstRecord.controller.signal.reason.stopRequest, firstRecord.stopRequest)
  assert.equal(secondRecord.manuallyStopped, false)
  assert.equal(secondRecord.controller.signal.aborted, false)
  const reason = firstRecord.controller.signal.reason
  const firstStoppedAt = firstRecord.stoppedAt

  const again = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
  assert.equal(again.ok, true)
  assert.equal(firstRecord.controller.signal.reason, reason)
  assert.equal(firstRecord.stoppedAt, firstStoppedAt)
  assert.equal(firstRecord.stopRequest.requestId, reason.stopRequest.requestId)
  assert.equal(registry.snapshot().find(call => call.callId === 'call-1').stopping, true)
  assert.equal(registry.snapshot().find(call => call.callId === 'call-2').stopping, false)

  registry.finish(firstRecord)
  assert.equal(getEventListeners(first.signal, 'abort').length, 0)
  assert.deepEqual(registry.snapshot().map(call => call.callId), ['call-2'])
  assert.deepEqual(registry.requestStop({ sessionId: 'session-one', callId: 'call-1' }), {
    ok: false,
    error: 'not_running',
    message: 'No running tool call matches this Session and call id.',
  })
  const third = execution({ token: Symbol('third'), callId: 'call-3' })
  registry.begin(third)
  assert.equal(getEventListeners(third.signal, 'abort').length, 1)
  registry.dispose()
  assert.equal(getEventListeners(third.signal, 'abort').length, 0)
  assert.equal(getEventListeners(second.signal, 'abort').length, 0)
  assert.deepEqual(registry.snapshot(), [])
})

test('upstream abort that wins first attribution rejects a late manual stop', () => {
  const registry = createManualBrake()
  const upstream = new AbortController()
  const record = registry.begin(execution({ signal: upstream.signal }))
  upstream.abort(new Error('timeout fired'))
  assert.equal(record.firstAbort.source, 'upstream')
  assert.equal(record.firstAbort.reason.message, 'timeout fired')
  assert.equal(record.manuallyStopped, false)

  assert.deepEqual(registry.requestStop({ sessionId: 'session-one', callId: 'call-1', intent: 'stop-and-retry', note: 'late' }), {
    ok: false,
    error: 'already_cancelling',
    message: 'This tool call is already being cancelled upstream.',
  })
  assert.equal(record.firstAbort.source, 'upstream')
  assert.equal(record.controller.signal.aborted, false)
  assert.equal(record.manuallyStopped, false)
  assert.equal(record.stopRequest, undefined)
  assert.equal(record.stopping, false)
  assert.equal(registry.snapshot()[0].stopping, false)
  registry.finish(record)
})

test('an upstream signal that was already aborted before begin stays upstream-attributed', () => {
  const registry = createManualBrake()
  const upstream = new AbortController()
  const original = new Error('agent cancelled')
  upstream.abort(original)
  const record = registry.begin(execution({ signal: upstream.signal }))
  assert.equal(record.firstAbort.source, 'upstream')
  assert.equal(record.firstAbort.reason, original)
  assert.equal(record.controller.signal.aborted, false)
  assert.equal(registry.requestStop({ sessionId: 'session-one', callId: 'call-1' }).error, 'already_cancelling')
  assert.equal(record.manuallyStopped, false)
  assert.equal(record.controller.signal.aborted, false)
  registry.finish(record)
  assert.equal(getEventListeners(upstream.signal, 'abort').length, 0)
})

test('manual first-abort attribution is not changed by a later upstream abort', () => {
  const registry = createManualBrake()
  const upstream = new AbortController()
  const record = registry.begin(execution({ signal: upstream.signal }))
  const accepted = registry.requestStop({
    sessionId: 'session-one',
    callId: 'call-1',
    intent: 'stop-and-retry',
    note: '  fix the script and retry  ',
  })
  assert.equal(accepted.ok, true)
  assert.equal(record.firstAbort.source, 'manual')
  const request = record.stopRequest
  assert.deepEqual(request, {
    version: 1,
    requestId: request.requestId,
    origin: 'manual-brake',
    actor: 'user',
    intent: 'stop-and-retry',
    userNote: 'fix the script and retry',
    requestedAt: request.requestedAt,
  })
  const reason = record.controller.signal.reason
  assert.equal(reason.name, 'AbortError')
  assert.equal(reason.stopRequest, request)

  upstream.abort(new Error('late timeout'))
  assert.equal(record.firstAbort.source, 'manual')
  assert.equal(record.firstAbort.request, request)
  assert.equal(record.stopRequest, request)
  assert.equal(record.controller.signal.reason, reason)
  const again = registry.requestStop({ sessionId: 'session-one', callId: 'call-1', intent: 'do-not-retry' })
  assert.equal(again.ok, true)
  assert.equal(record.stopRequest, request)
  assert.equal(record.stopRequest.intent, 'stop-and-retry')
  registry.finish(record)
})

test('invalid stop options are rejected by the registry without changing state', () => {
  const registry = createManualBrake()
  const record = registry.begin(execution())
  for (const target of [
    { sessionId: 'session-one', callId: 'call-1', intent: 'retry' },
    { sessionId: 'session-one', callId: 'call-1', note: 42 },
    { sessionId: 'session-one', callId: 'call-1', note: 'x'.repeat(281) },
  ]) {
    const result = registry.requestStop(target)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'invalid_request')
  }
  assert.equal(record.firstAbort, undefined)
  assert.equal(record.controller.signal.aborted, false)
  assert.equal(record.stopping, false)
  registry.finish(record)
})

test('the same call id in another Session is isolated', () => {
  const registry = createManualBrake()
  const one = execution({ token: Symbol('one'), callId: 'shared', agent: { id: 'session-one' } })
  const two = execution({ token: Symbol('two'), callId: 'shared', agent: { id: 'session-two' } })
  const oneRecord = registry.begin(one)
  const twoRecord = registry.begin(two)
  registry.requestStop({ sessionId: 'session-two', callId: 'shared' })
  assert.equal(oneRecord.controller.signal.aborted, false)
  assert.equal(twoRecord.controller.signal.aborted, true)
  assert.equal(callKey('session-one', 'shared') !== callKey('session-two', 'shared'), true)
})

test('agent-less and malformed executions are not tracked', () => {
  const registry = createManualBrake()
  assert.equal(registry.begin(execution({ agent: undefined })), undefined)
  assert.equal(registry.begin(execution({ callId: '' })), undefined)
  assert.deepEqual(registry.snapshot(), [])
})

test('active-call snapshots include a bounded presentation hint but identity stays callId + Session', () => {
  assert.equal(summarizeCallArguments({ description: '  Run\n a   long command  ' }), 'Run a long command')
  assert.equal(summarizeCallArguments({ command: 'x'.repeat(200) }).length, 160)
  assert.equal(summarizeCallArguments({ command: 'fallback', file_path: '/tmp/a' }), 'fallback')
  assert.equal(summarizeCallArguments({ file_path: '/tmp/a' }), '/tmp/a')
  assert.equal(summarizeCallArguments('not an object'), '')
  assert.equal(summarizeCallArguments(null), '')

  const registry = createManualBrake()
  registry.begin(execution({ arguments: { description: 'Long test', command: 'sleep 60' } }))
  assert.deepEqual(registry.snapshot()[0], {
    sessionId: 'session-one',
    callId: 'call-1',
    rootCallId: 'call-1',
    toolName: 'bash',
    title: 'Long test',
    state: 'running',
    stopping: false,
    startedAt: registry.snapshot()[0].startedAt,
  })
})

test('on-demand call input shows code or command directly, falls back to JSON, and is bounded', () => {
  assert.deepEqual(formatCallInput({ code: 'const x = 1', description: 'demo' }), { code: 'const x = 1', truncated: false })
  assert.deepEqual(formatCallInput({ command: 'sleep 60', description: 'wait' }), { code: 'sleep 60', truncated: false })
  assert.deepEqual(formatCallInput({ script: 'echo hi' }), { code: 'echo hi', truncated: false })
  assert.deepEqual(formatCallInput('raw text'), { code: 'raw text', truncated: false })
  assert.deepEqual(formatCallInput({ path: '/tmp/a', limit: 5 }), {
    code: JSON.stringify({ path: '/tmp/a', limit: 5 }, null, 2),
    truncated: false,
  })
  const huge = formatCallInput({ command: 'x'.repeat(70000) })
  assert.equal(huge.truncated, true)
  assert.equal(huge.code.length, 65536)

  const registry = createManualBrake()
  const record = registry.begin(execution({ callId: 'code-1', name: 'bash', arguments: { command: 'echo hello' } }))
  assert.deepEqual(registry.detail({ sessionId: 'session-one', callId: 'code-1' }), {
    ok: true,
    sessionId: 'session-one',
    callId: 'code-1',
    toolName: 'bash',
    code: 'echo hello',
    truncated: false,
    output: { available: false, text: '', truncated: false },
  })
  registry.finish(record)
  assert.deepEqual(registry.detail({ sessionId: 'session-one', callId: 'code-1' }), {
    ok: false,
    error: 'not_running',
    message: 'No running tool call matches this Session and call id.',
  })

  const withOutput = createManualBrake({
    liveOutput: record => record.callId === 'code-2' ? { text: 'line one\nline two\n', truncated: false } : undefined,
  })
  const liveRecord = withOutput.begin(execution({ callId: 'code-2', name: 'pwsh', arguments: { command: 'Get-Date' } }))
  assert.deepEqual(withOutput.detail({ sessionId: 'session-one', callId: 'code-2' }), {
    ok: true,
    sessionId: 'session-one',
    callId: 'code-2',
    toolName: 'pwsh',
    code: 'Get-Date',
    truncated: false,
    output: { available: true, text: 'line one\nline two\n', truncated: false },
  })
  withOutput.finish(liveRecord)
})

test('finish only removes the exact record that started a key', () => {
  const registry = createManualBrake()
  const first = registry.begin(execution({ token: Symbol('first') }))
  const second = registry.begin(execution({ token: Symbol('second') }))
  registry.finish(first)
  assert.equal(registry.snapshot().length, 1)
  assert.equal(registry.snapshot()[0].startedAt, second.startedAt)
  registry.finish(second)
  assert.deepEqual(registry.snapshot(), [])
})

test('fusing preserves upstream cancellation and never cancels upstream when manually stopped', () => {
  const upstream = new AbortController()
  const manual = new AbortController()
  const fused = fuseSignals(upstream.signal, manual.signal)
  assert.equal(fused.signal.aborted, false)
  manual.abort(new Error('manual stop'))
  assert.equal(fused.signal.aborted, true)
  assert.equal(fused.signal.reason.message, 'manual stop')
  assert.equal(upstream.signal.aborted, false)
  fused.dispose()

  const timeout = new AbortController()
  const manualTwo = new AbortController()
  const fusedTwo = fuseSignals(timeout.signal, manualTwo.signal)
  timeout.abort(new Error('timeout'))
  assert.equal(fusedTwo.signal.aborted, true)
  assert.equal(fusedTwo.signal.reason.message, 'timeout')
  assert.equal(manualTwo.signal.aborted, false)
  fusedTwo.dispose()
})

test('the default manual stop result states facts without inferring motive or forbidding retry', () => {
  const record = { toolName: 'bash', callId: 'call:ptc:1', sessionId: 'session-one' }
  let ids = 0
  const result = manualStopResult(record, () => `message-${++ids}`)
  assert.equal(result.isError, true)
  const text = result.content[0].text
  assert.match(text, /^Error: Tool call "bash" was stopped at the user's request before a usable result was returned\./)
  assert.match(text, /Cancellation is cooperative; cleanup is not confirmed and partial side effects may remain\./)
  assert.doesNotMatch(text, /do not retry/i)
  assert.doesNotMatch(text, /End button/)
  assert.doesNotMatch(text, /because/i)
  assert.equal(result.error.info.name, STOP_ERROR_NAME)
  assert.equal(result.error.info.code, STOP_ERROR_CODE)
  assert.equal(result.additionalContexts.length, 1)
  const context = result.additionalContexts[0]
  assert.equal(context.id, 'message-1')
  assert.equal(context.role, 'user')
  assert.equal(context.source.kind, NOTICE_SOURCE_KIND)
  assert.equal(context.source.form, 'notice')
  assert.equal(context.source.summary, 'User requested stop for bash (call:ptc:1)')
  const notice = context.content[0].text
  assert.match(notice, /^\[manual-brake\] Cancellation notice/)
  assert.match(notice, /A user stop was requested through manual-brake while this call was active\./)
  assert.match(notice, /The plugin fired the per-call abort signal and finalized the call as a user-requested stop\./)
  assert.match(notice, /Process cleanup is not confirmed; partial side effects may remain\./)
  assert.match(notice, /User-supplied reason: none\./)
  assert.match(notice, /Requested follow-up: none stated\./)
  assert.match(notice, /"call:ptc:1"/)
  assert.doesNotMatch(notice, /do not retry/i)
  assert.doesNotMatch(notice, /End button/)
})

test('explicit intent and user note appear only when supplied and the note is quoted', () => {
  const record = {
    toolName: 'bash',
    callId: 'call-1',
    sessionId: 'session-one',
    stopRequest: {
      intent: 'stop-and-retry',
      userNote: '命令卡住了\n"引号"',
    },
  }
  const retry = manualStopResult(record, () => 'id-1')
  assert.match(retry.content[0].text, /Requested follow-up: the user explicitly asked to stop this call and retry it\. A retry is a new action; do not assume the previous attempt produced no side effects\./)
  assert.match(retry.content[0].text, /User-supplied reason \(quoted\): "命令卡住了\\n\\"引号\\""\./)
  const notice = retry.additionalContexts[0].content[0].text
  assert.match(notice, /User-supplied reason \(quoted\): "命令卡住了\\n\\"引号\\""\./)
  assert.match(notice, /Requested follow-up: the user explicitly asked to stop this call and retry it\./)
  assert.match(notice, /do not assume the previous attempt produced no side effects\./)

  const noRetry = manualStopMessage('custom_tool', { intent: 'do-not-retry' })
  assert.match(noRetry, /Requested follow-up: the user explicitly asked not to retry this call unless they ask again\./)
  assert.doesNotMatch(noRetry, /User-supplied reason/)
  const noteOnly = manualStopMessage('custom_tool', { intent: 'stop', userNote: '参数要改' })
  assert.match(noteOnly, /User-supplied reason \(quoted\): "参数要改"\./)
  assert.doesNotMatch(noteOnly, /Requested follow-up/)
  assert.doesNotMatch(noteOnly, /do not retry/i)
})

test('manual stop copy and notice summary are bounded and self-contained', () => {
  assert.match(manualStopMessage(''), /the tool/)
  assert.match(manualStopMessage('custom_tool'), /"custom_tool"/)
  const context = manualStopContext({
    toolName: 'x'.repeat(200),
    callId: 'c'.repeat(200),
    sessionId: 's',
  }, () => 'id')
  assert.equal(context.source.summary.length, 120)
  assert.equal(context.source.summary.endsWith('…'), true)
  assert.equal(context.content[0].text.includes('x'.repeat(200)), true)
})
