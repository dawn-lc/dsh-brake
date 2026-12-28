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
  'code.copy',
  'code.copied',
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

function makePrimitivesStub() {
  const stub = {}
  for (const name of [
    'Button', 'CodeBlock', 'DisclosureRow', 'FailureNotice',
    'IconChevronDownOutlineRegular', 'IconCodeOutlineRegular', 'IconRefreshOutlineRegular',
    'IconSlidersTwoOutlineRegular', 'IconStopFillRegular', 'IconTerminalOutlineRegular',
    'IconWarningOutlineRegular', 'Input', 'Menu', 'Switch', 'Tag',
  ]) {
    stub[name] = function Primitive() {}
  }
  return stub
}

function createClient(options = {}) {
  let definition
  const hookState = { cursor: 0, values: [] }
  const requests = []
  const timers = []
  const primitives = makePrimitivesStub()
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    AbortController,
    TextDecoder,
    fetch: async (url, init) => {
      requests.push({ url, init })
      if (typeof options.fetch === 'function') return options.fetch(url, init)
      return { ok: true, json: async () => ({ ok: true }) }
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    console,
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
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error('unexpected client require: ' + name)
  })
  const dictionaries = {}
  let registration = null
  let configRegistration = null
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
        Object.assign(dictionaries, strings)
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
        const item = {
          options: registrationOptions,
          renderer: props => { hookState.cursor = 0; return renderer(props) },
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
  return {
    definition, exported, dictionaries, registration, configRegistration, registrations,
    slotInjectNames, configEffectCleanups, requests, timers, hookState, primitives,
  }
}

function mockConfigForms(initial = {}, options = {}) {
  let revision = 1
  let snapshot = {
    status: options.status ?? 'ready',
    writable: options.writable !== false,
    value: { ...initial },
    base: { ...initial },
    user: {},
    revision,
  }
  const listeners = new Set()
  const writes = []
  const mutations = []
  const requested = []
  let servedWith = null
  const notify = () => { for (const listener of [...listeners]) listener() }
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
      snapshot = {
        ...snapshot,
        value: { ...snapshot.value, [field]: value },
        user: { ...snapshot.user, [field]: value },
        revision: ++revision,
      }
      notify()
      return true
    },
    async mutate(ops, expectedRevision) {
      mutations.push({ ops: JSON.parse(JSON.stringify(ops)), expectedRevision })
      if (options.throwError === true) throw new Error('simulated transport failure')
      if (options.refuse === true) return false
      const next = { ...snapshot.value }
      const user = { ...snapshot.user }
      for (const op of ops) {
        if (Array.isArray(op.path) && op.path.length === 1 && op.op === 'set') {
          next[op.path[0]] = op.value
          user[op.path[0]] = op.value
        } else if (Array.isArray(op.path) && op.path.length === 1 && op.op === 'unset') {
          delete next[op.path[0]]
          delete user[op.path[0]]
        }
      }
      snapshot = { ...snapshot, value: next, user, revision: ++revision }
      notify()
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
    configForms, form, writes, mutations, requested,
    get servedWith() { return servedWith },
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

function isElement(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof value.type !== 'undefined' && value.props !== null && typeof value.props === 'object'
    && Array.isArray(value.children)
}

function walk(value, visit, seen = new Set()) {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit, seen)
    return
  }
  if (isElement(value)) {
    visit(value)
    walk(value.props, visit, seen)
    walk(value.children, visit, seen)
    return
  }
  for (const child of Object.values(value)) walk(child, visit, seen)
}

function collect(tree, predicate) {
  const out = []
  walk(tree, node => { if (predicate(node)) out.push(node) })
  return out
}

function nodesOf(tree, type) {
  return collect(tree, node => node.type === type)
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node !== null && typeof node === 'object') return textOf(node.children)
  return ''
}

function findSetting(tree, key) {
  return collect(tree, node => node.props?.['data-manual-brake-setting'] === key)[0]
}

function dockState(overrides = {}) {
  return {
    calls: [],
    busyKeys: {},
    viewKeys: {},
    optionKeys: {},
    stopOptions: {},
    intentMenuKey: null,
    details: {},
    detailLoading: {},
    detailErrors: {},
    feedback: null,
    feedbackTone: 'error',
    requests: [],
    modelBusyId: null,
    ...overrides,
  }
}

function dockHooks(overrides = {}) {
  const state = dockState(overrides)
  return [
    state.calls, state.busyKeys, state.viewKeys, state.optionKeys, state.stopOptions,
    state.intentMenuKey, state.details, state.detailLoading, state.detailErrors,
    state.feedback, state.feedbackTone, state.requests, state.modelBusyId,
  ]
}

const call = {
  sessionId: 'session-one',
  callId: 'call_1',
  rootCallId: 'call_1',
  nested: false,
  toolName: 'pwsh',
  title: 'echo hi',
  stopping: false,
}
const CALL_KEY = 'session-one\u0000call_1'

async function flush() {
  await new Promise(resolve => setImmediate(resolve))
}

test('client registers the supported DOM-free dock with complete localized option strings', () => {
  const client = createClient()
  assert.equal(client.definition.id, 'dsh-brake')
  assert.deepEqual(Array.from(client.exported.inject), ['slots', 'locale'])
  assert.equal(client.registration.options.name, 'conversation.input.dock')
  assert.equal(client.registration.options.id, 'manual-brake.active-calls')
  assert.equal(client.registration.options.order, 40)
  assert.equal(typeof client.registration.renderer, 'function')
  assert.deepEqual(Object.keys(client.dictionaries), LOCALES)

  const baseline = [...Object.keys(client.dictionaries.en)].sort()
  for (const key of NEW_KEYS) assert.ok(baseline.includes(key), 'missing new locale key ' + key)
  for (const locale of LOCALES) {
    const strings = client.dictionaries[locale]
    assert.deepEqual(Object.keys(strings).sort(), baseline, 'key mismatch in ' + locale)
    for (const [key, value] of Object.entries(strings)) {
      assert.equal(typeof value, 'string', locale + ':' + key + ' must be a string')
      assert.ok(value.trim().length > 0, locale + ':' + key + ' must not be empty')
    }
  }
  assert.ok(client.dictionaries.zh['options.show'].length > 0)
  assert.ok(client.dictionaries.zh['toast.alreadyCancelling'].length > 0)
  assert.ok(client.dictionaries.ja['code.copied'].length > 0)
})

