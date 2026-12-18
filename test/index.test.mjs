import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAbsolute, join } from 'node:path'
import { buildAlertToast, readConfig, resolveSound, turnEndNotification } from '../index.js'

test('readConfig：默认值（onlyWhenAway/doneAlert/errorAlert 默认开）', () => {
  const cfg = readConfig({})
  assert.equal(cfg.graceMs, 4000)
  assert.equal(cfg.repeatMs, 30000)
  assert.equal(cfg.sound, true)
  assert.equal(cfg.flash, true)
  assert.equal(cfg.onlyWhenAway, true)
  assert.equal(cfg.doneAlert, true)
  assert.equal(cfg.doneFlash, true)
  assert.equal(cfg.errorAlert, true)
  assert.equal(cfg.escalateMs, 60000)
  assert.equal(cfg.toast, true)
  assert.equal(cfg.occlusion, true)
  assert.equal(cfg.flashBrowser, false)
  assert.equal(cfg.launchUrl, '')
  assert.equal(cfg.processName, 'DeepSeek Harness')
  assert.equal(cfg.soundFile, '')
  assert.equal(cfg.doneSoundFile, '')
  assert.equal(cfg.errorSoundFile, '')
})

test('readConfig：显式关闭与非法值回退', () => {
  const cfg = readConfig({ onlyWhenAway: false, errorAlert: false, doneAlert: false, graceMs: 'abc', repeatMs: -5, graceMs2: 1 })
  assert.equal(cfg.onlyWhenAway, false)
  assert.equal(cfg.errorAlert, false)
  assert.equal(cfg.doneAlert, false)
  assert.equal(cfg.graceMs, 4000, '非法值回退默认')
  assert.equal(cfg.repeatMs, 0, '负数 clamp 到 0')
  assert.equal(readConfig({ graceMs: 999999999 }).graceMs, 600000, '上限 10 分钟')
  assert.equal(readConfig(null).processName, 'DeepSeek Harness')
})

test('resolveSound：空值回退、相对路径基于 sounds/、绝对路径直通', () => {
  assert.equal(resolveSound('', 'fb'), 'fb')
  assert.equal(resolveSound(undefined, 'fb'), 'fb')
  const rel = resolveSound('x.wav', 'fb')
  assert.ok(isAbsolute(rel))
  assert.ok(rel.endsWith(join('sounds', 'x.wav')))
  assert.equal(resolveSound('D:\\sounds\\my.wav', 'fb'), 'D:\\sounds\\my.wav')
})

const subs = new Set(['sub-1'])
const end = (kind) => ({ type: 'turn/end', data: { turn: 1, reason: { kind } } })

test('turnEndNotification：completed→done，error→error，aborted/blocked/未知→静默', () => {
  assert.equal(turnEndNotification({ id: 'main' }, end('completed'), subs), 'done')
  assert.equal(turnEndNotification({ id: 'main' }, end('error'), subs), 'error')
  assert.equal(turnEndNotification({ id: 'main' }, end('aborted'), subs), null)
  assert.equal(turnEndNotification({ id: 'main' }, end('blocked'), subs), null)
  assert.equal(turnEndNotification({ id: 'main' }, { type: 'turn/end', data: {} }, subs), null)
  assert.equal(turnEndNotification({ id: 'main' }, { type: 'turn/start' }, subs), null)
})

test('turnEndNotification：子代理会话不提示', () => {
  assert.equal(turnEndNotification({ id: 'sub-1' }, end('completed'), subs), null)
  assert.equal(turnEndNotification({ id: 'sub-1' }, end('error'), subs), null)
  assert.equal(turnEndNotification({}, end('completed'), subs), 'done', '无 id 时按主会话处理')
})

test('turnEndNotification：doneAlert/errorAlert 分别控制', () => {
  assert.equal(turnEndNotification({ id: 'm' }, end('completed'), subs, { doneAlert: false }), null)
  assert.equal(turnEndNotification({ id: 'm' }, end('error'), subs, { doneAlert: false }), 'error')
  assert.equal(turnEndNotification({ id: 'm' }, end('error'), subs, { errorAlert: false }), null)
  assert.equal(turnEndNotification({ id: 'm' }, end('completed'), subs, { errorAlert: false }), 'done')
})

test('buildAlertToast：区分工具审批、纯提问、混合与空信息', () => {
  const titles = new Map([['s1', '修复登录']])
  assert.deepEqual(buildAlertToast({ sids: ['s1'], tools: ['bash'], kinds: ['approval'] }, titles), {
    body: '会话《修复登录》；bash 请求批准',
  })
  assert.deepEqual(buildAlertToast({ sids: ['s1'], tools: [], kinds: ['question'] }, titles), {
    body: '会话《修复登录》；有提问等你回复',
  })
  assert.deepEqual(buildAlertToast({ sids: [], tools: [], kinds: ['question'] }, titles), {
    body: '有提问等你回复',
  })
  assert.deepEqual(buildAlertToast({ sids: ['s1'], tools: ['edit'], kinds: ['approval', 'question'] }, titles), {
    body: '会话《修复登录》；edit 请求批准；有提问等你回复',
  })
  assert.equal(buildAlertToast({ sids: ['unknown'], tools: [], kinds: ['approval'] }, titles), null)
  assert.equal(buildAlertToast(null, titles), null)
})