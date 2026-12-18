// 真机冒烟：走 lib/win32.js 完整链路（Python 探测 → spawn → 结果）。
// 会真实播放 alert / done / error 三声提示音！用法：node tools/smoke-backend.mjs
import { fileURLToPath } from 'node:url'
import { createWin32Backend } from '../lib/win32.js'

const backend = createWin32Backend({
  processName: 'DeepSeek Harness',
  sound: true,
  flash: true,
  soundFile: fileURLToPath(new URL('../sounds/alert.wav', import.meta.url)),
  doneSoundFile: fileURLToPath(new URL('../sounds/done.wav', import.meta.url)),
  errorSoundFile: fileURLToPath(new URL('../sounds/error.wav', import.meta.url)),
  onlyWhenAway: true,
  logFile: '',
})

for (const mode of ['alert', 'done', 'error', 'stop']) {
  const result = await backend[mode]()
  console.log(mode, JSON.stringify(result))
}