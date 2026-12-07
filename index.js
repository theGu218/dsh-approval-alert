/**
 * dsh-approval-alert — 待授权提醒 + 任务完成提示。
 *
 * 解决的是：DSH 在等用户批准一个工具调用（或被问一个问题）时，
 * 如果窗口被最小化/关到托盘/切到其他程序，用户完全收不到信号，任务就卡在那里；
 * 以及：用户切走之后任务跑完了，也没有任何信号。
 *
 * 做法：
 * - 监听 Host 的两个「等用户决策」的 waterfall 事件
 *   `approval/request`（工具审批）与 `user-questions/request`（结构化提问）；
 * - 请求出现后等 graceMs，仍然没人处理就提醒：
 *   播放提示音 + 让所属进程的任务栏按钮闪烁（FlashWindowEx）；
 * - onlyWhenAway（默认开）：用户正看着 DSH 窗口时保持安静，
 *   最小化/托盘/切走/被置顶窗遮盖才提醒；每个重复提醒周期都会重新检测；
 * - escalateMs（默认 60s）：审批挂起超过它仍没人处理就强制提醒（多会话盲区兜底）；
 * - 托盘/web 场景无任务栏按钮时发 Windows toast（backend/toast.ps1），点击拉起 DSH；
 * - 监听 `session/event` 里的 `turn/end`：主会话 completed 播完成音、error 播错误音，
 *   aborted/blocked 静默（子代理会话不提示；同样受 onlyWhenAway 约束）；
 * - 所有审批请求都解决后撤掉闪烁。
 *
 * 不依赖任何 `@deepseek-ai/*` 包：profile 里装的插件解析不到它们，一切走 ctx。
 * 提醒由插件自己 spawn 的子进程完成：优先 Python（backend/alert.py），
 * 没有 Python 时降级 PowerShell（backend/alert.ps1），见 lib/win32.js。
 * 音效在 sounds/ 目录：换 WAV 或改 sounds/sounds.json 即可，无需动代码。
 */

import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createScheduler } from './lib/scheduler.js'
import { createWin32Backend } from './lib/win32.js'
import { createDoneQueue } from './lib/done-queue.js'
import { appendLog } from './lib/logfile.js'

export const name = 'dsh-approval-alert'

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url))
const SOUNDS_DIR = join(PLUGIN_ROOT, 'sounds')

/** 出厂提示音：审批 = 柔和三连上行；完成 = 下行「叮—咚」。都可在 sounds/ 里替换。 */
const DEFAULT_ALERT_SOUND = join(SOUNDS_DIR, 'alert.wav')
const DEFAULT_DONE_SOUND = join(SOUNDS_DIR, 'done.wav')
const DEFAULT_ERROR_SOUND = join(SOUNDS_DIR, 'error.wav')

/** 每次提醒的结论写在这里，方便「为什么没听到」时排查（超 1MB 自动轮转）。 */
const LOG_FILE = join(process.env.LOCALAPPDATA ?? tmpdir(), 'dsh-approval-alert', 'alert.log')

const DEFAULTS = {
  graceMs: 4000,
  repeatMs: 30000,
  sound: true,
  flash: true,
  onlyWhenAway: true,
  escalateMs: 60000,
  toast: true,
  occlusion: true,
  flashBrowser: false,
  browserNames: 'chrome,msedge,firefox',
  launchUrl: '',
  doneAlert: true,
  doneFlash: true,
  errorAlert: true,
  processName: 'DeepSeek Harness',
  soundFile: '',
  doneSoundFile: '',
  errorSoundFile: '',
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function readConfig(raw) {
  const cfg = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    graceMs: clampNumber(cfg.graceMs, DEFAULTS.graceMs, 0, 10 * 60 * 1000),
    repeatMs: clampNumber(cfg.repeatMs, DEFAULTS.repeatMs, 0, 60 * 60 * 1000),
    sound: cfg.sound !== false,
    flash: cfg.flash !== false,
    onlyWhenAway: cfg.onlyWhenAway !== false,
    escalateMs: clampNumber(cfg.escalateMs, DEFAULTS.escalateMs, 0, 60 * 60 * 1000),
    toast: cfg.toast !== false,
    occlusion: cfg.occlusion !== false,
    flashBrowser: cfg.flashBrowser === true,
    browserNames:
      typeof cfg.browserNames === 'string' && cfg.browserNames.trim() !== ''
        ? cfg.browserNames.trim()
        : DEFAULTS.browserNames,
    launchUrl: typeof cfg.launchUrl === 'string' ? cfg.launchUrl.trim() : DEFAULTS.launchUrl,
    doneAlert: cfg.doneAlert !== false,
    doneFlash: cfg.doneFlash !== false,
    errorAlert: cfg.errorAlert !== false,
    processName:
      typeof cfg.processName === 'string' && cfg.processName.trim() !== ''
        ? cfg.processName.trim()
        : DEFAULTS.processName,
    soundFile: typeof cfg.soundFile === 'string' ? cfg.soundFile.trim() : DEFAULTS.soundFile,
    doneSoundFile: typeof cfg.doneSoundFile === 'string' ? cfg.doneSoundFile.trim() : DEFAULTS.doneSoundFile,
    errorSoundFile: typeof cfg.errorSoundFile === 'string' ? cfg.errorSoundFile.trim() : DEFAULTS.errorSoundFile,
  }
}

