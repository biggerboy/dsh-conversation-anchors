import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function injectedCss() {
  const styles = []
  const attributes = () => {
    const values = new Map()
    return { setAttribute: (key, value) => values.set(key, value), getAttribute: key => values.get(key) ?? null }
  }
  const document = {
    documentElement: attributes(),
    head: { appendChild: element => styles.push(element) },
    createElement: () => ({ ...attributes(), remove() { styles.splice(styles.indexOf(this), 1) } }),
    getElementById: () => null,
  }
  let plugin
  const window = { __ModuleLoader__: { load: entry => { plugin = entry.factory(() => undefined) } } }
  runInNewContext(source, { document, window, console: { info() {}, warn() {} } })
  plugin.apply({ inject() {}, effect() {} })
  return styles[0]?.textContent ?? ''
}

test('隐藏官方轨按 conversation nav（插件轨是 div），不依赖中英文 aria-label', () => {
  const css = injectedCss()
  assert.match(css, /\[data-conversation-scroll\] nav/)
  assert.match(css, /\[data-conversation-scroll\] \*:has\(>\s*nav\)/)
  assert.doesNotMatch(css, /aria-label="轮次导航"/)
  assert.doesNotMatch(css, /aria-label="Turn navigation"/)
})

test('兼容表白名单覆盖当前 latest 的 0.2.2-rc 与 0.2.3-alpha', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const releases = pkg.dsh?.compatibility?.dshReleases ?? {}
  for (const tag of [
    '0.2.2-rc.3',
    '0.2.2-rc.4',
    '0.2.2-rc.5',
    '0.2.3-alpha.1',
    '0.2.3-alpha.2',
    '0.2.3-alpha.3',
  ]) {
    assert.equal(releases[tag], 'compatible', `${tag} should be compatible`)
  }
})
