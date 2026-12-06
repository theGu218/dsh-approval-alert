import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDoneQueue } from '../lib/done-queue.js'

function createFakeTimers() {
  let now = 0
  let seq = 0
  const timers = new Map()
  return {
    setTimeout(fn, ms) {
      const id = ++seq
      timers.set(id, { due: now + Math.max(0, ms), fn })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    advance(ms) {
      const target = now + ms
      for (;;) {
        let pickId = null
        let pick = null
        for (const [id, t] of timers) {
          if (t.due <= target && (pick === null || t.due < pick.due)) {
            pickId = id
            pick = t
          }
        }
        if (pick === null) break
        now = pick.due
        timers.delete(pickId)
        pick.fn()
      }
      now = target
    },
    get size() {
      return timers.size
    },
    get now() {
      return now
    },
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

function setup(overrides = {}) {
  const timers = createFakeTimers()
  const calls = []
  const fails = []
  const queue = createDoneQueue({
    notify: (item) => {
      calls.push(item)
      return { ok: true }
    },
    onFinalFail: (item, result) => fails.push({ item, result }),
    timers,
    now: () => timers.now,
    ...overrides,
  })
  return { timers, calls, fails, queue }
}

test('单个条目立即提示', async () => {
  const { timers, calls, queue } = setup()
  queue.push({ kind: 'done', sid: 'a' })
  timers.advance(0)
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(queue.size, 0)
})

test('两个条目按 gapMs 间隔依次提示（排队而不是丢弃）', async () => {
  const { timers, calls, queue } = setup()
  queue.push({ kind: 'done', sid: 'a' })
  queue.push({ kind: 'error', sid: 'b' })
  timers.advance(0)
  await flush()
  assert.equal(calls.length, 1, '第一个立即响')
  timers.advance(1999)
  await flush()
  assert.equal(calls.length, 1, '间隔未到不响')
  timers.advance(1)
  await flush()
  assert.equal(calls.length, 2, '2 秒后第二个补播')
  assert.deepEqual(calls.map((c) => c.sid), ['a', 'b'])
})

test('超过 maxPending 的条目被丢弃', () => {
  const { queue } = setup({ maxPending: 5 })
  for (let i = 0; i < 7; i++) queue.push({ kind: 'done', sid: String(i) })
  assert.equal(queue.size, 5)
})

test('失败后重试一次，成功即止', async () => {
  let n = 0
  const { timers, calls, queue } = setup({
    notify: (item) => {
      calls.push(item)
      n++
      return { ok: n >= 2 }
    },
  })
  queue.push({ kind: 'done', sid: 'a' })
  timers.advance(0)
  await flush()
  assert.equal(calls.length, 1)
  timers.advance(1499)
  await flush()
  assert.equal(calls.length, 1, '重试延迟未到')
  timers.advance(1)
  await flush()
  assert.equal(calls.length, 2, '1.5 秒后重试')
  timers.advance(60000)
  await flush()
  assert.equal(calls.length, 2, '重试成功后不再响')
})

test('两次都失败：调 onFinalFail 并继续下一条', async () => {
  const { timers, calls, fails, queue } = setup({
    notify: (item) => {
      calls.push(item)
      return { ok: false, error: 'boom' }
    },
  })
  queue.push({ kind: 'done', sid: 'a' })
  queue.push({ kind: 'done', sid: 'b' })
  timers.advance(0)
  await flush()
  timers.advance(1500)
  await flush()
  assert.equal(fails.length, 1, 'a 重试后仍失败 → onFinalFail')
  assert.equal(fails[0].item.sid, 'a')
  timers.advance(500)
  await flush()
  timers.advance(1500)
  await flush()
  assert.equal(calls.length, 4, 'a×2 + b×2')
  assert.deepEqual(fails.map((f) => f.item.sid), ['a', 'b'])
})

test('notify 抛错按失败处理并重试', async () => {
  let n = 0
  const { timers, calls, queue } = setup({
    notify: (item) => {
      calls.push(item)
      n++
      if (n === 1) throw new Error('backend boom')
      return { ok: true }
    },
  })
  queue.push({ kind: 'done', sid: 'a' })
  timers.advance(0)
  await flush()
  timers.advance(1500)
  await flush()
  assert.equal(calls.length, 2)
})

test('dispose 清空队列，不再提示', async () => {
  const { timers, calls, queue } = setup()
  queue.push({ kind: 'done', sid: 'a' })
  queue.push({ kind: 'done', sid: 'b' })
  timers.advance(0)
  await flush()
  assert.equal(calls.length, 1)
  queue.dispose()
  assert.equal(queue.size, 0)
  assert.equal(queue.push({ kind: 'done', sid: 'c' }), false)
  timers.advance(120000)
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(timers.size, 0)
})