/**
 * Windows 注意力后端：优先 spawn Python（backend/alert.py，纯标准库 ctypes + winsound），
 * 机器上没有可用 Python 时自动降级到 PowerShell（backend/alert.ps1，行为对齐）。
 *
 * 为什么是子进程而不是原生模块 / Electron API：
 * - 插件进程是 Electron 的 ELECTRON_RUN_AS_NODE 子进程，拿不到 BrowserWindow.flashFrame；
 * - 插件自己 spawn 的子进程不受 DSH 工具沙箱限制，FlashWindowEx 与放音都能正常作用；
 * - Python / PowerShell 都是现成的，不需要编译任何东西。
 *
 * 四种调用：alert（审批/提问）、done（完成）、error（错误，复用 done 的短闪行为、只换音效）、stop（撤掉闪烁）。
 * onlyWhenAway 由后端在每次调用时现场判断（前台窗口 / 最小化 / 托盘），
 * 所以重复提醒的每个周期都会重新检测：用户中途切走，下一拍就会响。
 * 每次调用的结论（含所用后端 py/ps1）追加到日志文件，便于事后排查。
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { appendLog } from './logfile.js'

const PY_SCRIPT = fileURLToPath(new URL('../backend/alert.py', import.meta.url))
const PS_SCRIPT = fileURLToPath(new URL('../backend/alert.ps1', import.meta.url))

const ALERT_TIMEOUT_MS = 10000
const STOP_TIMEOUT_MS = 5000
const PROBE_TIMEOUT_MS = 5000

function runChild(exe, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null

    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      resolve(result)
    }

    let child
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      finish({ ok: false, error: String(error) })
      return
    }

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      finish({ ok: false, error: String(error) })
    })
    child.on('close', (code) => {
      finish({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() })
    })

    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish({ ok: false, error: 'timeout', stdout: stdout.trim(), stderr: stderr.trim() })
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

/** 进程内只探测一次：python → py -3，要求 ctypes + winsound 可导入。 */
let pythonProbe = null
function resolvePython() {
  if (pythonProbe === null) {
    pythonProbe = (async () => {
      for (const cmd of [['python'], ['py', '-3']]) {
        const result = await runChild(cmd[0], [...cmd.slice(1), '-c', 'import ctypes, winsound'], PROBE_TIMEOUT_MS)
        if (result.ok === true) return cmd
      }
      return null
    })()
  }
  return pythonProbe
}

/**
 * @param {object} options
 * @param {string} options.processName 目标进程名（不含 .exe）
 * @param {string} [options.processPath] DSH 可执行文件绝对路径（优先按路径匹配）
 * @param {boolean} options.sound     是否播放提示音（alert 与 done 共用开关）
 * @param {boolean} options.flash     是否闪烁任务栏（总开关）
 * @param {string} [options.soundFile]     审批/提问提示音 WAV
 * @param {string} [options.doneSoundFile] 任务完成提示音 WAV
 * @param {string} [options.errorSoundFile] 任务错误提示音 WAV
 * @param {number} [options.soundCount] 每次提醒播放遍数
 * @param {boolean} [options.onlyWhenAway] 只在用户不在看 DSH 时提醒
 * @param {boolean} [options.doneFlash] 完成提示是否短闪任务栏（受 flash 总开关约束）
 * @param {boolean} [options.toast] 无任务栏窗口时发 Windows toast（仅 Python 后端）
 * @param {boolean} [options.occlusion] Z-order 遮盖检测（仅 Python 后端）
 * @param {boolean} [options.flashBrowser] web 模式下闪浏览器任务栏（仅 Python 后端）
 * @param {string} [options.browserNames] 浏览器进程名列表，逗号分隔
 * @param {string} [options.launchUrl] web 模式 toast 点击拉起的地址（精确白名单，见 toast.ps1）
 * @param {string} [options.logFile]   诊断日志路径，空字符串表示不写
 */
/** 组装 Python 后端命令行参数（导出供单测）。 */
export function buildPyArgs(cfg, mode, opts) {
  const args = ['--mode', mode, '--process-name', cfg.processName, '--sound-count', cfg.sound ? String(cfg.soundCount) : '0']
  if (cfg.processPath !== '') args.push('--process-path', cfg.processPath)
  if (opts.soundFile !== '') args.push('--sound-file', opts.soundFile)
  if (!cfg.sound || opts.silent) args.push('--no-sound')
  if (!opts.flash) args.push('--no-flash')
  if (opts.away) args.push('--only-away')
  if (opts.kind) args.push('--event-kind', opts.kind)
  if (opts.title) args.push('--toast-title', opts.title)
  if (opts.body) args.push('--toast-body', opts.body)
  if (cfg.launchUrl !== '') args.push('--launch-url', cfg.launchUrl)
  if (cfg.toast) args.push('--toast')
  if (cfg.occlusion) args.push('--occlusion')
  if (cfg.flashBrowser) args.push('--flash-browser', '--browser-names', cfg.browserNames)
  return args
}

