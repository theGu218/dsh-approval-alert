/**
 * 诊断日志追加 + 简易轮转：超过 1MB 时只保留末尾 256KB。
 * 日志失败绝不影响主流程（一切 try/catch 吞掉）。
 */
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const MAX_BYTES = 1024 * 1024
const KEEP_BYTES = 256 * 1024

export function appendLog(file, line) {
  if (file === '') return
  try {
    mkdirSync(dirname(file), { recursive: true })
    try {
      const st = statSync(file)
      if (st.size > MAX_BYTES) {
        const buf = readFileSync(file)
        writeFileSync(file, buf.subarray(Math.max(0, buf.length - KEEP_BYTES)))
      }
    } catch {
      /* 轮转失败就继续追加 */
    }
    appendFileSync(file, line, 'utf8')
  } catch {
    /* 日志写不进去不能影响提醒 */
  }
}