import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

class Node {
  constructor() {
    this.childNodes = []
    this.parentNode = null
    this._listeners = []
  }

  appendChild(child) {
    if (child.parentNode !== null) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }

  contains(node) {
    if (node === this) return true
    let parent = node?.parentNode
    while (parent !== undefined && parent !== null) {
      if (parent === this) return true
      parent = parent.parentNode
    }
    return false
  }

  addEventListener(type, fn, options) {
    const capture = options === true || (options !== null && typeof options === 'object' && options.capture === true)
    this._listeners.push({ type, fn, capture })
  }

  removeEventListener(type, fn, options) {
    const capture = options === true || (options !== null && typeof options === 'object' && options.capture === true)
    const index = this._listeners.findIndex((listener) => listener.type === type && listener.fn === fn && listener.capture === capture)
    if (index >= 0) this._listeners.splice(index, 1)
  }
}

class Element extends Node {
  constructor(tag) {
    super()
    this.tagName = String(tag).toUpperCase()
    this.attrs = new Map()
    this.style = createStyle()
    this.hidden = false
    this.box = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
    this.text = ''
  }

  get id() { return this.attrs.get('id') ?? '' }
  set id(value) { this.attrs.set('id', String(value)) }

  get className() { return this.attrs.get('class') ?? '' }
  set className(value) { this.attrs.set('class', String(value)) }

  get textContent() { return this.text }
  set textContent(value) { this.text = String(value) }

  get children() {
    return this.childNodes.filter((node) => node instanceof Element)
  }

  get firstChild() { return this.childNodes[0] ?? null }

  get parentElement() {
    return this.parentNode instanceof Element ? this.parentNode : null
  }

  get isConnected() {
    return this.ownerDocument.contains(this)
  }

  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null }
  removeAttribute(name) { this.attrs.delete(name) }
  hasAttribute(name) { return this.attrs.has(name) }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.attrs.has(name) : Boolean(force)
    if (on) this.attrs.set(name, '')
    else this.attrs.delete(name)
    return on
  }

  matches(selector) {
    return selector.trim().split(/\s+/).length === 1 && matchSimple(this, selector.trim())
  }

  closest(selector) {
    let node = this
    while (node instanceof Element) {
      if (node.matches(selector)) return node
      node = node.parentElement
    }
    return null
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector) {
    return queryAll(this, selector)
  }

  getBoundingClientRect() {
    rectReads += 1
    const box = this.box
    return {
      top: box.top - shift,
      left: box.left,
      right: box.right,
      bottom: box.bottom - shift,
      width: box.width,
      height: box.height,
    }
  }

  get scrollHeight() { return 0 }
  get clientHeight() { return 0 }
  get scrollTop() { return 0 }
  set scrollTop(_value) {}
  get offsetWidth() { return 0 }
  get offsetHeight() { return 0 }
  get offsetTop() { return 0 }

  remove() {
    this.parentNode?.removeChild(this)
  }

  focus() {}
  blur() {}
}

class HTMLElement extends Element {}
class HTMLButtonElement extends HTMLElement {}
class SVGElement extends Element {}

class Document extends Node {
  constructor() {
    super()
    this.ownerDocument = this
    this.documentElement = new HTMLElement('html')
    this.documentElement.ownerDocument = this
    this.head = new HTMLElement('head')
    this.head.ownerDocument = this
    this.body = new HTMLElement('body')
    this.body.ownerDocument = this
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.activeElement = null
  }

  createElement(tag) {
    const name = String(tag).toLowerCase()
    const element = name === 'button' ? new HTMLButtonElement(name) : new HTMLElement(name)
    element.ownerDocument = this
    return element
  }

  createElementNS(_ns, tag) {
    const element = new SVGElement(tag)
    element.ownerDocument = this
    return element
  }

  getElementById(id) {
    let found = null
    walk(this, (element) => {
      if (found === null && element.id === id) found = element
    })
    return found
  }

  querySelector(selector) { return queryAll(this, selector)[0] ?? null }
  querySelectorAll(selector) { return queryAll(this, selector) }
}

