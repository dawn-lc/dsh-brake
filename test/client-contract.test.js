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
  'dock.idle',
  'config.intro',
  'config.loading',
  'config.readOnly',
  'config.group.toolCalls',
  'config.group.modelRequests',
  'config.group.liveOutput',
  'config.showCallIds',
  'config.modelIdleSeconds',
  'config.seconds',
  'config.liveOutput',
  'config.liveOutputChars',
  'config.chars',
  'config.show',
  'config.hide',
  'config.saving',
  'config.saved',
  'config.saveFailed',
]

function loadClient(options = {}) {
  let definition
  const hookState = { cursor: 0, values: [] }
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useEffect() {},
    useRef(initial) { return { current: initial } },
    useState(initial) {
      if (options.stateful !== true) return [initial, () => {}]
      const index = hookState.cursor
      hookState.cursor += 1
      if (hookState.values.length <= index) hookState.values.push(initial)
      return [hookState.values[index], value => {
        hookState.values[index] = typeof value === 'function' ? value(hookState.values[index]) : value
      }]
    },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  const exported = definition.factory(name => {
    if (name === 'react') return fakeReact
    throw new Error('unexpected client require: ' + name)
  })
  let dictionaries
  let registration
  let configRegistration
  const registrations = []
  const slotInjectNames = []
  const configEffectCleanups = []
  const ctx = {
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
        slotInjectNames.push(name)
        if (name !== 'conversation.input.dock' && !options.configForms) return
        callback()
      },
      register(registrationOptions, renderer) {
        const item = { options: registrationOptions, renderer }
        if (registrationOptions.name === 'plugins.bundle.config' && options.stateful === true) {
          item.renderer = props => {
            hookState.cursor = 0
            return renderer(props)
          }
        }
        registrations.push(item)
        if (registrationOptions.name === 'conversation.input.dock') registration = item
        if (registrationOptions.name === 'plugins.bundle.config') configRegistration = item
        return () => {}
      },
    },
  }
  if (options.configForms !== undefined) {
    ctx.inject = (deps, callback) => {
      assert.ok(deps.includes('configForms'))
      callback({
        configForms: options.configForms,
        slots: ctx.slots,
        get: name => name === 'configForms' ? options.configForms : undefined,
        effect(callback) {
          const cleanup = callback()
          if (typeof cleanup === 'function') configEffectCleanups.push(cleanup)
          return cleanup
        },
      })
    }
  }
  exported.apply(ctx)
  return { definition, exported, dictionaries, registration, configRegistration, registrations, slotInjectNames, configEffectCleanups }
}

function mockConfigForms(initial = {}, options = {}) {
  let snapshot = {
    status: options.status ?? 'ready',
    writable: options.writable !== false,
    value: { ...initial },
  }
  const listeners = new Set()
  const writes = []
  const requested = []
  let servedWith = null
  const form = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async set(field, value) {
      writes.push([field, value])
      if (options.throwError === true) throw new Error('simulated transport failure')
      if (options.refuse === true) return false
      snapshot = { ...snapshot, value: { ...snapshot.value, [field]: value } }
      for (const listener of [...listeners]) listener()
      return true
    },
  }
  const configForms = {
    get(namespace) { requested.push(namespace); return form },
    whileServed(namespaces, register) {
      servedWith = [...namespaces]
      return register(new Set(namespaces))
    },
  }
  return {
    configForms, form, writes, requested,
    get servedWith() { return servedWith },
    setSnapshot(next) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

function translate(dictionaries, locale = 'en') {
  return (key, params) => {
    let value = dictionaries[locale][key] ?? key
    if (params !== undefined) {
      for (const [name, replacement] of Object.entries(params)) {
        value = value.replace('{' + name + '}', String(replacement))
      }
    }
    return value
  }
}

function findConfigControl(tree, key) {
  if (tree === null || typeof tree !== 'object') return null
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = findConfigControl(child, key)
      if (found !== null) return found
    }
    return null
  }
  if (tree.props?.['data-manual-brake-setting'] === key) return tree
  if (tree.children !== undefined) return findConfigControl(tree.children, key)
  return null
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

test('client registers a Plugins-page config card driven by DSH configForms', async () => {
  const mock = mockConfigForms({
    showCallIds: 'hide',
    modelIdleSeconds: '30',
    liveOutput: 'hide',
    liveOutputChars: '8192',
  })
  const client = loadClient({ configForms: mock.configForms, stateful: true })
  assert.deepEqual(mock.requested, ['manual-brake'])
  assert.deepEqual(mock.servedWith, ['manual-brake'])
  assert.ok(client.slotInjectNames.includes('plugins.bundle.config'))
  assert.equal(client.configRegistration.options.name, 'plugins.bundle.config')
  assert.equal(client.configRegistration.options.key, 'dsh-manual-brake')
  assert.equal(client.configRegistration.options.locale, 'manualBrake')
  assert.equal(typeof client.configRegistration.renderer, 'function')

  const t = translate(client.dictionaries, 'en')
  const tree = client.configRegistration.renderer({ t })
  const serialized = JSON.stringify(tree)
  assert.ok(serialized.includes('"data-manual-brake-config":""'))
  const showCallIds = findConfigControl(tree, 'showCallIds')
  assert.equal(showCallIds.type, 'button')
  assert.equal(showCallIds.props.role, 'switch')
  assert.equal(showCallIds.props['aria-checked'], false)
  assert.equal(findConfigControl(tree, 'modelIdleSeconds').props.value, '30')
  assert.equal(findConfigControl(tree, 'liveOutput').props.role, 'switch')
  assert.equal(findConfigControl(tree, 'liveOutput').props['aria-checked'], false)
  assert.equal(findConfigControl(tree, 'liveOutputChars').props.disabled, true)
  assert.ok(serialized.includes('Show call IDs in tool rows'))
  assert.ok(serialized.includes('Changes save automatically'))

  const saving = findConfigControl(tree, 'modelIdleSeconds').props.onChange({ target: { value: '60' } })
  const savingTree = client.configRegistration.renderer({ t })
  assert.ok(JSON.stringify(savingTree).includes('Saving…'))
  assert.equal(findConfigControl(savingTree, 'showCallIds').props.disabled, true)
  await saving
  assert.deepEqual(mock.writes, [['modelIdleSeconds', '60']])
  const after = client.configRegistration.renderer({ t })
  assert.equal(findConfigControl(after, 'modelIdleSeconds').props.value, '60')
  assert.ok(JSON.stringify(after).includes('Preference saved.'))
  assert.equal(findConfigControl(after, 'showCallIds').props.disabled, false)

  // Binary show/hide preferences render as the same pill switches as the
  // other user plugins, while still persisting the schema's string values.
  const toggling = findConfigControl(after, 'showCallIds').props.onClick()
  await toggling
  assert.deepEqual(mock.writes, [['modelIdleSeconds', '60'], ['showCallIds', 'show']])
  assert.equal(findConfigControl(client.configRegistration.renderer({ t }), 'showCallIds').props['aria-checked'], true)
})

