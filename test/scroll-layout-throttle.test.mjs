/**
 * window scroll/resize 的布局调度器：1 帧 1 次、100ms 下限、trailing 不丢、dispose 取消。
 *
 * lib/client.js 是 ModuleLoader 里的 classic script，不能在 Node 里 import，所以按
 * 花括号配对把 `createLayoutScheduler` 的函数源码原样取出来，在 vm 里求值——测的
 * 就是真正发布的那段代码，不引入依赖。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `lib/client.js 里找不到 function ${name}`)
  // 先跳过参数列表（默认值里有解构花括号），再从函数体花括号开始配对。
  let depth = 0
  let i = source.indexOf('(', start)
  for (; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  depth = 0
  for (i = source.indexOf('{', i); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`function ${name} 花括号不配对`)
}

const createLayoutScheduler = runInNewContext(`(${extractFunction('createLayoutScheduler')})`, {})

/** 假时钟 + 假 rAF + 假 setTimeout；frames 只在 tick() 时执行，模拟下一帧。 */
function harness({ minInterval = 100 } = {}) {
  let time = 0
  let seq = 0
  const frames = new Map()
  const timers = new Map()
  const runs = []
  const scheduler = createLayoutScheduler({
    requestFrame: (callback) => {
      frames.set(++seq, callback)
      return seq
    },
    cancelFrame: (id) => { frames.delete(id) },
    now: () => time,
    setTimeout: (callback, ms) => {
      timers.set(++seq, { callback, at: time + ms })
      return seq
    },
    clearTimeout: (id) => { timers.delete(id) },
    run: () => { runs.push(time) },
    minInterval,
  })
  /** 执行当前排队的那一帧（真实 rAF 每帧一次）。 */
  const tick = () => {
    time += 16
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback()
  }
  /** 推进时间，按到期顺序触发 timer；不会自行触发 rAF。 */
  const advance = (ms) => {
    const target = time + ms
    for (;;) {
      let dueId
      let due
      for (const [id, timer] of timers) {
        if (timer.at > target) continue
        if (due === undefined || timer.at < due.at) {
          dueId = id
          due = timer
        }
      }
      if (due === undefined) break
      timers.delete(dueId)
      time = due.at
      due.callback()
    }
    time = target
  }
  return { scheduler, tick, advance, runs, frames, timers, now: () => time }
}

test('常量与接线：100ms 下限，scroll/resize 走 scheduleRailLayout', () => {
  assert.match(source, /const RAIL_LAYOUT_MIN_INTERVAL_MS = 100/)
  assert.match(source, /const onWindowChange = \(\) => \{[^}]*scheduleRailLayout\(\)/)
  assert.match(source, /window\.addEventListener\('resize', onWindowChange\)/)
  assert.match(source, /window\.addEventListener\('scroll', onWindowChange, true\)/)
  assert.match(source, /railLayout\.dispose\(\)/)
})

test('同一个 tick 内连续 50 次请求只执行 1 次', () => {
  const h = harness()
  for (let i = 0; i < 50; i += 1) h.scheduler.schedule()
  assert.deepEqual(h.runs, [])
  assert.equal(h.frames.size, 1)
  h.tick()
  assert.equal(h.runs.length, 1)
  // 再来的帧/拖尾都不该产生第二次执行
  h.tick()
  h.advance(500)
  assert.equal(h.runs.length, 1)
})

test('100ms 内的请求不执行，trailing 恰好补 1 次', () => {
  const h = harness()
  h.scheduler.schedule()
  h.tick() // t=16, run #1
  assert.equal(h.runs.length, 1)
  const firstRunAt = h.runs[0]

  // 上一次执行后 100ms 内的多次请求 → 只排一个 trailing timer
  for (let i = 0; i < 20; i += 1) {
    h.scheduler.schedule()
    h.advance(3)
  }
  assert.equal(h.runs.length, 1, '间隔内不应执行')
  assert.equal(h.timers.size, 1, '多次请求只排一次 trailing')
  assert.equal(h.frames.size, 0, '间隔内不应再开 rAF')

  // 推到 100ms 边界前一毫秒仍不执行
  const remaining = 100 - (h.now() - firstRunAt)
  h.advance(remaining - 1)
  assert.equal(h.runs.length, 1)
  h.advance(1)
  assert.equal(h.runs.length, 2, 'trailing 恰好执行一次')
  assert.equal(h.runs[1] - firstRunAt, 100, 'trailing 落在 100ms 边界')

  // 停止滚动后不再有排队的 frame/timer
  h.tick()
  h.advance(1000)
  assert.equal(h.runs.length, 2)
  assert.equal(h.frames.size, 0)
  assert.equal(h.timers.size, 0)
})

test('滚动中途持续请求：每个 100ms 窗口最多一次，最后状态由 trailing 补上', () => {
  const h = harness()
  h.scheduler.schedule()
  h.tick() // t=16   run #1
  // 连续 250ms 每 5ms 请求一次（约 50 次）
  for (let i = 0; i < 50; i += 1) {
    h.scheduler.schedule()
    h.advance(5)
  }
  const stopAt = h.now()
  const duringScroll = h.runs.length
  for (let i = 1; i < h.runs.length; i += 1) {
    assert.ok(h.runs[i] - h.runs[i - 1] >= 100, '两次执行间隔不小于 100ms')
  }
  assert.ok(duringScroll >= 3, '长滚动期间按 100ms 节奏执行，而不是每个事件一次')
  h.advance(100)
  assert.equal(h.runs.length, duringScroll + 1, '停止后 trailing 恰好补一次')
  assert.ok(h.runs[h.runs.length - 1] >= stopAt, 'trailing 在最后一次请求之后执行')
  h.tick()
  h.advance(1000)
  assert.equal(h.runs.length, duringScroll + 1, '停止后不再有遗留执行')
})

test('dispose() 取消未执行的 rAF 与 timeout', () => {
  const beforeFrame = harness()
  beforeFrame.scheduler.schedule()
  beforeFrame.scheduler.schedule()
  beforeFrame.scheduler.dispose()
  assert.equal(beforeFrame.frames.size, 0)
  beforeFrame.tick()
  assert.equal(beforeFrame.runs.length, 0)

  const beforeTimer = harness()
  beforeTimer.scheduler.schedule()
  beforeTimer.tick() // run #1
  beforeTimer.scheduler.schedule() // 排 trailing
  beforeTimer.scheduler.schedule()
  assert.equal(beforeTimer.timers.size, 1)
  beforeTimer.scheduler.dispose()
  assert.equal(beforeTimer.timers.size, 0)
  beforeTimer.advance(1000)
  assert.equal(beforeTimer.runs.length, 1, 'dispose 后 trailing 不执行')

  // dispose 之后的新请求也不再生效
  beforeTimer.scheduler.schedule()
  assert.equal(beforeTimer.frames.size, 0)
  assert.equal(beforeTimer.timers.size, 0)
})