function createStyle() {
  const values = new Map()
  return new Proxy(values, {
    get(target, prop) {
      if (prop === 'setProperty') return (name, value) => { target.set(String(name), String(value)) }
      if (prop === 'getPropertyValue') return (name) => target.get(String(name)) ?? ''
      if (prop === 'removeProperty') return (name) => { target.delete(String(name)) }
      if (typeof prop === 'symbol') return undefined
      return target.get(String(prop)) ?? ''
    },
    set(target, prop, value) {
      target.set(String(prop), String(value))
      return true
    },
  })
}

function matchSimple(element, simple) {
  const attrs = []
  const attrRe = /\[([^\]=\s]+)(?:="([^"]*)")?\]/g
  let match
  while ((match = attrRe.exec(simple)) !== null) {
    attrs.push({ name: match[1], value: match[2] })
  }
  const tag = simple.replace(/\[[^\]]*\]/g, '').trim()
  if (tag !== '' && tag !== '*' && element.tagName !== tag.toUpperCase()) return false
  for (const attr of attrs) {
    if (!element.hasAttribute(attr.name)) return false
    if (attr.value !== undefined && element.getAttribute(attr.name) !== attr.value) return false
  }
  return true
}

function walk(node, visit) {
  for (const child of node.childNodes ?? []) {
    if (child instanceof Element) visit(child)
    walk(child, visit)
  }
}

function descendants(root) {
  const nodes = []
  walk(root, (element) => { nodes.push(element) })
  return nodes
}

function queryAll(root, selector) {
  const parts = selector.trim().split(/\s+/)
  const out = []
  for (const element of descendants(root)) {
    if (!matchSimple(element, parts[parts.length - 1])) continue
    let node = element.parentElement
    let ok = true
    for (let index = parts.length - 2; index >= 0 && ok; index -= 1) {
      while (node !== null && !matchSimple(node, parts[index])) node = node.parentElement
      if (node === null) ok = false
      else node = node.parentElement
    }
    if (ok) out.push(element)
  }
  return out
}

let rectReads = 0
let shift = 0