test('client registers a compact Plugins-page config card built from native primitives', () => {
  const mock = mockConfigForms({
    showCallIds: 'show',
    modelIdleSeconds: '30',
    liveOutput: 'show',
    liveOutputChars: '8192',
  })
  const client = createClient({ configForms: mock.configForms })
  assert.deepEqual(mock.requested, ['manual-brake'])
  assert.deepEqual(mock.servedWith, ['manual-brake'])
  assert.ok(client.slotInjectNames.includes('plugins.bundle.config'))
  assert.equal(client.configRegistration.options.name, 'plugins.bundle.config')
  assert.equal(client.configRegistration.options.key, 'dsh-brake')
  assert.equal(client.configRegistration.options.locale, 'manualBrake')
  assert.equal(client.configRegistration.options.inject, undefined)
  assert.equal(client.configEffectCleanups.length, 1)

  const t = translate(client.dictionaries, 'en')
  client.hookState.values = []
  const panel = client.configRegistration.renderer({ t })
  const serialized = JSON.stringify(panel)
  assert.ok(serialized.includes('"data-manual-brake-config":""'))
  assert.ok(serialized.includes('Show call IDs in tool rows'))
  assert.ok(serialized.includes('Changes save automatically and apply to the dock immediately.'))
  const styleNodes = nodesOf(panel, 'style')
  assert.equal(styleNodes.length, 1)
  assert.ok(textOf(styleNodes[0]).includes('.dsh-mb-config{'))
  const configRoot = collect(panel, node => node.props?.['data-manual-brake-config'] === '')[0]
  assert.ok(configRoot)
  assert.equal(configRoot.props.className, 'dsh-mb-config')

  const groups = collect(panel, node => node.props?.className === 'dsh-mb-config-group')
  assert.equal(groups.length, 3)
  assert.deepEqual(groups.map(group => group.props.role), ['group', 'group', 'group'])
  assert.deepEqual(groups.map(group => group.props['aria-label']), [
    'Tool calls', 'Model requests', 'Live output',
  ])
  assert.deepEqual(groups.map(group => textOf(nodesOf(group, 'h3')[0])), [
    'Tool calls', 'Model requests', 'Live output',
  ])

  const switches = nodesOf(panel, client.primitives.Switch)
  assert.equal(switches.length, 2)
  const showSetting = findSetting(panel, 'showCallIds')
  assert.equal(showSetting.props.className, 'dsh-mb-config-row')
  const showLabel = nodesOf(showSetting, 'span').find(node => node.props.className === 'dsh-mb-config-label')
  assert.ok(showLabel)
  assert.equal(showLabel.props.id, 'dsh-mb-setting-showCallIds-label')
  assert.equal(textOf(showLabel), 'Show call IDs in tool rows')
  const showSwitch = nodesOf(showSetting, client.primitives.Switch)[0]
  assert.equal(showSwitch.props.checked, true)
  assert.equal(showSwitch.props.label, 'Show call IDs in tool rows')
  assert.equal(showSwitch.props.disabled, false)
  const liveSetting = findSetting(panel, 'liveOutput')
  const liveSwitch = nodesOf(liveSetting, client.primitives.Switch)[0]
  assert.equal(liveSwitch.props.checked, true)
  assert.equal(liveSwitch.props.label, 'Show live output for built-in shell calls')
  assert.equal(liveSwitch.props.disabled, false)

  const menus = nodesOf(panel, client.primitives.Menu)
  assert.equal(menus.length, 2)

  const idleSetting = findSetting(panel, 'modelIdleSeconds')
  const idleLabel = nodesOf(idleSetting, 'span').find(node => node.props.className === 'dsh-mb-config-label')
  assert.equal(idleLabel.props.id, 'dsh-mb-setting-modelIdleSeconds-label')
  assert.equal(textOf(idleLabel), 'Treat a main model request as stalled after')
  const idleTrigger = nodesOf(idleSetting, 'button')[0]
  assert.ok(idleTrigger)
  assert.equal(idleTrigger.props.type, 'button')
  assert.equal(idleTrigger.props.id, 'dsh-mb-setting-modelIdleSeconds')
  assert.equal(idleTrigger.props.className, 'dsh-mb-config-trigger')
  assert.equal(idleTrigger.props.disabled, false)
  assert.equal(idleTrigger.props['aria-haspopup'], 'menu')
  assert.equal(idleTrigger.props['aria-expanded'], false)
  assert.equal(idleTrigger.props['aria-labelledby'], 'dsh-mb-setting-modelIdleSeconds-label dsh-mb-setting-modelIdleSeconds-value')
  const idleValue = nodesOf(idleTrigger, 'span').find(node => node.props.className === 'dsh-mb-config-trigger-label')
  assert.equal(idleValue.props.id, 'dsh-mb-setting-modelIdleSeconds-value')
  assert.equal(textOf(idleValue), '30 seconds')
  const idleChevron = nodesOf(idleTrigger, client.primitives.IconChevronDownOutlineRegular)[0]
  assert.ok(idleChevron)
  assert.equal(idleChevron.props.size, 12)
  assert.equal(idleChevron.props.className, 'dsh-mb-config-chevron')
  const idleMenu = nodesOf(idleSetting, client.primitives.Menu)[0]
  assert.equal(idleMenu.props.className, 'dsh-mb-config-menu')
  assert.equal(idleMenu.props.open, false)
  assert.equal(idleMenu.props.selectedId, '30')
  assert.equal(idleMenu.props.portal, true)
  assert.equal(idleMenu.props.autoFocus, true)
  assert.equal(idleMenu.props.minWidthFromAnchor, true)
  assert.equal(idleMenu.props.anchor, idleTrigger)
  assert.deepEqual(Array.from(idleMenu.props.items, item => item.id), ['5', '10', '15', '30', '60'])
  assert.deepEqual(Array.from(idleMenu.props.items, item => item.label), [
    '5 seconds', '10 seconds', '15 seconds', '30 seconds', '60 seconds',
  ])

  const charsSetting = findSetting(panel, 'liveOutputChars')
  const charsTrigger = nodesOf(charsSetting, 'button')[0]
  assert.equal(charsTrigger.props.disabled, false)
  const charsValue = nodesOf(charsTrigger, 'span').find(node => node.props.className === 'dsh-mb-config-trigger-label')
  assert.equal(textOf(charsValue), '8192 characters')
  const charsMenu = nodesOf(charsSetting, client.primitives.Menu)[0]
  assert.equal(charsMenu.props.selectedId, '8192')
  assert.deepEqual(Array.from(charsMenu.props.items, item => item.id), ['8192', '16384', '32768', '65536'])
  assert.deepEqual(Array.from(charsMenu.props.items, item => item.label), [
    '8192 characters', '16384 characters', '32768 characters', '65536 characters',
  ])

  const footers = collect(panel, node => node.props?.className === 'dsh-mb-config-footer')
  assert.equal(footers.length, 1)
  assert.equal(textOf(footers[0]), 'Changes save automatically and apply to the dock immediately.')
  assert.equal(footers[0].props.role, 'status')
  assert.equal(footers[0].props['data-manual-brake-config-notice'], undefined)
})