test('config card reports refused and failed saves while keeping the previous value', async () => {
  for (const failure of [{ refuse: true }, { throwError: true }]) {
    const mock = mockConfigForms({
      showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
    }, failure)
    const client = loadClient({ configForms: mock.configForms, stateful: true })
    const t = translate(client.dictionaries, 'en')
    const render = () => client.configRegistration.renderer({ t })
    const initial = render()
    const saving = findConfigControl(initial, 'modelIdleSeconds').props.onChange({ target: { value: '60' } })
    assert.ok(JSON.stringify(render()).includes('Saving…'))
    await saving
    const after = render()
    const serialized = JSON.stringify(after)
    assert.ok(serialized.includes('Could not save this preference. Try again.'))
    assert.ok(serialized.includes('"role":"alert"'))
    assert.equal(findConfigControl(after, 'modelIdleSeconds').props.value, '10')
    assert.equal(findConfigControl(after, 'showCallIds').props.disabled, false)
    assert.deepEqual(mock.writes, [['modelIdleSeconds', '60']])
  }
})

test('config card shows loading and read-only states and disappears when unavailable', () => {
  const loading = loadClient({
    configForms: mockConfigForms({}, { status: 'loading', writable: false }).configForms,
  })
  const t = translate(loading.dictionaries, 'en')
  const loadingTree = loading.configRegistration.renderer({ t })
  assert.ok(JSON.stringify(loadingTree).includes('Loading preferences'))
  const loadingSelect = findConfigControl(loadingTree, 'showCallIds')
  assert.equal(loadingSelect.props.disabled, true)

  const readOnly = loadClient({
    configForms: mockConfigForms({
      showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
    }, { writable: false }).configForms,
  })
  const readOnlyTree = readOnly.configRegistration.renderer({ t: translate(readOnly.dictionaries, 'en') })
  assert.ok(JSON.stringify(readOnlyTree).includes('read-only in this environment'))
  assert.equal(findConfigControl(readOnlyTree, 'showCallIds').props.disabled, true)

  const unavailable = loadClient({
    configForms: mockConfigForms({}, { status: 'unavailable' }).configForms,
  })
  assert.equal(unavailable.configRegistration.renderer({ t: translate(unavailable.dictionaries, 'en') }), null)
})

test('dock source applies live settings to call IDs, idle threshold, and live output', () => {
  assert.ok(source.includes("settings.showCallIds === 'show'"))
  assert.ok(source.includes('request.idleMs >= modelIdleMs'))
  assert.ok(source.includes("settings.liveOutput === 'show'"))
  assert.ok(source.includes("settings.liveOutput === 'hide'"))
  assert.ok(source.includes('useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot)'))
  assert.ok(source.includes('form.set(key, value)'))
  assert.ok(source.includes("child.slots.inject('plugins.bundle.config'"))
  assert.ok(source.includes("configForms.whileServed([SETTINGS_NS]"))
})

test('dock stays rendered with a localized idle note when nothing is active', () => {
  const client = loadClient()
  const tree = client.registration.renderer({
    sessionId: 'session-one',
    t: (key, params) => {
      let value = client.dictionaries.en[key] ?? key
      if (params !== undefined) {
        for (const [name, replacement] of Object.entries(params)) {
          value = value.replace('{' + name + '}', String(replacement))
        }
      }
      return value
    },
  })
  assert.ok(tree !== null && typeof tree === 'object')
  const serialized = JSON.stringify(tree)
  assert.ok(serialized.includes('"data-manual-brake-idle":""'))
  assert.ok(serialized.includes(client.dictionaries.en['dock.idle']))
  assert.equal(serialized.includes('"data-manual-brake-model"'), false)
  assert.equal(serialized.includes('"data-manual-brake-call"'), false)
  assert.equal(serialized.includes('"data-manual-brake-state"'), false)
  assert.equal(source.includes('if (calls.length === 0 && stalledRequests.length === 0 && feedback === null) return null'), false)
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
    "t('dock.idle')",
    'data-manual-brake-idle',
    'stopToolCall(call.sessionId, call.callId, stopOptions[key]',
  ]) {
    assert.equal(source.includes(token), true, `missing client UI token: ${token}`)
  }
})