function mountPage(running, chat) {
  rectReads = 0
  shift = 0
  const warnings = []
  const document = new Document()
  document.documentElement.lang = 'zh'
  const rafQueue = []
  let rafId = 0
  const window = {
    innerWidth: 1280,
    innerHeight: 800,
    document,
    _listeners: [],
    addEventListener: Node.prototype.addEventListener,
    removeEventListener: Node.prototype.removeEventListener,
    requestAnimationFrame(callback) {
      const id = ++rafId
      rafQueue.push({ id, callback })
      return id
    },
    cancelAnimationFrame(id) {
      const index = rafQueue.findIndex((entry) => entry.id === id)
      if (index >= 0) rafQueue.splice(index, 1)
    },
    setTimeout() { return 0 },
    clearTimeout() {},
    __ModuleLoader__: {
      load(entry) { plugin = entry.factory(() => undefined) },
    },
  }
  window.window = window
  const observers = []
  let resizeObserver
  class MutationObserver {
    constructor(callback) { this.callback = callback }
    observe(target, options) { observers.push({ callback: this.callback, target, options }) }
    disconnect() {}
    takeRecords() { return [] }
  }
  class ResizeObserver {
    constructor(callback) {
      this.callback = callback
      resizeObserver = this
    }
    observe() {}
    disconnect() {}
  }
  let plugin
  const console = {
    info() {},
    warn(...args) { warnings.push(args.map(String).join(' ')) },
  }
  runInNewContext(source, {
    document,
    window,
    console,
    Node,
    Element,
    HTMLElement,
    HTMLButtonElement,
    SVGElement,
    MutationObserver,
    ResizeObserver,
  })
  const page = document.createElement('div')
  const host = document.createElement('div')
  const scroll = document.createElement('div')
  scroll.setAttribute('data-conversation-scroll', '')
  scroll.box = { top: 100, left: 0, right: 900, bottom: 700, width: 900, height: 600 }
  const composer = document.createElement('div')
  composer.setAttribute('data-composer-seat', '')
  composer.box = { top: 620, left: 0, right: 880, bottom: 700, width: 880, height: 80 }
  const code = document.createElement('div')
  const side = document.createElement('div')
  scroll.appendChild(code)
  scroll.appendChild(composer)
  host.appendChild(scroll)
  page.appendChild(host)
  document.body.appendChild(page)
  document.body.appendChild(side)
  let scrollTop = 900
  let metricReads = 0
  Object.defineProperty(scroll, 'scrollHeight', { get() { metricReads += 1; return 1000 } })
  Object.defineProperty(scroll, 'clientHeight', { get() { metricReads += 1; return 400 } })
  Object.defineProperty(scroll, 'scrollTop', {
    get() { return scrollTop },
    set(value) { scrollTop = Number(value) },
  })
  let notify = () => {}
  const session = {
    getSnapshot() { return { running: running.value, openState: 'open', hasMore: false, chat } },
    subscribe(callback) { notify = callback; return () => {} },
  }
  const dispose = plugin.mountAnchors({
    sessions: {
      list: { getSnapshot: () => ({ current: 's1' }) },
      binding: () => ({ session }),
    },
  })
  const flush = () => {
    const batch = rafQueue.splice(0, rafQueue.length)
    for (const entry of batch) entry.callback(0)
  }
  flush()
  const outline = document.querySelector('[data-dsh-anchors-outline]')
  const dispatch = (type, target) => {
    const event = { type, target }
    for (const listener of window._listeners) {
      if (listener.type === type) listener.fn(event)
    }
    for (const listener of target._listeners ?? []) {
      if (listener.type === type) listener.fn(event)
    }
  }
  return {
    document,
    window,
    host,
    scroll,
    code,
    side,
    outline,
    warnings,
    observers,
    resizeObserver,
    dispose,
    flush,
    dispatch,
    get rectReads() { return rectReads },
    set shift(value) { shift = value },
    get shift() { return shift },
    get metricReads() { return metricReads },
    get scrollTop() { return scrollTop },
    set scrollTop(value) { scrollTop = value },
    get top() { return Number.parseFloat(outline.style.top) },
    emit() { notify() },
  }
}

function layoutDelta(page, run) {
  const before = page.rectReads
  run()
  return page.rectReads - before
}

test('消息滚动不触发布局，祖先滚动和 resize 在下一帧补一次', () => {
  const page = mountPage({ value: false })
  assert.equal(page.warnings.length, 0, page.warnings.join('\n'))
  assert.ok(page.outline instanceof HTMLElement)
  const scrollListener = page.window._listeners.find((listener) => listener.type === 'scroll')
  assert.equal(scrollListener.capture, true)
  const top = page.top
  assert.equal(Number.isFinite(top), true)
  // Shift the pane without delivering a layout. A content scroll that still
  // called layoutOutline would repaint top against the new rectangles.
  page.shift = 40

  for (let index = 0; index < 40; index += 1) {
    page.scrollTop += 1
    page.dispatch('scroll', page.scroll)
  }
  page.flush()
  assert.equal(page.top, top)

  const afterContent = page.rectReads
  page.dispatch('scroll', page.code)
  page.dispatch('scroll', page.side)
  page.flush()
  assert.equal(page.rectReads, afterContent)
  assert.equal(page.top, top)

  page.shift = 0
  const once = layoutDelta(page, () => {
    page.dispatch('resize', page.window)
    page.flush()
  })
  assert.ok(once > 0)
  assert.equal(page.top, top)

  page.shift = 40
  const ancestorReads = layoutDelta(page, () => {
    for (let index = 0; index < 10; index += 1) page.dispatch('scroll', page.host.parentElement)
    page.flush()
  })
  assert.equal(ancestorReads, once)
  assert.equal(page.top, top - 40)

  const documentReads = layoutDelta(page, () => {
    page.dispatch('scroll', page.document)
    page.flush()
  })
  assert.equal(documentReads, once)
  assert.equal(page.top, top - 40)

  const hostReads = layoutDelta(page, () => {
    page.dispatch('scroll', page.host)
    page.flush()
  })
  assert.equal(hostReads, once)

  const resizeReads = layoutDelta(page, () => { page.resizeObserver.callback() })
  assert.equal(resizeReads, once)

  const hostObserver = page.observers.find((observer) => observer.options?.attributeFilter)
  const beforeSelf = page.rectReads
  hostObserver.callback([{ target: page.outline }])
  assert.equal(page.rectReads, beforeSelf)

  const marker = page.document.createElement('div')
  marker.setAttribute('data-trajectory-scroll', '')
  page.host.appendChild(marker)
  hostObserver.callback([{ target: page.scroll }])
  assert.equal(page.outline.hidden, true)
  page.host.removeChild(marker)
  hostObserver.callback([{ target: page.scroll }])
  assert.equal(page.outline.hidden, false)

  const pending = page.rectReads
  const pendingTop = page.top
  page.shift = 80
  page.dispatch('scroll', page.host.parentElement)
  page.dispose()
  page.flush()
  assert.equal(page.rectReads, pending)
  assert.equal(page.top, pendingTop)
  page.dispatch('scroll', page.host.parentElement)
  page.dispatch('resize', page.window)
  page.flush()
  assert.equal(page.rectReads, pending)
  assert.equal(page.top, pendingTop)
})

