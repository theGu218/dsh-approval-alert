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
        let slice = buf.subarray(Math.max(0, buf.length - KEEP_BYTES))
        // 对齐到下一个换行符，避免截断在行中间或 UTF-8 多字节字符中间
        if (buf.length > KEEP_BYTES) {
          const nl = slice.indexOf(0x0a)
          if (nl !== -1 && nl + 1 < slice.length) slice = slice.subarray(nl + 1)
        }
        writeFileSync(file, slice)
      }
    } catch {
      /* 轮转失败就继续追加 */
    }
    appendFileSync(file, line, 'utf8')
  } catch {
    /* 日志写不进去不能影响提醒 */
  }
}