/** 组装 PowerShell 降级后端命令行参数（导出供单测）。 */
export function buildPsArgs(cfg, mode, opts) {
  const args = ['-Mode', mode, '-ProcessName', cfg.processName, '-SoundCount', cfg.sound ? String(cfg.soundCount) : '0']
  if (cfg.processPath !== '') args.push('-ProcessPath', cfg.processPath)
  if (opts.soundFile !== '') args.push('-SoundFile', opts.soundFile)
  if (!cfg.sound || opts.silent) args.push('-NoSound')
  if (!opts.flash) args.push('-NoFlash')
  if (opts.away) args.push('-OnlyWhenAway')
  if (mode === 'done') args.push('-FlashCount', '3')
  return args
}

/** 解析 stdout 为通道级状态：进程 ok 不等于每个通道 ok（sound:fail 仍退出 0）。 */
export function parseChannels(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map((line) => line.trim())
  const find = (prefix) => lines.find((line) => line.startsWith(prefix)) ?? ''
  return {
    sound: find('sound:'),
    flash: lines.find((line) => /^(flashing|stopped|skipped-focused|no-window|no-process|flash-disabled)/.test(line)) ?? '',
    toast: find('toast:'),
  }
}

export function createWin32Backend({
  processName,
  processPath = '',
  sound,
  flash,
  soundFile = '',
  doneSoundFile = '',
  errorSoundFile = '',
  soundCount = 1,
  onlyWhenAway = false,
  doneFlash = true,
  toast = false,
  occlusion = false,
  flashBrowser = false,
  browserNames = 'chrome,msedge,firefox',
  launchUrl = '',
  logFile = '',
}) {
  const argCfg = { processName, processPath, sound, soundCount, launchUrl, toast, occlusion, flashBrowser, browserNames }
  const oneLine = (text) => String(text ?? '').replace(/\r?\n/g, ' | ')

  function writeLog(mode, backend, result) {
    const status = result.ok === true ? 'ok' : `fail(${result.error ?? result.code ?? '?'})`
    appendLog(logFile, `${new Date().toISOString()}\t${mode}\t${backend}\t${status}\t${oneLine(result.stdout)}\t${oneLine(result.stderr)}\n`)
  }

  // 串行队列：alert/done/error/stop 按发起顺序执行，避免子进程互相覆盖闪烁状态
  let chain = Promise.resolve()
  function call(mode, opts, timeoutMs, logMode = mode) {
    const run = async () => {
      const py = await resolvePython()
      const result = py !== null
        ? await runChild(py[0], [...py.slice(1), PY_SCRIPT, ...buildPyArgs(argCfg, mode, opts)], timeoutMs)
        : await runChild('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT, ...buildPsArgs(argCfg, mode, opts)], timeoutMs)
      result.channels = parseChannels(result.stdout)
      writeLog(logMode, py !== null ? 'py' : 'ps1', result)
      return result
    }
    const pending = chain.then(run, run)
    chain = pending.then(() => {}, () => {})
    return pending
  }

  const alertTimeoutMs = (silent = false) =>
    ALERT_TIMEOUT_MS + (sound && !silent ? Math.max(0, soundCount - 1) * 2000 : 0)

  return {
    /** 审批/提问提醒。force=true 绕过离开检测；toast={title,body} 覆盖文案；silent=true 只闪不响。 */
    alert(force = false, toast = null, silent = false) {
      return call('alert', { soundFile, flash, away: onlyWhenAway && !force, kind: 'alert', title: toast?.title, body: toast?.body, silent }, alertTimeoutMs(silent))
    },
    /** 任务完成提示（完成音 + 短闪 3 下）。force=true 绕过离开检测。 */
    done(toast = null, force = false) {
      return call('done', { soundFile: doneSoundFile, flash: flash && doneFlash, away: onlyWhenAway && !force, kind: 'done', title: toast?.title, body: toast?.body }, alertTimeoutMs())
    },
    /** 任务错误提示（错误音 + 短闪 3 下；语义 kind=error，闪烁行为复用 done）。force=true 绕过离开检测。 */
    error(toast = null, force = false) {
      return call('done', { soundFile: errorSoundFile, flash: flash && doneFlash, away: onlyWhenAway && !force, kind: 'error', title: toast?.title, body: toast?.body }, alertTimeoutMs(), 'error')
    },
    /** 撤掉闪烁。 */
    stop() {
      return call('stop', { soundFile: '', flash: false, away: false }, STOP_TIMEOUT_MS)
    },
  }
}