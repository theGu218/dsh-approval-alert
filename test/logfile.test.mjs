import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendLog } from '../lib/logfile.js'

test('appendLog：超 1MB 轮转时对齐换行符，不截断中文或行中间', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-log-test-'))
  try {
    const file = join(dir, 'alert.log')
    // 用 3 字节中文构造略大于 1MB 的日志，确保 KEEP_BYTES(256KB) 切点落在中文中间
    const line = '2026-01-01T00:00:00Z\talert\t测试中文日志内容\n'
    const repeat = Math.ceil((1024 * 1024 + 5000) / Buffer.byteLength(line, 'utf8'))
    writeFileSync(file, line.repeat(repeat), 'utf8')

    appendLog(file, 'TAIL_MARKER\n')
    const content = readFileSync(file, 'utf8')
    assert.ok(!content.includes('\uFFFD'), '轮转后不应出现 UTF-8 替换乱码')
    assert.ok(content.startsWith('2026-01-01T00:00:00Z\t'), '应从完整行首开始')
    assert.ok(content.endsWith('TAIL_MARKER\n'), '应保留最新追加行')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
