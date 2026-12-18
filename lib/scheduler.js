/**
 * 提醒调度：把「有请求在等授权」这件事转成「什么时候响、什么时候停」。
 *
 * 纯逻辑，不碰进程/窗口，方便单测。时间源与后端都可注入。
 *
 * 模型（v0.4.0 起，每请求独立到期）：
 *   - 每个请求记自己的 graceAt / escalateAt / escalated；
 *   - 全局 grace 定时器调度「最早到期的宽限」，settle 后按剩余请求重算，
 *     后加入的请求不继承前一个的宽限/升级进度，也不会因前一个解决而漏提醒；
 *   - repeat 是全局节拍：只要还有请求挂起就按 repeatMs 重复（响的是「仍有挂起」这件事）；
 *   - force = 仍在挂起的请求里是否存在已升级者（OR），升级者解决后自动回落；
 *   - 所有请求解决 → 停重复、调 stop() 撤掉闪烁。
 *
 * 为什么要 grace：用户可能就在窗口前，审批面板已经显示出来，
 * 这时候不需要吵；真正需要提醒的是「等了一会儿还没人理」的场景。
 */

const defaultTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
}

/**
 * @param {object} options
 * @param {number} options.graceMs   请求出现后多久开始提醒（毫秒）
 * @param {number} options.repeatMs  重复提醒间隔；<= 0 表示只提醒一次
 * @param {number} [options.escalateMs] 升级超时：请求挂起超过它仍没人处理就强制提醒
 *   （绕过 onlyWhenAway）；<= 0 关闭。多会话盲区的兜底。
 * @param {(force?: boolean, info?: {count:number,tools:string[],sids:string[]}) => void} options.alert
 *   触发一次提醒；force=true 表示绕过离开检测；info 供通知内容使用
 * @param {() => void} options.stop  停止提醒（撤掉闪烁）
 * @param {object} [options.timers]  可注入的定时器实现
 * @param {() => number} [options.now] 可注入的时钟
 */
export function createScheduler({ graceMs, repeatMs, escalateMs = 0, alert, stop, timers = defaultTimers, now = () => Date.now() }) {
  const pending = new Map()
  let graceTimer = null
  let repeatTimer = null
  let escalateTimer = null
  let alarming = false
  let disposed = false

  function safe(fn) {
    try {
      fn()
    } catch {
      /* 提醒失败不能反过来影响审批本身 */
    }
  }

  function clearTimers() {
    if (graceTimer !== null) {
      timers.clearTimeout(graceTimer)
      graceTimer = null
    }
    if (repeatTimer !== null) {
      timers.clearInterval(repeatTimer)
      repeatTimer = null
    }
    if (escalateTimer !== null) {
      timers.clearTimeout(escalateTimer)
      escalateTimer = null
    }
  }

  function anyEscalated() {
    for (const entry of pending.values()) if (entry.escalated) return true
    return false
  }

  function summary() {
    const tools = []
    const sids = []
    const kinds = []
    for (const entry of pending.values()) {
      if (typeof entry.tool === 'string' && entry.tool !== '' && !tools.includes(entry.tool)) tools.push(entry.tool)
      if (typeof entry.sid === 'string' && entry.sid !== '' && !sids.includes(entry.sid)) sids.push(entry.sid)
      if (typeof entry.kind === 'string' && entry.kind !== '' && !kinds.includes(entry.kind)) kinds.push(entry.kind)
    }
    return { count: pending.size, tools, sids, kinds }
  }

  function doAlert() {
    safe(() => alert(anyEscalated(), summary()))
  }

  function fire() {
    if (disposed || pending.size === 0) return
    alarming = true
    doAlert()
    if (repeatMs > 0 && repeatTimer === null) {
      repeatTimer = timers.setInterval(() => {
        if (disposed || pending.size === 0) return
        doAlert()
      }, repeatMs)
    }
  }

  function silence() {
    clearTimers()
    if (alarming) {
      alarming = false
      safe(stop)
    }
  }

  /** 把到期该升级的请求标记上；返回新标记数（用于避免同 tick 双响）。 */
  function markEscalatedDue() {
    const t = now()
    let marked = 0
    for (const entry of pending.values()) {
      if (!entry.escalated && entry.escalateAt <= t) {
        entry.escalated = true
        marked++
      }
    }
    return marked
  }

  function scheduleGrace() {
    if (disposed || graceTimer !== null || pending.size === 0) return
    let earliest = Infinity
    for (const entry of pending.values()) earliest = Math.min(earliest, entry.graceAt)
    graceTimer = timers.setTimeout(() => {
      graceTimer = null
      if (disposed) return
      // 升级阈值不晚于 grace 时，grace 这一声就直接强制，避免同 tick 双响
      markEscalatedDue()
      fire()
    }, Math.max(0, earliest - now()))
  }

  function scheduleEscalate() {
    if (disposed || escalateMs <= 0 || escalateTimer !== null || pending.size === 0) return
    let earliest = Infinity
    for (const entry of pending.values()) if (!entry.escalated) earliest = Math.min(earliest, entry.escalateAt)
    if (earliest === Infinity) return
    escalateTimer = timers.setTimeout(() => {
      escalateTimer = null
      if (disposed) return
      if (markEscalatedDue() > 0) fire()
      scheduleEscalate()
    }, Math.max(0, earliest - now()))
  }

  return {
    /** 一个请求开始等待用户处理。 */
    start(id, meta) {
      if (disposed || pending.has(id)) return
      const t = now()
      pending.set(id, {
        ...(meta ?? {}),
        graceAt: t + Math.max(0, graceMs),
        escalateAt: escalateMs > 0 ? t + Math.max(graceMs, escalateMs) : Infinity,
        escalated: false,
      })
      if (graceTimer === null && repeatTimer === null) scheduleGrace()
      scheduleEscalate()
    },

    /** 一个请求已经解决（批准、拒绝、取消或超时）。 */
    settle(id) {
      if (disposed) return
      if (!pending.delete(id)) return
      if (pending.size === 0) {
        silence()
        return
      }
      // 剩余请求重新按自己的到期时间调度：不继承已解决请求的进度，也不漏提醒
      if (graceTimer !== null) {
        timers.clearTimeout(graceTimer)
        graceTimer = null
      }
      if (repeatTimer === null) scheduleGrace()
      scheduleEscalate()
    },

    /** 当前仍在等待的请求数。 */
    get size() {
      return pending.size
    },

    /** 已进入提醒状态（grace 已过且有请求未解决）。 */
    get alarming() {
      return alarming
    },

    dispose() {
      disposed = true
      pending.clear()
      silence()
    },
  }
}