test('流式贴底滚动不再为滚动高亮读取布局，离开底部后恢复', () => {
  const running = { value: true }
  const page = mountPage(running)
  assert.equal(page.warnings.length, 0, page.warnings.join('\n'))
  page.scrollTop = 900
  page.dispatch('scroll', page.scroll)
  page.flush()
  const reads = page.rectReads
  const metrics = page.metricReads

  page.scrollTop = 960
  page.dispatch('scroll', page.scroll)
  page.flush()
  assert.equal(page.rectReads, reads)
  assert.equal(page.metricReads, metrics)

  page.scrollTop = 100
  page.dispatch('scroll', page.scroll)
  page.flush()
  assert.ok(page.rectReads > reads)
  assert.ok(page.metricReads > metrics)

  page.scrollTop = 900
  page.dispatch('scroll', page.scroll)
  page.flush()
  const repinned = page.rectReads
  page.scrollTop = 940
  page.dispatch('scroll', page.scroll)
  page.flush()
  assert.equal(page.rectReads, repinned)

  running.value = false
  page.scrollTop = 980
  page.dispatch('scroll', page.scroll)
  page.flush()
  assert.ok(page.rectReads > repinned)
  page.dispose()
})

test('流式 token 不改变轨结构时不重新测量，新增一轮会测量', () => {
  const nodes = new Map([
    ['u1', { kind: 'user', key: 'u1', location: { kind: 'turn', turn: { turn: 1 } }, data: { content: [{ type: 'text', text: 'hello' }] } }],
    ['a1', { kind: 'assistant-step', key: 'a1', data: { blocks: [{ kind: 'text', text: 'partial' }] } }],
    ['u2', { kind: 'user', key: 'u2', location: { kind: 'turn', turn: { turn: 2 } }, data: { content: [{ type: 'text', text: 'next' }] } }],
  ])
  const chat = { order: ['u1', 'a1', 'u2'], nodes }
  const page = mountPage({ value: true }, chat)
  assert.equal(page.warnings.length, 0, page.warnings.join('\n'))
  const top = page.top
  assert.equal(Number.isFinite(top), true)
  page.shift = 30
  nodes.get('a1').data.blocks[0].text = 'partial token'
  const reads = page.rectReads
  page.emit()
  page.flush()
  assert.equal(page.top, top)
  assert.equal(page.rectReads, reads)

  nodes.set('u3', { kind: 'user', key: 'u3', location: { kind: 'turn', turn: { turn: 3 } }, data: { content: [{ type: 'text', text: 'third' }] } })
  chat.order.push('u3')
  page.emit()
  page.flush()
  assert.notEqual(page.top, top)
  assert.ok(page.rectReads > reads)
  page.dispose()
})
