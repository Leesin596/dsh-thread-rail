import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const CLIENT_SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const testRequire = createRequire(import.meta.url)
const { JSDOM } = testRequire('jsdom')
const React = testRequire('react')
const { act } = React

let ReactDOM
let createRoot

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ITEMS = [
  { turn: 1, seq: 11, time: 1_700_000_010_000, prompt: 'alpha beta prompt', answer: 'first answer text', images: 1 },
  { turn: 2, seq: 12, time: 1_700_000_020_000, prompt: 'gamma prompt', answer: 'second answer delta', images: 0 },
  { turn: 3, seq: 13, time: 1_700_000_030_000, prompt: 'epsilon prompt', answer: 'third answer zeta', images: 0 },
]

function rect(left, top, right, bottom) {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON() {
      return { left, top, right, bottom, width: right - left, height: bottom - top }
    },
  }
}

async function settle(rounds = 2, ms = 30) {
  for (let i = 0; i < rounds; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms))
    })
  }
}

async function createHarness(options = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="zh-CN"><head><title>test</title></head><body>
    <div id="scroller" data-conversation-scroll>
      <div id="chatroot"><div id="flow" data-chat-flow></div></div>
      <div id="composer" data-composer-seat><div id="dock"></div></div>
    </div>
  </body></html>`, {
    url: 'http://127.0.0.1:61860/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const { window } = dom
  const { document } = window
  if (options.following === true) document.getElementById('chatroot').setAttribute('data-chat-following-tail', '')
  Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true })
  Object.defineProperty(window, 'innerWidth', { value: 1400, writable: true, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 900, writable: true, configurable: true })

  globalThis.window = window
  globalThis.document = document
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Node = window.Node
  globalThis.Event = window.Event
  globalThis.MouseEvent = window.MouseEvent
  globalThis.KeyboardEvent = window.KeyboardEvent
  globalThis.FocusEvent = window.FocusEvent
  globalThis.HTMLInputElement = window.HTMLInputElement

  // React DOM decides once, at module load, whether it can use `input`
  // events. Load it only after a document exists so it does not enter the
  // legacy IE polyfill branch.
  if (ReactDOM === undefined) {
    ReactDOM = testRequire('react-dom')
    createRoot = testRequire('react-dom/client').createRoot
  }

  const scroller = document.getElementById('scroller')
  const flow = document.getElementById('flow')
  const composer = document.getElementById('composer')
  const dock = document.getElementById('dock')
  const scrollbar = options.scrollbar ?? 0

  scroller.getBoundingClientRect = () => rect(100, 0, 900, 800)
  flow.getBoundingClientRect = () => rect(150, 0, 850, 600)
  composer.getBoundingClientRect = () => rect(100, 650, 900, 800)
  Object.defineProperty(scroller, 'offsetWidth', { configurable: true, value: 800 })
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 800 - scrollbar })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2400 })
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 800 })

  function addRow(turn, baseTop) {
    const row = document.createElement('div')
    row.setAttribute('data-chat-turn', String(turn))
    row.setAttribute('data-chat-flow-kind', 'user')
    row.getBoundingClientRect = () => {
      const top = baseTop - scroller.scrollTop
      return rect(200, top, 600, top + 48)
    }
    flow.appendChild(row)
    return row
  }
  for (const row of options.rows ?? []) addRow(row.turn, row.top)

  const calls = { loadThrough: [], loadOlder: [], binding: [] }
  let loadThroughImpl = async () => {}
  let loadOlderImpl = async () => {}
  const session = {
    getSnapshot() {
      return { loadingOlder: false, hasMore: true }
    },
    async loadThrough(seq) {
      calls.loadThrough.push(seq)
      await loadThroughImpl(seq)
    },
    async loadOlder() {
      calls.loadOlder.push(calls.loadOlder.length + 1)
      await loadOlderImpl()
    },
  }
  const sessionsService = {
    binding(sessionId) {
      calls.binding.push(sessionId)
      return { session }
    },
  }

  let loaded
  window.__ModuleLoader__ = {
    load(definition) {
      loaded = definition
    },
  }
  window.eval(CLIENT_SOURCE)
  assert.equal(loaded?.id, 'dsh-thread-rail')

  const plugin = loaded.factory((name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    throw new Error(`unexpected client require: ${name}`)
  })

  const registered = new Map()
  const slots = {
    inject(name, callback) {
      assert.equal(name, 'conversation.input.dock')
      callback()
    },
    register(meta, component) {
      registered.set(meta.id, { meta, component })
      return () => registered.delete(meta.id)
    },
  }
  plugin.apply({ slots, sessions: sessionsService })
  const registration = registered.get('thread-rail')
  assert.ok(registration)

  let projection = {
    threadRail: Object.prototype.hasOwnProperty.call(options, 'items') ? options.items : ITEMS,
    turnOutline: options.outline ?? [],
  }
  const projectionListeners = new Set()
  const subscribeProjection = (listener) => {
    projectionListeners.add(listener)
    return () => projectionListeners.delete(listener)
  }
  const useProjection = (key) => React.useSyncExternalStore(
    subscribeProjection,
    () => projection[key],
    () => projection[key],
  )

  const root = createRoot(dock)
  await act(async () => {
    root.render(React.createElement(registration.component, {
      sessionId: 'session-ui-1',
      useProjection,
      sessionsService,
    }))
  })
  await settle(3, 35)

  let mounted = true
  const harness = {
    window,
    document,
    scroller,
    flow,
    composer,
    calls,
    registration,
    plugin,
    sessionsService,
    addRow,
    setLoadThrough(impl) {
      loadThroughImpl = impl
    },
    setLoadOlder(impl) {
      loadOlderImpl = impl
    },
    async setItems(items) {
      projection = { ...projection, threadRail: items }
      await act(async () => {
        for (const listener of [...projectionListeners]) listener()
      })
      await settle(2, 35)
    },
    async setOutline(outline) {
      projection = { ...projection, turnOutline: outline }
      await act(async () => {
        for (const listener of [...projectionListeners]) listener()
      })
      await settle(2, 35)
    },
    settle,
    railRoot() {
      return document.querySelector('.dtr-root')
    },
    ticks() {
      return [...document.querySelectorAll('.dtr-tickBtn')]
    },
    activeTick() {
      return document.querySelector('.dtr-tickBtn[data-dtr-active="true"]')
    },
    async click(element) {
      await act(async () => {
        element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      })
    },
    async type(input, value) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      await act(async () => {
        setter.call(input, value)
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    },
    async press(target, key) {
      await act(async () => {
        target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    },
    async unmount() {
      if (!mounted) return
      mounted = false
      await act(async () => {
        root.unmount()
      })
    },
    async dispose() {
      await harness.unmount()
      window.close()
      delete globalThis.window
      delete globalThis.document
      delete globalThis.HTMLElement
      delete globalThis.Node
      delete globalThis.Event
      delete globalThis.MouseEvent
      delete globalThis.KeyboardEvent
      delete globalThis.FocusEvent
      delete globalThis.HTMLInputElement
    },
  }
  return harness
}

test('renders a fixed rail with active turn, preview, and native-hide class', async (t) => {
  const harness = await createHarness({
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  const root = harness.railRoot()
  assert.ok(root)
  assert.equal(root.style.left, '858px')
  assert.equal(root.style.top, '325px')
  assert.equal(harness.ticks().length, 3)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), true)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '2')

  const tickOne = harness.document.querySelector('.dtr-tickBtn[data-dtr-turn="1"]')
  await act(async () => {
    tickOne.focus()
  })
  await harness.settle()
  const preview = harness.document.querySelector('.dtr-preview')
  assert.ok(preview)
  assert.match(preview.textContent, /alpha beta prompt/)
  assert.match(preview.textContent, /first answer text/)
  assert.equal(harness.registration.meta.order, 40)
  assert.equal(harness.registration.meta.inject().sessionsService, harness.sessionsService)

  await act(async () => {
    tickOne.blur()
  })
  await harness.settle()
  assert.equal(harness.document.querySelector('.dtr-preview'), null)
})

test('rail and native-hide state appear when a second turn arrives and clean up on unmount', async (t) => {
  const harness = await createHarness({
    items: [],
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  assert.equal(harness.railRoot(), null)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), false)

  await harness.setItems(ITEMS)

  assert.ok(harness.railRoot())
  assert.equal(harness.ticks().length, 3)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), true)

  await harness.unmount()
  assert.equal(harness.document.querySelector('.dtr-root'), null)
  assert.equal(harness.document.querySelector('.dtr-preview'), null)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), false)
})

test('narrow gutter accounts for the native scrollbar and keeps the rail hidden', async (t) => {
  const harness = await createHarness({
    scrollbar: 12,
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  assert.equal(harness.railRoot(), null)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), false)
})

test('search palette filters prompts and answers and closes on Escape', async (t) => {
  const harness = await createHarness({
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  await harness.click(harness.document.querySelector('.dtr-searchBtn'))
  await harness.settle()
  const input = harness.document.querySelector('.dtr-input')
  assert.ok(input)
  assert.ok(harness.document.querySelector('.dtr-palette'))
  assert.equal(harness.document.activeElement, input)

  await harness.type(input, 'gamma')
  await harness.settle()
  let options = [...harness.document.querySelectorAll('.dtr-option')]
  assert.equal(options.length, 1)
  assert.match(options[0].textContent, /gamma prompt/)

  await harness.type(input, 'second answer')
  await harness.settle()
  options = [...harness.document.querySelectorAll('.dtr-option')]
  assert.equal(options.length, 1)
  assert.equal(options[0].getAttribute('data-dtr-option'), '0')
  assert.match(options[0].textContent, /second answer delta/)

  await harness.type(input, 'not in any turn')
  await harness.settle()
  assert.equal(harness.document.querySelectorAll('.dtr-option').length, 0)
  assert.match(harness.document.querySelector('.dtr-empty').textContent, /没有匹配的轮次/)

  await harness.press(input, 'Escape')
  await harness.settle()
  assert.equal(harness.document.querySelector('.dtr-palette'), null)
})

test('search Enter jumps, pins the clicked turn, and hand-off follows a user wheel', async (t) => {
  const harness = await createHarness({
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  await harness.click(harness.document.querySelector('.dtr-searchBtn'))
  await harness.settle()
  const input = harness.document.querySelector('.dtr-input')
  await harness.type(input, 'epsilon')
  await harness.settle()
  await harness.press(input, 'Enter')
  await harness.settle(5, 40)

  assert.equal(harness.document.querySelector('.dtr-palette'), null)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '3')
  assert.ok(harness.scroller.scrollTop > 200)
  assert.equal(harness.document.querySelector('.dtr-tickBtn[data-dtr-busy="true"]'), null)

  await harness.settle(8, 40)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '3')

  harness.scroller.scrollTop = 0
  await act(async () => {
    harness.scroller.dispatchEvent(new harness.window.Event('wheel', { bubbles: true }))
    harness.scroller.dispatchEvent(new harness.window.Event('scroll', { bubbles: true }))
  })
  await harness.settle(2, 35)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '2')
})

test('an unloaded turn is loaded through the session jump pager using its user-message seq', async (t) => {
  const harness = await createHarness({
    rows: [{ turn: 2, top: 100 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())
  harness.setLoadThrough(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    harness.addRow(1, 50)
  })

  await harness.click(harness.document.querySelector('.dtr-tickBtn[data-dtr-turn="1"]'))
  await harness.settle()
  assert.ok(harness.document.querySelector('.dtr-notice'))
  assert.match(harness.document.querySelector('.dtr-notice').textContent, /正在加载更早的历史/)
  assert.equal(harness.document.querySelector('.dtr-tickBtn[data-dtr-busy="true"]')?.getAttribute('data-dtr-turn'), '1')

  await harness.settle(5, 50)
  assert.deepEqual(harness.calls.loadThrough, [11])
  assert.equal(harness.calls.loadOlder.length, 0)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '1')
  assert.equal(harness.document.querySelector('.dtr-tickBtn[data-dtr-busy="true"]'), null)
})

test('fallback pages with loadOlder when no usable seq exists', async (t) => {
  const items = ITEMS.map((item, index) => index === 0 ? { ...item, seq: null } : item)
  const harness = await createHarness({
    items,
    rows: [{ turn: 2, top: 100 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())
  harness.setLoadOlder(async () => {
    harness.addRow(1, 50)
  })

  await harness.click(harness.document.querySelector('.dtr-tickBtn[data-dtr-turn="1"]'))
  await harness.settle(6, 50)

  assert.equal(harness.calls.loadThrough.length, 0)
  assert.equal(harness.calls.loadOlder.length, 1)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '1')
})

test('a conversation at the tail highlights the newest turn', async (t) => {
  const harness = await createHarness({
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }, { turn: 3, top: 400 }],
  })
  t.after(() => harness.dispose())

  harness.scroller.scrollTop = harness.scroller.scrollHeight - harness.scroller.clientHeight
  await act(async () => {
    harness.scroller.dispatchEvent(new harness.window.Event('scroll', { bubbles: true }))
  })
  await harness.settle(2, 35)
  assert.equal(harness.activeTick()?.getAttribute('data-dtr-turn'), '3')
})

test('falls back to the built-in turnOutline projection when threadRail is unavailable', async (t) => {
  const outline = [
    { turn: 1, seq: 21, prompt: 'outline one', response: 'outline answer one' },
    { turn: 2, seq: 22, prompt: 'outline two', response: 'outline answer two' },
  ]
  const harness = await createHarness({
    items: undefined,
    outline,
    rows: [{ turn: 1, top: 100 }, { turn: 2, top: 180 }],
  })
  t.after(() => harness.dispose())

  assert.ok(harness.railRoot())
  assert.equal(harness.ticks().length, 2)
  const tick = harness.document.querySelector('.dtr-tickBtn[data-dtr-turn="2"]')
  await act(async () => tick.focus())
  await harness.settle()
  assert.match(harness.document.querySelector('.dtr-preview').textContent, /outline two/)
})

test('a loaded threadRail projection is authoritative over extra outline turns', async (t) => {
  const outline = ITEMS.map((item) => ({
    turn: item.turn,
    seq: item.seq,
    prompt: item.prompt,
    response: item.answer,
  }))
  const harness = await createHarness({
    items: [ITEMS[0], ITEMS[2]],
    outline,
    rows: [{ turn: 1, top: 100 }, { turn: 3, top: 260 }],
  })
  t.after(() => harness.dispose())

  assert.ok(harness.railRoot())
  assert.deepEqual(
    harness.ticks().map((tick) => tick.getAttribute('data-dtr-turn')),
    ['1', '3'],
  )
})

test('a stale native outline is suppressed even while this rail is hidden', async (t) => {
  const outline = [
    { turn: 1, seq: 11, prompt: 'alpha', response: 'answer one' },
    { turn: 2, seq: 12, prompt: 'gamma', response: 'answer two' },
  ]
  const harness = await createHarness({
    items: [ITEMS[0]],
    outline,
    rows: [{ turn: 1, top: 100 }],
  })
  t.after(() => harness.dispose())

  assert.equal(harness.railRoot(), null)
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), true)

  await harness.setOutline([])
  assert.equal(harness.document.documentElement.classList.contains('dsh-thread-rail-hide-native'), false)
})
