/**
 * 完成/错误提示队列：把「多个会话同时收尾」变成「按 gapMs 间隔依次提示」，
 * 并在提示失败时重试一次 —— done/error 是一次性提示，没有审批那种 repeat 兜底，
 * 失败不重试就永远丢了。
 *
 * 纯逻辑：notify / timers / now 都可注入，方便单测。
 *
 * 生命周期：
 *   push(item) → 空闲则立即提示；忙则排队（超过 maxPending 丢弃，防连环响）
 *   notify 结果 ok !== true（或抛错）→ retryDelayMs 后重试一次 → 仍失败调 onFinalFail
 *   dispose() → 清空队列与定时器，不再提示
 */

const defaultTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
}

export function createDoneQueue({
  gapMs = 2000,
  retryDelayMs = 1500,
  maxPending = 5,
  notify,
  onFinalFail,
  timers = defaultTimers,
  now = () => Date.now(),
}) {
  const queue = []
  let timer = null
  let busy = false
  let lastAt = Number.NEGATIVE_INFINITY
  let disposed = false

  function safeNotify(item) {
    return Promise.resolve()
      .then(() => notify(item))
      .catch((error) => ({ ok: false, error: String(error) }))
  }

  function run(item, isRetry) {
    void safeNotify(item).then((result) => {
      if (disposed) return
      if (result?.ok !== true && !isRetry) {
        timer = timers.setTimeout(() => {
          timer = null
          if (!disposed) run(item, true)
        }, retryDelayMs)
        return
      }
      if (result?.ok !== true && typeof onFinalFail === 'function') {
        try {
          onFinalFail(item, result)
        } catch {
          /* 日志失败不能影响队列 */
        }
      }
      busy = false
      pump()
    })
  }

  function pump() {
    if (disposed || busy || timer !== null || queue.length === 0) return
    const wait = Math.max(0, lastAt + gapMs - now())
    timer = timers.setTimeout(() => {
      timer = null
      if (disposed) return
      const item = queue.shift()
      if (item === undefined) return
      lastAt = now()
      busy = true
      run(item, false)
    }, wait)
  }

  return {
    /** 入队一个提示。返回 false = 已丢弃（dispose 后或队列满）。 */
    push(item) {
      if (disposed || queue.length >= maxPending) return false
      queue.push(item)
      pump()
      return true
    },
    get size() {
      return queue.length
    },
    dispose() {
      disposed = true
      if (timer !== null) {
        timers.clearTimeout(timer)
        timer = null
      }
      queue.length = 0
      busy = false
    },
  }
}