/** sounds/sounds.json：{ alert, done, repeat }。路径相对 sounds/ 目录，也接受绝对路径。 */
function readSoundsFile() {
  try {
    const raw = JSON.parse(readFileSync(join(SOUNDS_DIR, 'sounds.json'), 'utf8'))
    return raw !== null && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function resolveSound(value, fallback) {
  if (typeof value !== 'string' || value.trim() === '') return fallback
  const p = value.trim()
  return isAbsolute(p) ? p : join(SOUNDS_DIR, p)
}
/**
 * turn/end 判定（导出供单测）：只算主会话；
 * completed → 完成音，error → 错误音，aborted/blocked/未知原因 → 静默。
 * @returns {'done'|'error'|null}
 */
export function turnEndNotification(session, event, subagentSessions, { doneAlert = true, errorAlert = true } = {}) {
  if (event?.type !== 'turn/end') return null
  const sid = session?.id != null ? String(session.id) : ''
  if (sid !== '' && subagentSessions.has(sid)) return null
  const kind = event?.data?.reason?.kind
  if (kind === 'completed') return doneAlert ? 'done' : null
  if (kind === 'error') return errorAlert ? 'error' : null
  return null
}

export function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig)

  const log = (level, text) => {
    try {
      const logger = ctx.logger
      if (logger === undefined || typeof logger[level] !== 'function') return
      logger[level](text)
    } catch {
      /* 日志不能反过来打断调用方 */
    }
  }

  function logEvent(kind, text) {
    appendLog(LOG_FILE, `${new Date().toISOString()}\t${kind}\t${text}\n`)
  }

  if (process.platform !== 'win32') {
    log('info', '[approval-alert] 只有 Windows 有任务栏闪烁后端，当前平台只保留监听。')
    return
  }
  if (!config.sound && !config.flash && !config.toast && !config.flashBrowser) {
    log('info', '[approval-alert] 所有通知通道都关了，插件不做事。')
    return
  }

  // Host 的 exe 就是桌面版主程序时，按绝对路径匹配进程最可靠；
  // 其他情况（node.exe 跑 dsh web）不要用路径，否则会误伤别的 node 进程。
  const execPath = typeof process.execPath === 'string' ? process.execPath : ''
  const processPath = /(^|[\\/])DeepSeek Harness\.exe$/i.test(execPath) ? execPath : ''

  // 音效优先级：cordis.patch.yml 的显式覆盖 > sounds/sounds.json > 随包默认 WAV。
  const soundsCfg = readSoundsFile()
  const soundCount = clampNumber(soundsCfg.repeat, 1, 1, 5)
  const alertSound = config.soundFile !== '' ? config.soundFile : resolveSound(soundsCfg.alert, DEFAULT_ALERT_SOUND)
  const doneSound = config.doneSoundFile !== '' ? config.doneSoundFile : resolveSound(soundsCfg.done, DEFAULT_DONE_SOUND)
  const errorSound = config.errorSoundFile !== '' ? config.errorSoundFile : resolveSound(soundsCfg.error, DEFAULT_ERROR_SOUND)

  const backend = createWin32Backend({
    processName: config.processName,
    processPath,
    sound: config.sound,
    flash: config.flash,
    soundFile: alertSound,
    doneSoundFile: doneSound,
    errorSoundFile: errorSound,
    soundCount,
    onlyWhenAway: config.onlyWhenAway,
    toast: config.toast,
    occlusion: config.occlusion,
    flashBrowser: config.flashBrowser,
    browserNames: config.browserNames,
    launchUrl: config.launchUrl,
    doneFlash: config.doneFlash,
    logFile: LOG_FILE,
  })

  const scheduler = createScheduler({
    graceMs: config.graceMs,
    repeatMs: config.repeatMs,
    escalateMs: config.escalateMs,
    alert: (force, info) => {
      void backend.alert(force, alertToast(info)).then((result) => {
        if (disposed) return
        if (result.ok !== true) {
          log('warn', `[approval-alert] 提醒失败：${result.error ?? result.stderr ?? 'unknown'}`)
        }
      })
    },
    stop: () => {
      void backend.stop().then((result) => {
        if (result.ok !== true) log('warn', `[approval-alert] 停止闪烁失败：${result.error ?? result.stderr ?? 'unknown'}`)
      })
    },
  })

  let disposed = false
  ctx.effect(() => () => {
    disposed = true
    scheduler.dispose()
  })

  // 会话标题（session/event 流里的 session/title），供通知内容使用
  const sessionTitles = new Map()
  function sessionLabel(sid) {
    const title = sessionTitles.get(sid)
    return title ? `《${title}》` : ''
  }
  function alertToast(info) {
    if (!info || (info.tools.length === 0 && info.sids.length === 0)) return null
    const labels = info.sids.map(sessionLabel).filter((s) => s !== '')
    const parts = []
    if (labels.length > 0) parts.push('会话' + labels.join('、'))
    if (info.tools.length > 0) parts.push(info.tools.join('、') + ' 请求批准')
    return parts.length > 0 ? { body: parts.join('；') } : null
  }
  function doneToast(item) {
    const label = sessionLabel(item.sid)
    if (label === '') return null
    return { body: `会话${label}${item.kind === 'error' ? '一轮任务以错误结束' : '一轮任务完成'}` }
  }

  let seq = 0

  function track(kind, payload) {
    const id = `${kind}:${++seq}`
    scheduler.start(id, {
      kind,
      sid: payload?.agent?.session?.id != null ? String(payload.agent.session.id) : undefined,
      tool: typeof payload?.toolName === 'string' ? payload.toolName : undefined,
      reason: typeof payload?.reason === 'string' ? payload.reason : undefined,
    })
    return id
  }

  function forward(kind) {
    return async function (payload, next) {
      try {
        logEvent('event', `${kind}\t${typeof payload?.toolName === 'string' ? payload.toolName : ''}`)
      } catch {
        /* 日志失败不影响审批 */
      }
      const id = track(kind, payload)
      try {
        return await next()
      } finally {
        scheduler.settle(id)
      }
    }
  }

  function listen(eventName, handler) {
    try {
      // global: true 绕过 agent scope 过滤；prepend: true 让我们排在 waterfall 最前面。
      // waterfall 是「前一个监听器不调 next 就短路」——内置 answerer 会直接返回结果，
      // 排在后面就永远轮不到我们。prepend 之后我们先跑，再 next() 交给内置 answerer。
      ctx.on(eventName, handler, { global: true, prepend: true })
      logEvent('listen', `ok\t${eventName}`)
      log('debug', `[approval-alert] 已监听 ${eventName}`)
    } catch (error) {
      logEvent('listen', `fail\t${eventName}\t${String(error)}`)
      log('warn', `[approval-alert] 监听 ${eventName} 失败：${String(error)}`)
    }
  }

  listen('approval/request', forward('approval'))
  listen('user-questions/request', forward('question'))

  // ---- 任务完成/错误提示：session/event 里的 turn/end（主会话才算，子代理不算）----
  if (config.doneAlert || config.errorAlert) {
    const subagentSessions = new Set()
    const rememberSubagent = (info) => {
      try {
        const id = info?.id != null ? String(info.id) : ''
        if (id === '' || subagentSessions.has(id)) return
        if (subagentSessions.size >= 500) {
          const keep = [...subagentSessions].slice(-250)
          subagentSessions.clear()
          for (const k of keep) subagentSessions.add(k)
        }
        subagentSessions.add(id)
      } catch {
        /* 跟踪失败不影响完成提示 */
      }
    }
    try {
      ctx.on('subagent/start', rememberSubagent, { global: true })
      ctx.on('subagent/end', rememberSubagent, { global: true })
    } catch (error) {
      log('warn', `[approval-alert] 子代理跟踪监听失败：${String(error)}`)
    }

    const doneQueue = createDoneQueue({
      notify: async (item) => {
        const result = item.kind === 'error' ? await backend.error(doneToast(item)) : await backend.done(doneToast(item))
        // 通道级判定：进程成功但声音通道失败也算失败（队列会重试一次）
        const ok = result.ok === true && result.channels?.sound !== 'sound:fail'
        if (ok && !disposed && scheduler.size > 0) {
          // 短闪可能覆盖了仍在挂起审批的持续闪烁：静默重断言
          void backend.alert(false, null, true)
        }
        return { ok, error: result.error, stderr: result.stderr, channels: result.channels }
      },
      onFinalFail: (item, result) => {
        log('warn', `[approval-alert] ${item.kind === 'error' ? '错误' : '完成'}提示失败（已重试一次）：${result?.error ?? result?.stderr ?? 'unknown'}`)
      },
    })
    ctx.effect(() => () => doneQueue.dispose())

    try {
      // session/event 是会话追加事件的广播（whale-widget 等插件同款用法），
      // 不是 waterfall，普通监听即可；global 绕过 scope 过滤。
      ctx.on(
        'session/event',
        (session, event) => {
          try {
            const sid0 = session?.id != null ? String(session.id) : ''
            if (event?.type === 'session/title') {
              const title = event?.data?.title
              if (typeof title === 'string' && title.trim() !== '') sessionTitles.set(sid0, title.trim())
              return
            }
            const kind = turnEndNotification(session, event, subagentSessions, {
              doneAlert: config.doneAlert,
              errorAlert: config.errorAlert,
            })
            if (kind === null) return
            const sid = session?.id != null ? String(session.id) : ''
            logEvent(kind, `turn-end\t${sid}\t${event?.data?.reason?.kind ?? ''}`)
            doneQueue.push({ kind, sid })
          } catch {
            /* 完成提示失败不影响会话 */
          }
        },
        { global: true },
      )
      logEvent('listen', 'ok\tsession/event (turn/end)')
    } catch (error) {
      logEvent('listen', `fail\tsession/event\t${String(error)}`)
      log('warn', `[approval-alert] 监听 session/event 失败：${String(error)}`)
    }
  }

  // 诊断：记录这两个事件是否真的被派发过，便于排查「为什么没响」。
  try {
    ctx.on(
      'internal/dispatch',
      (type, name) => {
        if (name !== 'approval/request' && name !== 'user-questions/request') return
        let hookCount = 'n/a'
        try {
          const hooks = ctx.events?._hooks?.[name]
          hookCount = Array.isArray(hooks) ? String(hooks.length) : 'none'
        } catch {
          hookCount = 'err'
        }
        logEvent('dispatch', `${type}\t${name}\thooks=${hookCount}`)
      },
      { global: true },
    )
  } catch {
    /* 诊断监听失败不影响主流程 */
  }

  // 测试入口：不伪装审批，直接验证「声音 + 任务栏闪烁」这条链路是否通。
  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools')
    if (tools === undefined || typeof tools.register !== 'function') return
    toolsCtx.effect(
      () =>
        tools.register({
          name: 'approval_alert_test',
          description:
            '验证待授权提醒是否工作：mode=alert 审批提醒（响铃+闪烁），mode=done 任务完成提示（完成音+短闪），mode=error 任务错误提示（错误音+短闪），mode=stop 停止闪烁。只用于自检，不改变任何审批状态。',
          parameters: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: ['alert', 'stop', 'done', 'error'], description: 'alert=审批提醒；done=完成提示；error=错误提示；stop=停止闪烁' },
            },
            additionalProperties: false,
          },
          output: {
            schema: {
              type: 'object',
              properties: {
                ok: { type: 'boolean' },
                message: { type: 'string' },
                detail: { type: 'string' },
              },
              required: ['message'],
              additionalProperties: true,
            },
            render: (_args, value) => [
              { type: 'text', text: typeof value.message === 'string' ? value.message : '（无输出）' },
            ],
          },
          execute: async (args) => {
            const mode = ['stop', 'done', 'error'].includes(args?.mode) ? args.mode : 'alert'
            const result = mode === 'stop' ? await backend.stop() : mode === 'done' ? await backend.done() : mode === 'error' ? await backend.error() : await backend.alert()
            const detail = [result.stdout, result.stderr, result.error].filter((part) => typeof part === 'string' && part !== '').join(' / ')
            if (result.ok === true) {
              const lines = String(result.stdout ?? '')
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean)
              const status = lines.find((line) => line.startsWith('flashing') || line.startsWith('stopped') || line.startsWith('skipped-focused')) ?? lines[0] ?? ''
              const sound = result.channels?.sound || lines.find((line) => line.startsWith('sound:')) || ''
              const soundPhrase = sound === 'sound:fail' ? '播放失败（检查音频设备）' : (sound || 'sound:ok')
              let verdict
              if (status === 'skipped-focused') {
                verdict = 'DSH 窗口正在前台，按 onlyWhenAway 设置本次保持安静（这是预期行为，不是故障）。想验证声音，请先最小化 DSH 或切到别的程序再试。'
              } else if (status === 'no-window') {
                verdict = `提示音：${soundPhrase}；没有找到可闪烁的 DSH 任务栏窗口（窗口可能关闭到托盘了）。`
              } else if (status === 'no-process') {
                verdict = `没有找到 DSH 桌面进程（可能用浏览器或 node 方式运行），提示音：${soundPhrase}。`
              } else if (mode === 'stop') {
                verdict = '已停止闪烁。'
              } else {
                verdict = `已请求任务栏闪烁（${status || 'flashing'}），提示音：${soundPhrase}。`
              }
              return { ok: true, message: verdict, detail: `${lines.join(' / ')}  |  log: ${LOG_FILE}` }
            }
            return { ok: false, message: `提醒后端执行失败：${detail || 'unknown'}`, detail }
          },
        }),
      'dsh-approval-alert: test tool',
    )
  })
}