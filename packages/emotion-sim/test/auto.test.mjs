import assert from 'node:assert/strict'
import { test } from 'node:test'

import { processMessages, processToolError, processUserText } from '../auto.mjs'
import { createState, renderContext } from '../model.mjs'

const now = Date.now()

test('自动提取：被夸/被骂进入状态，不再依赖 feel', () => {
  const praised = createState(now)
  const result = processUserText(praised, '谢谢你，今天做得真棒', now)
  assert.ok(result)
  assert.ok(praised.mood > 0)
  assert.ok(praised.tsundereProgress > 0)

  const insulted = createState(now)
  processUserText(insulted, '你真笨，这都做不好', now)
  assert.ok(insulted.anger > 0)
  assert.ok(insulted.objects['用户'])
})

test('自动模式：工作关键词进入 work，无关闲聊退出', () => {
  const s = createState(now)
  processUserText(s, '帮我解释一下这个报错的原理，再修改文件', now)
  assert.equal(s.mode, 'work')
  processUserText(s, '晚上吃什么', now + 1000)
  assert.equal(s.mode, 'chat')
})

test('自动提取去重：同一轮同一句只记一次', () => {
  const s = createState(now)
  assert.ok(processUserText(s, '谢谢，真棒', now))
  assert.equal(processUserText(s, '谢谢，真棒', now), null)
  assert.equal(s.events, 1)
})

test('自动工具失败：进入工作模式并记 failure', () => {
  const s = createState(now)
  processToolError(s, 'write_file', now)
  assert.equal(s.mode, 'work')
  assert.ok(s.disappointment > 0)
  assert.equal(processToolError(s, 'write_file', now), null)
})

test('工作模式不触发贪吃/傲娇口癖', () => {
  const s = createState(now)
  s.mode = 'work'
  s.mood = 50
  s.gluttonyCooldown = 0
  s.tsundereProgress = 100
  s.tsundereReadyTurn = 0
  const context = renderContext(s, now)
  assert.ok(context.includes('认真模式'))
  assert.ok(!context.includes('好想吃'))
  assert.ok(!context.includes('傲娇状态'))
})

test('processMessages 只处理 user 消息', () => {
  const s = createState(now)
  processMessages(s, [
    { role: 'assistant', content: [{ type: 'text', text: '谢谢，真棒' }] },
    { role: 'user', content: [{ type: 'text', text: '谢谢，真棒' }] },
  ], now)
  assert.equal(s.events, 1)
})

test('自动任务账：同类请求重复计数', () => {
  const s2 = createState(now)
  processMessages(s2, [{ role: 'user', content: '帮我总结一下' }], now)
  processMessages(s2, [{ role: 'user', content: '再总结一次' }], now + 1000)
  assert.equal(s2.behavior.summarize.n, 2)
})
