import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPsArgs, buildPyArgs, parseChannels } from '../lib/win32.js'

const baseCfg = {
  processName: 'DeepSeek Harness',
  processPath: '',
  sound: true,
  soundCount: 2,
  launchUrl: 'http://127.0.0.1:8080/',
  toast: true,
  occlusion: true,
  flashBrowser: true,
  browserNames: 'chrome,msedge',
}

test('buildPyArgs 与 buildPsArgs：silent=true 时都传禁用声音参数', () => {
  const py = buildPyArgs(baseCfg, 'alert', { soundFile: 'a.wav', flash: true, away: false, silent: true })
  const ps = buildPsArgs(baseCfg, 'alert', { soundFile: 'a.wav', flash: true, away: false, silent: true })
  assert.ok(py.includes('--no-sound'))
  assert.equal(py.filter((x) => x === '--no-sound').length, 1, '不应重复传 --no-sound')
  assert.ok(ps.includes('-NoSound'))
})

test('buildPyArgs：stop 模式保留 --flash-browser 供停止浏览器闪烁', () => {
  const py = buildPyArgs(baseCfg, 'stop', { soundFile: '', flash: false, away: false })
  assert.ok(py.includes('--flash-browser'))
  assert.ok(py.includes('chrome,msedge'))
})

test('buildPsArgs：done 模式附带 -FlashCount 3', () => {
  const ps = buildPsArgs(baseCfg, 'done', { soundFile: 'd.wav', flash: true, away: true })
  assert.ok(ps.includes('-FlashCount'))
  assert.equal(ps[ps.indexOf('-FlashCount') + 1], '3')
  assert.ok(ps.includes('-OnlyWhenAway'))
})

test('parseChannels：按行前缀解析 sound / flash / toast', () => {
  const ch = parseChannels('no-window\r\nsound:ok\r\ntoast:fail\r\n')
  assert.deepEqual(ch, { sound: 'sound:ok', flash: 'no-window', toast: 'toast:fail' })
  assert.deepEqual(parseChannels('skipped-focused'), { sound: '', flash: 'skipped-focused', toast: '' })
})
