import test from 'node:test'
import assert from 'node:assert/strict'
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

  const stopped = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
  assert.equal(stopped.ok, true)
  assert.equal(firstRecord.manuallyStopped, true)
  assert.equal(firstRecord.controller.signal.aborted, true)
  assert.equal(secondRecord.manuallyStopped, false)
  assert.equal(secondRecord.controller.signal.aborted, false)
  const reason = firstRecord.controller.signal.reason
  const firstStoppedAt = firstRecord.stoppedAt

  const again = registry.requestStop({ sessionId: 'session-one', callId: 'call-1' })
  assert.equal(again.ok, true)
  assert.equal(firstRecord.controller.signal.reason, reason)
  assert.equal(firstRecord.stoppedAt, firstStoppedAt)
  assert.equal(registry.snapshot().find(call => call.callId === 'call-1').stopping, true)
  assert.equal(registry.snapshot().find(call => call.callId === 'call-2').stopping, false)

  registry.finish(firstRecord)
  assert.deepEqual(registry.snapshot().map(call => call.callId), ['call-2'])
  assert.deepEqual(registry.requestStop({ sessionId: 'session-one', callId: 'call-1' }), {
    ok: false,
    error: 'not_running',
    message: 'No running tool call matches this Session and call id.',
  })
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

test('the manual stop result carries clear model content, durable identity, and notice context', () => {
  const record = { toolName: 'bash', callId: 'call:ptc:1', sessionId: 'session-one' }
  let ids = 0
  const result = manualStopResult(record, () => `message-${++ids}`)
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /manually ended by the user/)
  assert.match(result.content[0].text, /abort signal fired/)
  assert.match(result.content[0].text, /asked to stop/)
  assert.match(result.content[0].text, /"bash"/)
  assert.equal(result.error.info.name, STOP_ERROR_NAME)
  assert.equal(result.error.info.code, STOP_ERROR_CODE)
  assert.equal(result.additionalContexts.length, 1)
  const context = result.additionalContexts[0]
  assert.equal(context.id, 'message-1')
  assert.equal(context.role, 'user')
  assert.equal(context.source.kind, NOTICE_SOURCE_KIND)
  assert.equal(context.source.form, 'notice')
  assert.match(context.source.summary, /User manually ended bash/)
  assert.match(context.content[0].text, /manually ended a running tool call/)
  assert.match(context.content[0].text, /asked to stop/)
  assert.match(context.content[0].text, /"call:ptc:1"/)
  assert.match(context.content[0].text, /do not retry it unless the user explicitly asks/i)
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
})
