import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const LOCALES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const NEW_KEYS = [
  'options.show',
  'options.hide',
  'options.intentLabel',
  'options.intent.stop',
  'options.intent.stopAndRetry',
  'options.intent.doNotRetry',
  'options.noteLabel',
  'options.notePlaceholder',
  'options.applyHint',
  'toast.alreadyCancelling',
]

function loadClient() {
  let definition
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement() { return null },
    useEffect() {},
    useRef() { return { current: null } },
    useState() { return [undefined, () => {}] },
  }
  const exported = definition.factory(name => {
    if (name === 'react') return fakeReact
    throw new Error('unexpected client require: ' + name)
  })
  let dictionaries
  let registration
  exported.apply({
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanup()
      return cleanup
    },
    locale: {
      register(namespace, strings) {
        assert.equal(namespace, 'manualBrake')
        dictionaries = strings
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'conversation.input.dock')
        callback()
      },
      register(options, renderer) {
        registration = { options, renderer }
        return () => {}
      },
    },
  })
  return { definition, exported, dictionaries, registration }
}

test('client registers the supported DOM-free dock with complete localized option strings', () => {
  const client = loadClient()
  assert.equal(client.definition.id, 'dsh-manual-brake')
  assert.deepEqual(Array.from(client.exported.inject), ['slots', 'locale'])
  assert.equal(client.registration.options.name, 'conversation.input.dock')
  assert.equal(client.registration.options.id, 'manual-brake.active-calls')
  assert.equal(typeof client.registration.renderer, 'function')
  assert.deepEqual(Object.keys(client.dictionaries), LOCALES)

  const baseline = [...Object.keys(client.dictionaries.en)].sort()
  for (const key of NEW_KEYS) assert.ok(baseline.includes(key), `missing new locale key ${key}`)
  for (const locale of LOCALES) {
    const strings = client.dictionaries[locale]
    assert.deepEqual(Object.keys(strings).sort(), baseline, `key mismatch in ${locale}`)
    for (const [key, value] of Object.entries(strings)) {
      assert.equal(typeof value, 'string', `${locale}:${key} must be a string`)
      assert.ok(value.trim().length > 0, `${locale}:${key} must not be empty`)
    }
  }
  assert.ok(client.dictionaries.zh['options.show'].length > 0)
  assert.ok(client.dictionaries.zh['toast.alreadyCancelling'].length > 0)
})

test('client keeps its own React subtree and explicit stop options without DOM access', () => {
  const banned = [
    'querySelector',
    'getBoundingClientRect',
    'requestAnimationFrame',
    'data-chat-call-id',
    'MutationObserver',
    'ResizeObserver',
    'IntersectionObserver',
    'document.',
    'window.addEventListener',
    'window.document',
    'getComputedStyle',
    'innerWidth',
    'innerHeight',
    'localStorage',
    'sessionStorage',
  ]
  for (const token of banned) assert.equal(source.includes(token), false, `unexpected DOM token: ${token}`)
  for (const token of [
    "data-manual-brake-stop-options",
    "options.intent === 'stop-and-retry'",
    "options.intent === 'do-not-retry'",
    'maxLength: 280',
    "t('options.hide')",
    "t('toast.alreadyCancelling')",
    'stopToolCall(call.sessionId, call.callId, stopOptions[key]',
  ]) {
    assert.equal(source.includes(token), true, `missing client UI token: ${token}`)
  }
})