test('config card saves switches and menu choices immediately and reports failures', async () => {
  const mock = mockConfigForms({
    showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
  })
  const client = createClient({ configForms: mock.configForms })
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = []
  const render = () => client.configRegistration.renderer({ t })
  const footerOf = tree => collect(tree, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dsh-mb-config-footer'))[0]
  const triggerOf = (tree, key) => nodesOf(findSetting(tree, key), 'button')[0]
  const menuOf = (tree, key) => nodesOf(findSetting(tree, key), client.primitives.Menu)[0]

  const initial = render()
  triggerOf(initial, 'modelIdleSeconds').props.onClick()
  const openTree = render()
  assert.equal(menuOf(openTree, 'modelIdleSeconds').props.open, true)
  assert.equal(triggerOf(openTree, 'modelIdleSeconds').props['aria-expanded'], true)
  menuOf(openTree, 'modelIdleSeconds').props.onClose()
  const closedTree = render()
  assert.equal(menuOf(closedTree, 'modelIdleSeconds').props.open, false)
  assert.equal(triggerOf(closedTree, 'modelIdleSeconds').props['aria-expanded'], false)
  assert.deepEqual(mock.writes, [])

  const showSwitch = nodesOf(findSetting(closedTree, 'showCallIds'), client.primitives.Switch)[0]
  showSwitch.props.onChange(false)
  const savingTree = render()
  assert.equal(textOf(footerOf(savingTree)), 'Saving…')
  assert.equal(footerOf(savingTree).props['data-manual-brake-config-notice'], undefined)
  assert.ok(nodesOf(savingTree, client.primitives.Switch).every(node => node.props.disabled === true))
  assert.ok(collect(savingTree, node => node.type === 'button').every(node => node.props.disabled === true))
  await flush()
  assert.deepEqual(mock.writes, [['showCallIds', 'hide']])
  assert.equal(mock.mutations.length, 0)
  const after = render()
  assert.equal(textOf(footerOf(after)), 'Preference saved.')
  assert.equal(footerOf(after).props.role, 'status')
  assert.equal(footerOf(after).props['data-manual-brake-config-notice'], 'ok')
  assert.equal(footerOf(after).props.className, 'dsh-mb-config-footer')
  assert.equal(nodesOf(findSetting(after, 'showCallIds'), client.primitives.Switch)[0].props.checked, false)
  assert.ok(nodesOf(after, client.primitives.Switch).every(node => node.props.disabled === false))

  triggerOf(after, 'modelIdleSeconds').props.onClick()
  const menuOpen = render()
  assert.equal(menuOf(menuOpen, 'modelIdleSeconds').props.open, true)
  menuOf(menuOpen, 'modelIdleSeconds').props.onSelect('60')
  const menuSaving = render()
  assert.equal(textOf(footerOf(menuSaving)), 'Saving…')
  assert.equal(menuOf(menuSaving, 'modelIdleSeconds').props.open, false)
  await flush()
  assert.deepEqual(mock.writes, [['showCallIds', 'hide'], ['modelIdleSeconds', '60']])
  const afterChoice = render()
  assert.equal(textOf(footerOf(afterChoice)), 'Preference saved.')
  assert.equal(menuOf(afterChoice, 'modelIdleSeconds').props.selectedId, '60')
  const chosenValue = nodesOf(triggerOf(afterChoice, 'modelIdleSeconds'), 'span')
    .find(node => node.props.className === 'dsh-mb-config-trigger-label')
  assert.equal(textOf(chosenValue), '60 seconds')
  menuOf(afterChoice, 'modelIdleSeconds').props.onSelect('7')
  assert.deepEqual(mock.writes, [['showCallIds', 'hide'], ['modelIdleSeconds', '60']])

  const liveSwitch = nodesOf(findSetting(afterChoice, 'liveOutput'), client.primitives.Switch)[0]
  liveSwitch.props.onChange(false)
  await flush()
  assert.deepEqual(mock.writes, [['showCallIds', 'hide'], ['modelIdleSeconds', '60'], ['liveOutput', 'hide']])
  const hiddenTree = render()
  assert.equal(triggerOf(hiddenTree, 'liveOutputChars').props.disabled, true)
  assert.equal(menuOf(hiddenTree, 'liveOutputChars').props.selectedId, '32768')
  nodesOf(findSetting(hiddenTree, 'liveOutput'), client.primitives.Switch)[0].props.onChange(true)
  await flush()
  const restoredTree = render()
  assert.equal(triggerOf(restoredTree, 'liveOutputChars').props.disabled, false)
  assert.deepEqual(mock.writes, [
    ['showCallIds', 'hide'], ['modelIdleSeconds', '60'], ['liveOutput', 'hide'], ['liveOutput', 'show'],
  ])

  for (const failure of [{ refuse: true }, { throwError: true }]) {
    const failedMock = mockConfigForms({
      showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
    }, failure)
    const failedClient = createClient({ configForms: failedMock.configForms })
    const failedT = translate(failedClient.dictionaries, 'en')
    failedClient.hookState.values = []
    const failedRender = () => failedClient.configRegistration.renderer({ t: failedT })
    const failedFooter = tree => collect(tree, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dsh-mb-config-footer'))[0]
    const failedInitial = failedRender()
    nodesOf(findSetting(failedInitial, 'showCallIds'), failedClient.primitives.Switch)[0].props.onChange(false)
    await flush()
    const failedAfter = failedRender()
    assert.equal(textOf(failedFooter(failedAfter)), 'Could not save this preference. Try again.')
    assert.equal(failedFooter(failedAfter).props.role, 'alert')
    assert.equal(failedFooter(failedAfter).props['data-manual-brake-config-notice'], 'error')
    assert.ok(failedFooter(failedAfter).props.className.includes('is-error'))
    const failedSwitch = nodesOf(findSetting(failedAfter, 'showCallIds'), failedClient.primitives.Switch)[0]
    assert.equal(failedSwitch.props.checked, true)
    assert.equal(failedSwitch.props.disabled, false)
    assert.deepEqual(failedMock.writes, [['showCallIds', 'hide']])
    const failedMenu = nodesOf(findSetting(failedAfter, 'modelIdleSeconds'), failedClient.primitives.Menu)[0]
    failedMenu.props.onSelect('60')
    await flush()
    const failedMenuAfter = failedRender()
    assert.equal(textOf(failedFooter(failedMenuAfter)), 'Could not save this preference. Try again.')
    assert.equal(failedFooter(failedMenuAfter).props.role, 'alert')
    assert.equal(nodesOf(findSetting(failedMenuAfter, 'modelIdleSeconds'), failedClient.primitives.Menu)[0].props.selectedId, '10')
    assert.deepEqual(failedMock.writes, [['showCallIds', 'hide'], ['modelIdleSeconds', '60']])
  }
})

test('config card reports loading and read-only states and disappears when unavailable', async () => {
  const loadingMock = mockConfigForms({}, { status: 'loading', writable: false })
  const loading = createClient({ configForms: loadingMock.configForms })
  loading.hookState.values = []
  const loadingT = translate(loading.dictionaries, 'en')
  const loadingTree = loading.configRegistration.renderer({ t: loadingT })
  const loadingNote = collect(loadingTree, node => node.props?.className === 'dsh-mb-config-note')[0]
  assert.ok(loadingNote)
  assert.equal(loadingNote.type, 'p')
  assert.equal(loadingNote.props.role, 'status')
  assert.equal(textOf(loadingNote), 'Loading preferences…')
  assert.equal(collect(loadingTree, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dsh-mb-config-footer')).length, 0)
  assert.ok(nodesOf(loadingTree, loading.primitives.Switch).every(node => node.props.disabled === true))
  assert.ok(collect(loadingTree, node => node.type === 'button').every(node => node.props.disabled === true))
  nodesOf(loadingTree, loading.primitives.Switch)[0].props.onChange(false)
  await flush()
  assert.deepEqual(loadingMock.writes, [])

  const readOnlyMock = mockConfigForms({
    showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
  }, { writable: false })
  const readOnly = createClient({ configForms: readOnlyMock.configForms })
  readOnly.hookState.values = []
  const readOnlyT = translate(readOnly.dictionaries, 'en')
  const readOnlyTree = readOnly.configRegistration.renderer({ t: readOnlyT })
  const readOnlyNote = collect(readOnlyTree, node => node.props?.className === 'dsh-mb-config-note')[0]
  assert.ok(readOnlyNote)
  assert.equal(readOnlyNote.props.role, 'status')
  assert.equal(textOf(readOnlyNote), 'These preferences are read-only in this environment.')
  assert.ok(nodesOf(readOnlyTree, readOnly.primitives.Switch).every(node => node.props.disabled === true))
  assert.ok(collect(readOnlyTree, node => node.type === 'button').every(node => node.props.disabled === true))
  const readOnlyMenu = nodesOf(readOnlyTree, readOnly.primitives.Menu)[0]
  readOnlyMenu.props.onSelect('60')
  await flush()
  assert.deepEqual(readOnlyMock.writes, [])
  const readOnlyFooter = collect(readOnlyTree, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dsh-mb-config-footer'))[0]
  assert.equal(textOf(readOnlyFooter), 'Changes save automatically and apply to the dock immediately.')
  assert.equal(readOnlyFooter.props['data-manual-brake-config-notice'], undefined)

  const unavailable = createClient({ configForms: mockConfigForms({}, { status: 'unavailable' }).configForms })
  assert.equal(unavailable.configRegistration.renderer({ t: translate(unavailable.dictionaries, 'en') }), null)
})

test('dock source applies live settings to call IDs, idle threshold, and live output', () => {
  assert.ok(source.includes("settings.showCallIds === 'show'"))
  assert.ok(source.includes('requests.filter(request => idleMsOf(request) >= modelIdleMs)'))
  assert.ok(source.includes("typeof request.observedAt === 'number'"))
  assert.ok(source.includes("settings.liveOutput === 'show'"))
  assert.ok(source.includes("const live = settings.liveOutput === 'show'"))
  assert.ok(source.includes('showLiveOutput'))
  assert.ok(source.includes('useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot)'))
  assert.ok(source.includes('form.set(key, value)'))
  assert.ok(source.includes("child.slots.inject('plugins.bundle.config'"))
  assert.ok(source.includes('configForms.whileServed([SETTINGS_NS]'))
  assert.ok(source.includes("EVENTS_URL = BASE + '/events'"))
  assert.ok(source.includes("DETAIL_EVENTS_URL = BASE + '/detail-events'"))
  assert.ok(source.includes('RECONNECT_MIN_MS = 1000'))
  assert.ok(source.includes('RECONNECT_MAX_MS = 15000'))
  assert.ok(source.includes('FEEDBACK_MS = 4200'))
  assert.ok(source.includes('REQUEST_TIMEOUT_MS = 10000'))
  assert.ok(source.includes('MODEL_IDLE_MS = 10000'))
  for (const retired of ['POLL_MS', 'DETAIL_REFRESH_MS', 'setInterval', 'getActiveStatus', 'getCallDetail', "'/status'", "'/detail'"]) {
    assert.equal(source.includes(retired), false, 'polling-era token must be gone: ' + retired)
  }
})

test('dock stays rendered with a localized idle note when nothing is active', () => {
  const client = createClient()
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = []
  const tree = client.registration.renderer({ sessionId: 'session-one', t })
  assert.ok(tree !== null && typeof tree === 'object')
  const dock = collect(tree, node => node.props?.['data-manual-brake-dock'] === '')[0]
  assert.ok(dock)
  assert.equal(dock.props.role, 'group')
  assert.equal(dock.props['aria-label'], 'Running tool calls')
  assert.equal(dock.props['data-manual-brake-dock'], '')
  assert.equal(dock.props.className, 'dsh-mb-dock')
  const styleNodes = collect(tree, node => node.type === 'style')
  assert.equal(styleNodes.length, 1)
  assert.ok(textOf(styleNodes[0]).includes('.dsh-mb-dock{'))
  const serialized = JSON.stringify(tree)
  assert.ok(serialized.includes('"data-manual-brake-idle":""'))
  assert.ok(serialized.includes(client.dictionaries.en['dock.idle']))
  assert.equal(serialized.includes('"data-manual-brake-model"'), false)
  assert.equal(serialized.includes('"data-manual-brake-call"'), false)
  assert.equal(serialized.includes('"data-manual-brake-state"'), false)
  const head = collect(tree, node => node.props?.className === 'dsh-mb-head')[0]
  assert.ok(head)
  const headIcon = nodesOf(head, client.primitives.IconStopFillRegular)[0]
  assert.ok(headIcon)
  assert.equal(headIcon.props.size, 16)
  const headIconWrap = collect(head, node => node.props?.className === 'dsh-mb-head-icon')[0]
  assert.ok(headIconWrap)
  assert.equal(headIconWrap.props['aria-hidden'], 'true')
  assert.equal(headIconWrap.children.length, 1)
  const empty = collect(tree, node => node.props?.['data-manual-brake-idle'] === '')[0]
  assert.ok(empty)
  assert.equal(empty.props.className, 'dsh-mb-empty')
  assert.equal(nodesOf(empty, 'span').length, 1)
  assert.equal(textOf(empty), client.dictionaries.en['dock.idle'])
  assert.ok(empty.children.every(child => child?.type === 'span'), 'idle state is plain text without a status dot')
  assert.equal(nodesOf(tree, client.primitives.Tag).length, 0)
  assert.equal(source.includes('if (calls.length === 0 && stalledRequests.length === 0 && feedback === null) return null'), false)
})

test('dock renders running calls and model requests with shared primitives and stable markers', () => {
  const client = createClient()
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = dockHooks({ calls: [call] })
  const tree = client.registration.renderer({ sessionId: 'session-one', t })
  const entry = collect(tree, node => node.props?.['data-manual-brake-call'] === 'call_1')[0]
  assert.ok(entry)
  assert.equal(entry.props['data-manual-brake-nested'], undefined)
  const row = nodesOf(entry, client.primitives.DisclosureRow)[0]
  assert.ok(row)
  assert.equal(row.props.title, 'pwsh')
  assert.equal(row.props.open, false)
  assert.equal(row.props.expandable, false)
  assert.equal(row.props.keepContentWhenOpen, true)
  assert.equal(row.props.running, false)
  assert.equal(row.props.icon.type, client.primitives.IconTerminalOutlineRegular)
  const collapsed = JSON.stringify(row.props.collapsedContent)
  assert.ok(collapsed.includes('echo hi'))
  assert.ok(collapsed.includes('#call_1'))
  const buttons = nodesOf(row, client.primitives.Button)
  assert.equal(buttons.length, 3)
  const view = buttons.find(node => node.props['data-manual-brake-view'] === 'code')
  assert.ok(view)
  assert.equal(view.props.variant, 'ghost')
  assert.equal(view.props.size, 'sm')
  assert.equal(view.props['aria-expanded'], 'false')
  assert.equal(view.props.title, 'View code')
  assert.equal(view.props['aria-label'], 'View code: pwsh [call_1]')
  assert.equal(view.props.icon.type, client.primitives.IconCodeOutlineRegular)
  assert.equal(textOf(view), 'View code')
  const options = buttons.find(node => node.props['data-manual-brake-options'] !== undefined)
  assert.ok(options)
  assert.equal(options.props['data-manual-brake-options'], 'closed')
  assert.equal(options.props['aria-expanded'], 'false')
  assert.equal(options.props.title, 'Options')
  assert.equal(options.props['aria-label'], 'Options: pwsh [call_1]')
  assert.equal(options.props.icon.type, client.primitives.IconSlidersTwoOutlineRegular)
  assert.equal(textOf(options), 'Options')
  const end = buttons.find(node => node.props['data-manual-brake-state'] !== undefined)
  assert.ok(end)
  assert.equal(end.props['data-manual-brake-state'], 'ready')
  assert.equal(end.props.variant, 'outline')
  assert.equal(end.props.size, 'sm')
  assert.equal(end.props.disabled, false)
  assert.equal(end.props['aria-busy'], undefined)
  assert.equal(end.props.title, 'End this tool call immediately and notify the agent · pwsh · call_1 · echo hi')
  assert.equal(end.props['aria-label'], 'End tool call: pwsh [call_1] — echo hi')
  assert.equal(end.props.icon.type, client.primitives.IconStopFillRegular)
  assert.equal(textOf(end), 'End')
  assert.equal(view.props.className, 'dsh-mb-row-action')
  assert.equal(options.props.className, 'dsh-mb-row-action')
  assert.equal(end.props.className, 'dsh-mb-row-action')
  const head = collect(tree, node => node.props?.className === 'dsh-mb-head')[0]
  assert.ok(head)
  assert.equal(nodesOf(head, client.primitives.IconStopFillRegular).length, 1)
  const count = collect(head, node => node.props?.className === 'dsh-mb-count')[0]
  assert.ok(count)
  assert.equal(count.type, 'span')
  assert.equal(textOf(count), '1 running')
  assert.equal(nodesOf(tree, client.primitives.Tag).length, 0)

  const nestedCall = { ...call, callId: 'call_2', rootCallId: 'call_1', nested: true, toolName: '', title: '' }
  client.hookState.values = dockHooks({ calls: [nestedCall] })
  const nestedTree = client.registration.renderer({ sessionId: 'session-one', t })
  const nestedEntry = collect(nestedTree, node => node.props?.['data-manual-brake-call'] === 'call_2')[0]
  assert.ok(nestedEntry)
  assert.equal(nestedEntry.props['data-manual-brake-nested'], 'true')
  const nestedRow = nodesOf(nestedEntry, client.primitives.DisclosureRow)[0]
  assert.equal(nestedRow.props.title, 'call_2')
  const nestedTags = nodesOf(nestedRow, client.primitives.Tag)
  assert.equal(nestedTags.length, 1)
  assert.equal(nestedTags[0].props.tone, 'neutral')
  assert.equal(textOf(nestedTags[0]), 'Nested')
  const nestedEnd = nodesOf(nestedRow, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'ready')
  assert.equal(nestedEnd.props['aria-label'], 'End nested tool call: call_2 [call_2]')

  const hiddenMock = mockConfigForms({
    showCallIds: 'hide', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
  })
  const hiddenClient = createClient({ configForms: hiddenMock.configForms })
  hiddenClient.hookState.values = dockHooks({ calls: [call] })
  const hiddenTree = hiddenClient.registration.renderer({ sessionId: 'session-one', t: translate(hiddenClient.dictionaries, 'en') })
  assert.equal(JSON.stringify(hiddenTree).includes('#call_1'), false)
  assert.ok(JSON.stringify(hiddenTree).includes('[call_1]'))

  const request = { id: 'req_1', sessionId: 'session-one', provider: 'acme', model: 'm1', idleMs: 12000 }
  client.hookState.values = dockHooks({ requests: [request] })
  const modelTree = client.registration.renderer({ sessionId: 'session-one', t })
  const modelDock = collect(modelTree, node => node.props?.['data-manual-brake-dock'] === '')[0]
  assert.ok(modelDock)
  assert.equal(modelDock.props['aria-label'], 'Stalled model request')
  const modelEntry = collect(modelTree, node => node.props?.['data-manual-brake-model'] === 'req_1')[0]
  assert.ok(modelEntry)
  assert.equal(modelEntry.props['data-manual-brake-idle'], '12')
  const modelRow = nodesOf(modelEntry, client.primitives.DisclosureRow)[0]
  assert.equal(modelRow.props.title, 'Model request')
  assert.equal(modelRow.props.icon.type, client.primitives.IconWarningOutlineRegular)
  const modelTags = nodesOf(modelRow, client.primitives.Tag)
  assert.equal(modelTags.length, 1)
  assert.equal(modelTags[0].props.tone, 'warning')
  assert.equal(textOf(modelTags[0]), '12s silent')
  const retry = nodesOf(modelRow, client.primitives.Button)[0]
  assert.equal(retry.props['data-manual-brake-model-state'], 'ready')
  assert.equal(retry.props.variant, 'outline')
  assert.equal(retry.props.size, 'sm')
  assert.equal(retry.props.icon.type, client.primitives.IconRefreshOutlineRegular)
  assert.equal(textOf(retry), 'End & retry')
  assert.equal(retry.props.className, 'dsh-mb-row-action')
  assert.equal(retry.props['aria-label'], 'End stalled model request and ask the agent to retry: acme / m1 · 12s silent')
  const modelHead = collect(modelTree, node => node.props?.className === 'dsh-mb-head')[0]
  assert.ok(modelHead)
  assert.equal(nodesOf(modelHead, client.primitives.IconStopFillRegular).length, 1)
  assert.equal(nodesOf(modelHead, client.primitives.Tag).length, 0)

  client.hookState.values = dockHooks({ requests: [request], modelBusyId: 'req_1' })
  const retryingTree = client.registration.renderer({ sessionId: 'session-one', t })
  const busyRetry = nodesOf(retryingTree, client.primitives.Button).find(node => node.props['data-manual-brake-model-state'] === 'retrying')
  assert.ok(busyRetry)
  assert.equal(busyRetry.props.disabled, true)
  assert.equal(busyRetry.props['aria-busy'], 'true')
  assert.equal(textOf(busyRetry), 'Retrying…')

  const slowMock = mockConfigForms({
    showCallIds: 'show', modelIdleSeconds: '30', liveOutput: 'show', liveOutputChars: '32768',
  })
  const slowClient = createClient({ configForms: slowMock.configForms })
  const slowT = translate(slowClient.dictionaries, 'en')
  slowClient.hookState.values = dockHooks({ requests: [request] })
  const slowTree = slowClient.registration.renderer({ sessionId: 'session-one', t: slowT })
  assert.equal(collect(slowTree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  assert.ok(JSON.stringify(slowTree).includes('"data-manual-brake-idle":""'))
  slowClient.hookState.values = dockHooks({ requests: [{ ...request, idleMs: 30000 }] })
  const slowEnoughTree = slowClient.registration.renderer({ sessionId: 'session-one', t: slowT })
  const slowEntry = collect(slowEnoughTree, node => node.props?.['data-manual-brake-model'] === 'req_1')[0]
  assert.equal(slowEntry.props['data-manual-brake-idle'], '30')
})

test('dock options edit intent and note through shared controls and send them with End', async () => {
  const client = createClient({
    fetch: async (url) => {
      if (url.endsWith('/stop')) return { ok: true, json: async () => ({ ok: true }) }
      throw new Error('unexpected fetch ' + url)
    },
  })
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = dockHooks({ calls: [call], optionKeys: { [CALL_KEY]: true } })
  let tree = client.registration.renderer({ sessionId: 'session-one', t })
  let options = collect(tree, node => node.props?.['data-manual-brake-stop-options'] === '')[0]
  assert.ok(options)
  const menu = nodesOf(options, client.primitives.Menu)[0]
  assert.ok(menu)
  assert.equal(menu.props.open, false)
  assert.equal(menu.props.selectedId, 'stop')
  assert.equal(menu.props.portal, true)
  assert.equal(menu.props.autoFocus, true)
  assert.equal(menu.props.minWidthFromAnchor, true)
  assert.deepEqual(Array.from(menu.props.items, item => item.id), ['stop', 'stop-and-retry', 'do-not-retry'])
  assert.deepEqual(Array.from(menu.props.items, item => item.label), [
    'Nothing specific (default)', 'Retry this call', 'Do not retry this call',
  ])
  const trigger = nodesOf(menu, client.primitives.Button)[0]
  assert.equal(trigger.props['aria-haspopup'], 'menu')
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(trigger.props['data-manual-brake-intent'], 'stop')
  assert.ok(textOf(trigger).includes('Nothing specific (default)'))
  const noteInput = nodesOf(options, client.primitives.Input)[0]
  assert.equal(noteInput.props.type, 'text')
  assert.equal(noteInput.props.value, '')
  assert.equal(noteInput.props.maxLength, 280)
  assert.equal(noteInput.props.disabled, false)
  assert.equal(noteInput.props['data-manual-brake-note'], '')
  assert.equal(noteInput.props['aria-label'], 'Note for the agent (optional)')
  assert.equal(noteInput.props.placeholder, 'Optional reason or context, sent as a quoted note')
  assert.ok(JSON.stringify(options).includes('Applies when you press End for this call.'))

  trigger.props.onClick()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  options = collect(tree, node => node.props?.['data-manual-brake-stop-options'] === '')[0]
  const openedMenu = nodesOf(options, client.primitives.Menu)[0]
  assert.equal(openedMenu.props.open, true)
  assert.equal(nodesOf(openedMenu, client.primitives.Button)[0].props['aria-expanded'], true)

  openedMenu.props.onSelect('stop-and-retry')
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  options = collect(tree, node => node.props?.['data-manual-brake-stop-options'] === '')[0]
  const selectedMenu = nodesOf(options, client.primitives.Menu)[0]
  assert.equal(selectedMenu.props.open, false)
  assert.equal(selectedMenu.props.selectedId, 'stop-and-retry')
  const selectedTrigger = nodesOf(selectedMenu, client.primitives.Button)[0]
  assert.equal(selectedTrigger.props['data-manual-brake-intent'], 'stop-and-retry')
  assert.ok(textOf(selectedTrigger).includes('Retry this call'))

  nodesOf(options, client.primitives.Input)[0].props.onChange({ target: { value: 'please retry' } })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  options = collect(tree, node => node.props?.['data-manual-brake-stop-options'] === '')[0]
  assert.equal(nodesOf(options, client.primitives.Input)[0].props.value, 'please retry')

  const endButton = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'ready')
  assert.ok(endButton)
  endButton.props.onClick()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  const busyEnd = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'stopping')
  assert.ok(busyEnd)
  assert.equal(busyEnd.props.disabled, true)
  assert.equal(busyEnd.props['aria-busy'], 'true')
  assert.equal(textOf(busyEnd), 'Stopping…')
  await flush()
  const stopRequest = client.requests.filter(req => req.url.endsWith('/stop')).at(-1)
  assert.ok(stopRequest)
  assert.equal(stopRequest.init.method, 'POST')
  assert.deepEqual(JSON.parse(stopRequest.init.body), {
    sessionId: 'session-one', callId: 'call_1', intent: 'stop-and-retry', note: 'please retry',
  })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  assert.equal(collect(tree, node => node.props?.['data-manual-brake-stop-options'] === '').length, 0)
  const entryAfter = collect(tree, node => node.props?.['data-manual-brake-call'] === 'call_1')[0]
  assert.ok(entryAfter)
  const rowAfter = nodesOf(entryAfter, client.primitives.DisclosureRow)[0]
  assert.equal(rowAfter.props.running, true)
  const endAfter = nodesOf(rowAfter, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'stopping')
  assert.ok(endAfter)
  assert.equal(endAfter.props.disabled, true)
})

test('dock End posts default options only when untouched and reports conflicts', async () => {
  let mode = 'ok'
  const client = createClient({
    fetch: async (url) => {
      if (!url.endsWith('/stop')) throw new Error('unexpected fetch ' + url)
      if (mode === 'not_running') return { ok: true, json: async () => ({ ok: false, error: 'not_running', message: 'gone' }) }
      if (mode === 'already') return { ok: true, json: async () => ({ ok: false, error: 'already_cancelling', message: 'busy' }) }
      return { ok: true, json: async () => ({ ok: true }) }
    },
  })
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = dockHooks({ calls: [call] })
  let tree = client.registration.renderer({ sessionId: 'session-one', t })
  let end = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'ready')
  end.props.onClick()
  await flush()
  const stopRequest = client.requests.filter(req => req.url.endsWith('/stop')).at(-1)
  assert.deepEqual(Object.keys(JSON.parse(stopRequest.init.body)).sort(), ['callId', 'sessionId'])

  mode = 'already'
  client.hookState.values = dockHooks({ calls: [call] })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  end = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'ready')
  end.props.onClick()
  await flush()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  let feedback = collect(tree, node => node.props?.['data-manual-brake-feedback'] === 'error')[0]
  assert.ok(feedback)
  assert.equal(feedback.props['aria-live'], 'assertive')
  const notice = nodesOf(feedback, client.primitives.FailureNotice)[0]
  assert.equal(notice.props.message, 'This tool call is already being cancelled.')
  assert.equal(notice.props.role, 'alert')
  assert.ok(collect(tree, node => node.props?.['data-manual-brake-call'] === 'call_1').length === 1)

  mode = 'not_running'
  client.hookState.values = dockHooks({ calls: [call] })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  end = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-state'] === 'ready')
  end.props.onClick()
  await flush()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  assert.equal(collect(tree, node => node.props?.['data-manual-brake-call'] !== undefined).length, 0)
  feedback = collect(tree, node => node.props?.['data-manual-brake-feedback'] === 'error')[0]
  assert.ok(feedback)
  assert.equal(nodesOf(feedback, client.primitives.FailureNotice)[0].props.message, 'This tool call is no longer running.')
})

function sseFrame(event, data) {
  return 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'
}

function sseResponse(frames, keepOpen = false) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      if (!keepOpen) controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
  })
}

