/**
 * 自动事件提取：在模型表达之前，从用户消息/工具结果里得到事件。
 * 这是主链路；feel 只作为高歧义场景的补充。
 */

import { applyEvent, classifyMode, observeTask, setMode } from './model.mjs'

const INSULT = /(笨|傻|垃圾|废物|讨厌|闭嘴|滚|烦死|蠢|没用的东西|错得离谱|你不行)/i
const APOLOGY = /(对不起|抱歉|我错了|不好意思|是我没做好)/i
const COMFORT = /(别难过|抱抱|没事的|我在|别怕|辛苦了|歇会儿)/i
const PRAISE = /(谢谢|厉害|真棒|做得好|牛啊|喜欢你|夸|聪明|机智)/i
const SARCASM = /(呵呵|真棒呢|可真行|好厉害哦|真聪明呢|真了不起呢)/i
const FAILURE = /(又错了|搞错|弄错|失败了|不对吧|还是不行)/i

function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || part?.content || ''))
      .join(' ')
  }
  return String(message?.text || '')
}

function seen(state, key) {
  if (state.processedInputs.includes(key)) return true
  state.processedInputs.push(key)
  if (state.processedInputs.length > 100) state.processedInputs.splice(0, state.processedInputs.length - 100)
  return false
}

function targetOf(text) {
  if (/你|您/.test(text)) return '用户'
  return '用户'
}

export function processUserText(state, text, now = Date.now()) {
  const value = String(text || '').trim()
  if (!value) return null
  const key = `turn:${state.turn}:${value.slice(0, 120)}`
  if (seen(state, key)) return null

  const mode = classifyMode(value, state.mode)
  if (mode !== state.mode) setMode(state, mode)

  const target = targetOf(value)
  const base = {
    target,
    targetType: 'person',
    mode,
    note: value.slice(0, 120),
  }

  if (SARCASM.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'praise',
      sincerity: 'sarcasm',
      detected: true,
      intensity: 45,
      sharpness: 60,
    }, now)
  }
  if (INSULT.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'insult',
      malicious: true,
      severity: 40,
      harshness: 40,
      mistakeSeverity: 20,
    }, now)
  }
  if (APOLOGY.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'apology',
      intensity: 40,
      sincerity: 'sincere',
    }, now)
  }
  if (COMFORT.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'comfort',
      intensity: 35,
    }, now)
  }
  if (PRAISE.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'praise',
      intensity: 40,
      sincerity: 'sincere',
    }, now)
  }
  if (FAILURE.test(value)) {
    return applyEvent(state, {
      ...base,
      kind: 'failure',
      taskRelated: true,
      userError: true,
      expectationGap: 50,
      control: 50,
    }, now)
  }
  return null
}

export function processToolError(state, toolName, now = Date.now()) {
  const name = String(toolName || '工具').slice(0, 60)
  const key = `tool:${state.turn}:${name}`
  if (seen(state, key)) return null
  setMode(state, 'work')
  return applyEvent(state, {
    kind: 'failure',
    target: name,
    targetType: 'object',
    taskRelated: true,
    userError: false,
    expectationGap: 35,
    control: 40,
    mode: 'work',
    note: `工具失败：${name}`,
  }, now)
}

export function processMessages(state, messages, now = Date.now()) {
  // decision.messages 可能带整段历史：只处理最后一条 user，避免旧消息每轮重复触发。
  const users = (Array.isArray(messages) ? messages : [])
    .filter((message) => !message?.role || message.role === 'user')
  const last = users[users.length - 1]
  if (!last) return []
  const text = textOf(last)
  const result = processUserText(state, text, now)
  observeTask(state, text, now)
  return result ? [result] : []
}