test('dock View code loads call detail from a pushed stream and reports failures', async () => {
  let mode = 'ok'
  const client = createClient({
    fetch: async (url) => {
      if (!url.includes('/detail-events')) throw new Error('unexpected fetch ' + url)
      if (mode === 'fail') {
        return new Response(JSON.stringify({ ok: false, error: 'not_running', message: 'gone' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        })
      }
      return sseResponse([sseFrame('detail', {
        ok: true,
        code: 'console.log(1)',
        truncated: false,
        output: { available: true, text: 'hello', truncated: false },
      })], true)
    },
  })
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = dockHooks({ calls: [call] })
  let tree = client.registration.renderer({ sessionId: 'session-one', t })
  let view = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-view'] === 'code')
  assert.ok(view)
  view.props.onClick()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  let detail = collect(tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  assert.ok(detail)
  assert.ok(JSON.stringify(detail).includes('Loading call input…'))
  await flush()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  detail = collect(tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  assert.ok(detail)
  const blocks = nodesOf(detail, client.primitives.CodeBlock)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].props.code, 'console.log(1)')
  assert.equal(blocks[0].props.copyLabel, 'Copy')
  assert.equal(blocks[0].props.copiedLabel, 'Copied')
  assert.equal(blocks[1].props.code, 'hello')
  assert.ok(JSON.stringify(detail).includes('Call code / input'))
  assert.ok(JSON.stringify(detail).includes('Live output'))
  const detailRequest = client.requests.filter(req => req.url.includes('/detail-events')).at(-1)
  assert.equal(detailRequest.init.method, 'GET')
  assert.equal(detailRequest.init.body, undefined)
  assert.equal(detailRequest.init.credentials, 'include')
  const detailUrl = new URL(detailRequest.url, 'http://local')
  assert.equal(detailUrl.pathname, '/api/local/dsh-brake/detail-events')
  assert.equal(detailUrl.searchParams.get('sessionId'), 'session-one')
  assert.equal(detailUrl.searchParams.get('callId'), 'call_1')

  mode = 'fail'
  client.hookState.values = dockHooks({ calls: [call] })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  view = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-view'] === 'code')
  view.props.onClick()
  await flush()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  detail = collect(tree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  const notice = nodesOf(detail, client.primitives.FailureNotice)[0]
  assert.ok(notice)
  assert.equal(notice.props.message, 'Could not load this call input (it may have finished).')
  assert.equal(notice.props.role, 'alert')
  assert.equal(nodesOf(detail, client.primitives.CodeBlock).length, 0)

  const hiddenMock = mockConfigForms({
    showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'hide', liveOutputChars: '32768',
  })
  const hiddenClient = createClient({ configForms: hiddenMock.configForms })
  hiddenClient.hookState.values = dockHooks({
    calls: [call],
    viewKeys: { [CALL_KEY]: true },
    details: {
      [CALL_KEY]: {
        code: 'console.log(1)', truncated: false,
        output: { available: true, text: 'hello', truncated: false },
      },
    },
  })
  const hiddenTree = hiddenClient.registration.renderer({
    sessionId: 'session-one', t: translate(hiddenClient.dictionaries, 'en'),
  })
  const hiddenDetail = collect(hiddenTree, node => node.props?.['data-manual-brake-detail'] === '')[0]
  assert.ok(hiddenDetail)
  assert.equal(nodesOf(hiddenDetail, hiddenClient.primitives.CodeBlock).length, 1)
  assert.equal(JSON.stringify(hiddenDetail).includes('Live output'), false)
})

test('dock model retry posts the stalled request and reports ok and failure feedback', async () => {
  const request = { id: 'req_1', sessionId: 'session-one', provider: 'acme', model: 'm1', idleMs: 12000 }
  let mode = 'ok'
  const client = createClient({
    fetch: async (url) => {
      if (!url.endsWith('/model-retry')) throw new Error('unexpected fetch ' + url)
      if (mode === 'not_running') return { ok: true, json: async () => ({ ok: false, error: 'not_running', message: 'gone' }) }
      return { ok: true, json: async () => ({ ok: true }) }
    },
  })
  const t = translate(client.dictionaries, 'en')
  client.hookState.values = dockHooks({ requests: [request] })
  let tree = client.registration.renderer({ sessionId: 'session-one', t })
  let retry = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-model-state'] === 'ready')
  assert.ok(retry)
  retry.props.onClick()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  const busyRetry = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-model-state'] === 'retrying')
  assert.ok(busyRetry)
  assert.equal(busyRetry.props.disabled, true)
  assert.equal(busyRetry.props['aria-busy'], 'true')
  assert.equal(textOf(busyRetry), 'Retrying…')
  await flush()
  const requestSent = client.requests.filter(entry => entry.url.endsWith('/model-retry')).at(-1)
  assert.equal(requestSent.init.method, 'POST')
  assert.deepEqual(JSON.parse(requestSent.init.body), { sessionId: 'session-one', requestId: 'req_1' })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  assert.equal(collect(tree, node => node.props?.['data-manual-brake-model'] !== undefined).length, 0)
  const feedback = collect(tree, node => node.props?.['data-manual-brake-feedback'] === 'ok')[0]
  assert.ok(feedback)
  assert.equal(feedback.props.role, 'status')
  assert.equal(feedback.props['aria-live'], 'polite')
  const tag = nodesOf(feedback, client.primitives.Tag)[0]
  assert.ok(tag)
  assert.equal(tag.props.tone, 'success')
  assert.equal(textOf(tag), 'Ended the stalled request. The Agent will retry from the existing history.')

  mode = 'not_running'
  client.hookState.values = dockHooks({ requests: [request] })
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  retry = nodesOf(tree, client.primitives.Button).find(node => node.props['data-manual-brake-model-state'] === 'ready')
  retry.props.onClick()
  await flush()
  tree = client.registration.renderer({ sessionId: 'session-one', t })
  const failure = collect(tree, node => node.props?.['data-manual-brake-feedback'] === 'error')[0]
  assert.ok(failure)
  assert.equal(nodesOf(failure, client.primitives.FailureNotice)[0].props.message, 'This model request is no longer running.')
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
  for (const token of banned) assert.equal(source.includes(token), false, 'unexpected DOM token: ' + token)
  for (const token of [
    "data-manual-brake-dock",
    "data-manual-brake-call",
    "data-manual-brake-model",
    "data-manual-brake-idle",
    "data-manual-brake-state",
    "data-manual-brake-view",
    "data-manual-brake-options",
    "data-manual-brake-stop-options",
    "data-manual-brake-intent",
    "data-manual-brake-note",
    "data-manual-brake-detail",
    "data-manual-brake-feedback",
    "data-manual-brake-config",
    "data-manual-brake-setting",
    "data-manual-brake-config-notice",
    "options.intent === 'stop-and-retry'",
    "options.intent === 'do-not-retry'",
    'maxLength: 280',
    "t('options.hide')",
    "t('toast.alreadyCancelling')",
    "t('dock.idle')",
    'stopToolCall(call.sessionId, call.callId, stopOptions[key]',
  ]) {
    assert.equal(source.includes(token), true, 'missing client UI token: ' + token)
  }
})

const ALLOWED_CLASSES = new Set([
  'dsh-mb-dock', 'dsh-mb-head', 'dsh-mb-head-icon', 'dsh-mb-title', 'dsh-mb-count',
  'dsh-mb-items', 'dsh-mb-entry', 'dsh-mb-row', 'dsh-mb-row-content', 'dsh-mb-row-layout',
  'dsh-mb-row-action',
  'dsh-mb-tool', 'dsh-mb-summary', 'dsh-mb-row-tag', 'dsh-mb-id', 'dsh-mb-empty',
  'dsh-mb-feedback', 'dsh-mb-detail', 'dsh-mb-options', 'dsh-mb-detail-label',
  'dsh-mb-option-label', 'dsh-mb-detail-note', 'dsh-mb-output', 'dsh-mb-intent-control',
  'dsh-mb-config', 'dsh-mb-config-group', 'dsh-mb-config-group-title', 'dsh-mb-config-row',
  'dsh-mb-config-label', 'dsh-mb-config-note', 'dsh-mb-config-footer',
  'dsh-mb-config-menu', 'dsh-mb-config-trigger', 'dsh-mb-config-trigger-label',
  'dsh-mb-config-chevron', 'is-error',
])

const ALLOWED_SELECTORS = new Set([
  '.dsh-mb-dock', '.dsh-mb-head', '.dsh-mb-head-icon', '.dsh-mb-title', '.dsh-mb-count',
  '.dsh-mb-items', '.dsh-mb-entry', '.dsh-mb-row', '.dsh-mb-row .dsh-mb-row-content',
  '.dsh-mb-row .dsh-mb-row-layout', '.dsh-mb-row .dsh-mb-row-action',
  '.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]',
  '.dsh-mb-row .dsh-mb-tool', '.dsh-mb-summary',
  '.dsh-mb-row-tag', '.dsh-mb-id', '.dsh-mb-empty', '.dsh-mb-feedback', '.dsh-mb-detail',
  '.dsh-mb-options', '.dsh-mb-detail-label', '.dsh-mb-option-label', '.dsh-mb-detail-note',
  '.dsh-mb-output', '.dsh-mb-options .dsh-mb-intent-control', '.dsh-mb-config',
  '.dsh-mb-config-group', '.dsh-mb-config-group+.dsh-mb-config-group',
  '.dsh-mb-config-group-title', '.dsh-mb-config-row', '.dsh-mb-config-label',
  '.dsh-mb-config-note', '.dsh-mb-config-footer', '.dsh-mb-config-footer.is-error',
  '.dsh-mb-config-menu', '.dsh-mb-config-trigger', '.dsh-mb-config-trigger:focus-visible',
  '.dsh-mb-config-trigger:disabled', '.dsh-mb-config-trigger-label', '.dsh-mb-config-chevron',
])

const BANNED_OLD_CONTROL_CLASSES = [
  'dsh-mb-config-switch', 'dsh-mb-config-select', 'dsh-mb-config-control',
  'dsh-mb-stop', 'dsh-mb-stop-icon', 'dsh-mb-view', 'dsh-mb-view-icon',
  'dsh-mb-select', 'dsh-mb-code', 'dsh-mb-note-input', 'dsh-mb-tag', 'dsh-mb-item',
]

test('client keeps primitive controls and only whitelisted scoped layout CSS with DSH tokens', () => {
  assert.ok(source.includes("require('@deepseek-ai/dsh-client-ui-primitives/client')"))
  for (const name of [
    'Button', 'CodeBlock', 'DisclosureRow', 'FailureNotice', 'IconChevronDownOutlineRegular',
    'IconCodeOutlineRegular', 'IconRefreshOutlineRegular', 'IconSlidersTwoOutlineRegular',
    'IconStopFillRegular', 'IconTerminalOutlineRegular', 'IconWarningOutlineRegular',
    'Input', 'Menu', 'Switch', 'Tag',
  ]) {
    assert.ok(source.includes(name), 'client uses the ' + name + ' primitive')
  }
  for (const retired of ['SettingsForm', 'SettingsFormModel', 'SettingsValueField', 'StateDot']) {
    assert.equal(source.includes(retired), false, 'v1 SettingsForm/StateDot usage is gone: ' + retired)
  }

  // Interactive visuals stay DSH primitives. The only raw button is the
  // compact Menu trigger in the settings card, styled with DSH tokens; no
  // native select/input, hand-drawn SVG icons, or inline style props return.
  for (const token of ["h('select'", "h('input'", "h('svg'", '<svg', 'native-select', '<select']) {
    assert.equal(source.includes(token), false, 'unexpected native or hand-drawn control: ' + token)
  }
  const rawButtons = source.match(/h\('button'/g) ?? []
  assert.equal(rawButtons.length, 1, 'only the compact settings dropdown trigger is a raw button')
  assert.ok(source.includes("className: 'dsh-mb-config-trigger'"), 'the raw button is the token-styled dropdown trigger')
  assert.ok(!/style\s*:/.test(source), 'no inline style props')
  assert.ok(!source.includes('StopIcon'))
  assert.ok(!source.includes('CodeIcon'))
  assert.ok(!source.includes('OptionsIcon'))
  assert.ok(source.includes("h('style'"), 'scoped style blocks are injected by the components')
  assert.ok(source.includes('const DOCK_CSS = ['))
  assert.ok(source.includes('const CONFIG_CSS = ['))

  // Collect the style blocks the two components render.
  const dockClient = createClient()
  const dockTree = dockClient.registration.renderer({
    sessionId: 'session-one', t: translate(dockClient.dictionaries, 'en'),
  })
  const dockStyles = collect(dockTree, node => node.type === 'style')
  assert.equal(dockStyles.length, 1)
  const dockCss = textOf(dockStyles[0])
  assert.ok(dockCss.includes('.dsh-mb-dock{'))

  const mock = mockConfigForms({
    showCallIds: 'show', modelIdleSeconds: '10', liveOutput: 'show', liveOutputChars: '32768',
  })
  const configClient = createClient({ configForms: mock.configForms })
  configClient.hookState.values = []
  const configTree = configClient.configRegistration.renderer({
    t: translate(configClient.dictionaries, 'en'),
  })
  const configStyles = collect(configTree, node => node.type === 'style')
  assert.equal(configStyles.length, 1)
  const configCss = textOf(configStyles[0])
  assert.ok(configCss.includes('.dsh-mb-config{'))
  const css = dockCss + configCss

  // Every flat rule is a scoped dsh-mb-* selector from the layout whitelist.
  // The single allowed at-rule is the shared settings-page responsive gap
  // override (row gap 24px -> 14px at <=520px).
  const mediaBlocks = []
  const mediaRe = /@media\s*\(([^)]+)\)\s*\{((?:[^{}]*\{[^{}]*\})*)\}/g
  let match
  while ((match = mediaRe.exec(css)) !== null) {
    mediaBlocks.push({ query: match[1].trim(), body: match[2].trim(), raw: match[0] })
  }
  assert.equal(mediaBlocks.length, 1, 'expected only the responsive row-gap override')
  assert.equal(mediaBlocks[0].query, 'max-width:520px')
  const mediaRules = []
  const mediaRuleRe = /([^{}]+)\{([^{}]*)\}/g
  while ((match = mediaRuleRe.exec(mediaBlocks[0].body)) !== null) {
    mediaRules.push({ selector: match[1].trim(), body: match[2].trim() })
  }
  assert.deepEqual(mediaRules, [{ selector: '.dsh-mb-config-row', body: 'gap:14px' }])
  const flatCss = css.replace(mediaBlocks[0].raw, '')
  assert.equal(flatCss.includes('@'), false, 'no other at-rules')

  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  while ((match = re.exec(flatCss)) !== null) rules.push({ selector: match[1].trim(), body: match[2].trim() })
  assert.equal(rules.length, 40, 'expected the dock (25) and config (15) layout rules')
  for (const rule of rules) {
    assert.ok(ALLOWED_SELECTORS.has(rule.selector), 'unexpected CSS selector: ' + rule.selector)
    assert.ok(rule.selector.startsWith('.dsh-mb-'), 'selector is scoped under dsh-mb: ' + rule.selector)
    for (const cls of rule.selector.match(/\.[a-z0-9-]+/g) ?? []) {
      assert.ok(ALLOWED_CLASSES.has(cls.slice(1)), 'selector uses a non-whitelisted class: ' + cls)
    }
  }
  assert.equal(new Set(rules.map(rule => rule.selector)).size, rules.length, 'no duplicate selectors')

  // No hardcoded colors; every var() is a DSH theme/composer token.
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'no hex colors')
  assert.ok(!/\brgba?\(|\bhsla?\(|color-mix\(/i.test(css), 'no literal color functions')
  assert.ok(!/\b(white|black|red|blue|green|transparent)\b(?!-)/i.test(css), 'no literal color keywords')
  const vars = [...css.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map(item => item[1])
  assert.ok(vars.length > 0)
  for (const variable of vars) {
    assert.ok(variable.startsWith('--dsh-') || variable.startsWith('--dsw-'), 'non-DSH variable: ' + variable)
  }
  for (const token of [
    '--dsh-composer-side-clearance', '--dsh-composer-card-max-width',
    '--dsh-composer-dock-inset', '--dsw-elevation-panel', '--dsw-specific-menu',
    '--dsw-radius-lg', '--dsw-radius-md', '--dsw-alias-bg-layer-1', '--dsw-alias-border-l4',
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
    '--dsw-alias-state-error-primary', '--dsw-alias-brand-primary',
  ]) {
    assert.ok(vars.includes(token), 'layout CSS uses ' + token)
  }

  // Old hand-drawn controls stay gone.
  for (const banned of BANNED_OLD_CONTROL_CLASSES) {
    assert.ok(!new RegExp('\\.' + banned + '(?![a-z0-9-])').test(css), 'old hand-drawn control class returned: ' + banned)
  }
  assert.ok(!css.includes('::after') && !css.includes('::before'), 'no hand-drawn pseudo-elements')

  // Layout primitives do not provide: dock card geometry, options/detail
  // wrappers, settings groups, and compact two-column rows with a trigger.
  const ruleOf = selector => rules.find(rule => rule.selector === selector)
  const dockRule = ruleOf('.dsh-mb-dock')
  assert.ok(dockRule)
  assert.ok(dockRule.body.includes('margin:0 auto'))
  assert.ok(dockRule.body.includes('padding:8px 12px'))
  assert.ok(dockRule.body.includes('border-radius:var(--dsw-radius-lg,12px)'))
  assert.ok(dockRule.body.includes('background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1))'))
  assert.ok(dockRule.body.includes('box-shadow:var(--dsw-elevation-panel)'))
  const headIconRule = ruleOf('.dsh-mb-head-icon')
  assert.ok(headIconRule)
  assert.ok(headIconRule.body.includes('width:16px') && headIconRule.body.includes('height:16px'))
  assert.ok(headIconRule.body.includes('color:var(--dsw-alias-state-error-primary)'))
  const emptyRule = ruleOf('.dsh-mb-empty')
  assert.ok(emptyRule)
  assert.ok(emptyRule.body.includes('padding:3px 4px'))
  assert.equal(emptyRule.body.includes('display:flex'), false, 'idle text is a plain block, not a flex status row')
  assert.ok(ruleOf('.dsh-mb-count'))
  const actionRule = ruleOf('.dsh-mb-row .dsh-mb-row-action')
  assert.ok(actionRule)
  assert.ok(actionRule.body.includes('flex:none'), 'row action buttons never shrink')
  assert.ok(actionRule.body.includes('white-space:nowrap'), 'row action labels stay on one line')
  // DisclosureRow gives its title row `flex: 0 1 auto` beside an accessory; filling
  // the header makes every row's action buttons sit on the same right edge.
  const headerRowRule = ruleOf('.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]')
  assert.ok(headerRowRule)
  assert.ok(headerRowRule.body.includes('flex:1 1 auto'), 'title row fills the header so accessories align right')
  assert.ok(headerRowRule.body.includes('min-width:0'), 'title row may shrink and ellipsize')
  const summaryRule = ruleOf('.dsh-mb-summary')
  assert.ok(summaryRule.body.includes('flex:1 1 0'))
  assert.ok(summaryRule.body.includes('min-width:0'))
  assert.ok(summaryRule.body.includes('overflow:hidden'))
  assert.ok(summaryRule.body.includes('text-overflow:ellipsis'))
  assert.ok(summaryRule.body.includes('white-space:nowrap'))
  const configRule = ruleOf('.dsh-mb-config')
  assert.ok(configRule)
  assert.ok(configRule.body.includes('width:100%'))
  assert.ok(configRule.body.includes('max-width:960px'))
  assert.ok(configRule.body.includes('padding:4px 0'))
  assert.ok(configRule.body.includes('color:var(--dsw-alias-label-primary)'))
  const groupRule = ruleOf('.dsh-mb-config-group')
  assert.ok(groupRule)
  assert.ok(groupRule.body.includes('display:flex'))
  assert.ok(groupRule.body.includes('flex-direction:column'))
  assert.ok(groupRule.body.includes('gap:10px'))
  const titleRule = ruleOf('.dsh-mb-config-group-title')
  assert.ok(titleRule.body.includes('margin:0'))
  assert.ok(titleRule.body.includes('font-size:16px'))
  assert.ok(titleRule.body.includes('font-weight:600'))
  assert.ok(titleRule.body.includes('line-height:24px'))
  assert.ok(titleRule.body.includes('letter-spacing:.01em'))
  const rowRule = ruleOf('.dsh-mb-config-row')
  assert.ok(rowRule)
  assert.ok(rowRule.body.includes('display:flex'))
  assert.ok(rowRule.body.includes('align-items:center'))
  assert.ok(rowRule.body.includes('justify-content:space-between'))
  assert.ok(rowRule.body.includes('gap:24px'))
  assert.ok(rowRule.body.includes('padding:10px 0'))
  const groupSeparatorRule = ruleOf('.dsh-mb-config-group+.dsh-mb-config-group')
  assert.ok(groupSeparatorRule.body.includes('margin-top:18px'))
  assert.ok(groupSeparatorRule.body.includes('padding-top:18px'))
  assert.ok(groupSeparatorRule.body.includes('border-top:1px solid var(--dsw-alias-border-l2)'))
  const labelRule = ruleOf('.dsh-mb-config-label')
  assert.ok(labelRule.body.includes('font-size:14px'))
  assert.ok(labelRule.body.includes('font-weight:400'))
  assert.ok(labelRule.body.includes('line-height:22px'))
  assert.ok(labelRule.body.includes('color:var(--dsw-alias-label-primary)'))
  const noteRule = ruleOf('.dsh-mb-config-note')
  assert.ok(noteRule.body.includes('color:var(--dsw-alias-label-tertiary)'))
  assert.ok(noteRule.body.includes('font-size:12px'))
  assert.ok(noteRule.body.includes('line-height:18px'))
  const footerRule = ruleOf('.dsh-mb-config-footer')
  assert.ok(footerRule.body.includes('margin-top:14px'))
  assert.ok(footerRule.body.includes('font-size:12px'))
  assert.ok(footerRule.body.includes('line-height:18px'))
  assert.ok(footerRule.body.includes('color:var(--dsw-alias-label-tertiary)'))
  assert.ok(ruleOf('.dsh-mb-config-footer.is-error').body.includes('color:var(--dsw-alias-state-error-primary)'))
  const menuRule = ruleOf('.dsh-mb-config-menu')
  assert.ok(menuRule.body.includes('min-width:140px'))
  assert.ok(menuRule.body.includes('max-width:55%'))
  const triggerRule = ruleOf('.dsh-mb-config-trigger')
  assert.ok(triggerRule)
  assert.ok(triggerRule.body.includes('height:32px'))
  assert.ok(triggerRule.body.includes('display:flex'))
  assert.ok(triggerRule.body.includes('justify-content:space-between'))
  assert.ok(triggerRule.body.includes('border-radius:var(--dsw-radius-md,10px)'))
  assert.ok(triggerRule.body.includes('background:var(--dsw-alias-bg-layer-1)'))
  assert.ok(triggerRule.body.includes('color:var(--dsw-alias-label-primary)'))
  assert.ok(triggerRule.body.includes('border:0.5px solid var(--dsw-alias-border-l4)'))
  assert.ok(triggerRule.body.includes('font-size:13px'))
  assert.ok(ruleOf('.dsh-mb-config-trigger:focus-visible').body.includes('outline:2px solid var(--dsw-alias-brand-primary)'))
  assert.ok(ruleOf('.dsh-mb-config-trigger:disabled').body.includes('opacity:.5'))
  assert.ok(ruleOf('.dsh-mb-config-trigger-label').body.includes('text-overflow:ellipsis'))
  assert.ok(ruleOf('.dsh-mb-config-chevron').body.includes('color:var(--dsw-alias-label-secondary)'))
  assert.ok(ruleOf('.dsh-mb-detail'))
  assert.ok(ruleOf('.dsh-mb-options'))
  assert.ok(ruleOf('.dsh-mb-output'))

  // Every class token the components put on nodes is whitelisted and scoped.
  const sourceClasses = new Set()
  for (const match of source.matchAll(/(?:className|titleClassName|contentClassName|contentLayoutClassName):\s*'([^']+)'/g)) {
    for (const token of match[1].split(/\s+/)) sourceClasses.add(token)
  }
  assert.ok(sourceClasses.size > 0)
  for (const token of sourceClasses) {
    assert.ok(token.startsWith('dsh-mb-'), 'non-scoped class in source: ' + token)
    assert.ok(ALLOWED_CLASSES.has(token), 'unexpected class in source: ' + token)
  }
  for (const token of ['dsh-mb-config-menu', 'dsh-mb-config-trigger', 'dsh-mb-config-trigger-label', 'dsh-mb-config-chevron']) {
    assert.ok(sourceClasses.has(token), 'source uses the token-styled dropdown class ' + token)
  }
})
