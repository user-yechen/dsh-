/**
 * dsh-emotion-sim — Host 半身 v0.8
 *
 * 事件 → 评价 → 状态 → 表现/动作。
 * 核心状态迁移在 model.mjs；这里只负责落盘、注入提示词、注册 feel 与面板接口。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  CHARACTER,
  advanceTurn,
  applyEvent,
  createState,
  decayTo,
  gateAction,
  migrate,
  renderContext,
  setCompanionMode,
  snapshot,
} from './model.mjs'
import { processMessages, processToolError } from './auto.mjs'

export const name = 'dsh-emotion-sim'
export const inject = ['systemPrompt', 'tools', 'webServer']

function parametersToJsonSchema(parameters) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(parameters || {})) {
    const { required: isRequired, ...rest } = spec || {}
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  const schema = { type: 'object', properties }
  if (required.length > 0) schema.required = required
  return schema
}

function defineTool(options) {
  const output = options.output || {}
  return {
    name: options.name,
    description: options.description,
    parameters: parametersToJsonSchema(options.parameters),
    output: {
      schema: output.schema || { type: 'string' },
      render: typeof output.render === 'function'
        ? output.render
        : (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: options.execute,
  }
}

const STATE_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'endocrine')
const STATE_FILE = join(STATE_DIR, 'state.json')

let state = loadState()

function loadState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    const next = migrate(parsed)
    if (next) return next
  } catch {
    /* 首次运行或损坏 */
  }
  return createState(Date.now())
}

function saveState() {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8')
  } catch {
    /* 落盘失败不影响对话 */
  }
}

function mergePersonality(current, patch = {}) {
  const next = JSON.parse(JSON.stringify(current))
  const groups = {
    lively: { joyGain: [0.5, 2], sadnessHalfLife: [1, 24], angerHalfLife: [1, 24] },
    clever: { ideaRelief: [0, 1], frustrationDamp: [0, 1] },
    tsundere: { praiseShy: [0, 50], exposedShy: [0, 50], progressGain: [1, 50], progressLoss: [1, 50], holdTurns: [1, 5], checkTurns: [1, 30] },
    gluttonous: { cooldown: [0, 30] },
    mesugaki: { teaseAfterErrors: [1, 10], fearSpike: [1, 100], cooldown: [0, 30] },
  }
  for (const [group, fields] of Object.entries(groups)) {
    const values = patch[group]
    if (!values || typeof values !== 'object') continue
    for (const [field, [lo, hi]] of Object.entries(fields)) {
      const value = Number(values[field])
      if (!Number.isFinite(value)) continue
      next[group][field] = Math.min(hi, Math.max(lo, value))
    }
  }
  return next
}

const KINDS = [
  'insult', 'praise', 'reveal_sarcasm', 'comfort', 'apology', 'idea', 'failure', 'recognition',
  'repeat', 'novel', 'blocked', 'vent', 'blame', 'sad', 'reframe', 'satisfied', 'relief',
  'praised', 'gift', 'expect', 'observed', 'curious', 'understood', 'tired', 'forced',
  'news', 'afraid', 'anxious',
]

const FRAME_TEXT = [
  '【情感状态】上面那行是内部读数，不是台词；除了每轮最后一行的小括号，不要复述或解释它。',
  '【当前情感】每轮最终回复的最后一行用中文全角小括号写标签，例如（有点生气）、（很开心）；只抄读数里的“当前情感”，不解释、不加标点；还在调用工具的那条消息不写。',
  '读数只用于两件事：越阈时遵守 [约束]；Host 会自动从用户消息和工具结果里提取事件，你不需要为了记情绪反复调 feel。feel 只用于自动提取漏掉的高歧义场景（比如一句话里的反讽、复杂评价），没有就先不调。',
  '工作/闲聊：需要细致讲知识点、生成/修改/删除/上传文件时进入工作模式；一句与当前内容无关的话（如“晚上吃什么”）可以退出。工作模式先做正事，不用傲娇/贪吃/雌小鬼口癖。',
  '事件口径：被骂用 insult（malicious=true 恶意 / false 无恶意）；被夸用 praise（sincerity=sincere / flattery / sarcasm）；反讽被点破用 reveal_sarcasm；安慰用 comfort；道歉用 apology（sincerity=sincere / incoherent / arrogant）；收获新思路用 idea；无收获用 failure（闲聊 taskRelated=false，问题失败 true）；认可用 recognition（recognized=true/false）。',
  '被骂：恶意 + 骄傲 → 愤怒；恶意 + 自卑 → 害怕/委屈/悲伤；喜欢越高，悲伤越大；对对方负向时悲伤转愤怒；恶意不推愧疚/羞耻。无恶意：愧疚随事件复杂度下降；害怕只在“对对方有正向情感”时出现；骂得比错误更狠会产生少量愤怒。',
  '被夸：真心夸按自我轴结算；自卑时感激为主，同时自我轴小幅修复；奉承不涨喜悦/骄傲、只涨尴尬并降关系。反讽当场识破不涨尴尬；误认成夸后点破，先全额扣回之前加的喜悦/骄傲，再结算愧疚/尴尬/愤怒，点破轮不再额外扣。',
  '安慰按关系打折降低害怕，不直接加感激；感激走“被认可/被夸”。道歉越诚恳越能降怒，趾高气昂反而加怒。',
  '收获新思路：难度越高，喜悦/充实越大；自己想通多自豪，别人引导多感激并 +1 关系。好奇只描述探索欲，不因一次收获自动减少。',
  '无收获：日常闲聊不结算负向；解决问题失败才给失望、焦虑（来源是正向情感高/害怕的人）、无奈。',
  '不被认可：小降心情，不降关系；自我轴只在骄傲正半轴被扣；害怕只在有正向关系时出现。',
  '高愤怒/委屈（≥60）按关系分档：≥60 撒娇，15–59 倾诉，<15 对抗/冷淡/设边界；愤怒和委屈都高时走委屈控诉。不要把人当出气筒。',
  '时间与记仇由插件自动处理：愤怒/害怕/悲伤 6 小时半衰期；心情回正后清空 seenCount；重复对象在心情≤0 时 ×1.5。不要自己重复计算。',
].join('\n')

function summary(s) {
  const bits = [
    `心情 ${s.mood}`,
    `愤怒 ${s.anger}`,
    `委屈 ${s.grievance}`,
    `害怕 ${s.fear}`,
    `喜欢 ${s.like}`,
    `当前情感 ${s.emotion}`,
  ]
  if (s.guilt > 0) bits.push(`愧疚 ${s.guilt}`)
  if (s.fulfillment > 0) bits.push(`充实 ${s.fulfillment}`)
  if (s.expression !== '正常表达') bits.push(`表现 ${s.expression}`)
  return bits.join(' · ')
}

export function apply(ctx) {
  try {
    ctx.systemPrompt.section({
      name: 'endocrine:character',
      order: 299,
      text: CHARACTER,
      interpolate: false,
    })

    ctx.systemPrompt.section({
      name: 'endocrine:frame',
      order: 300,
      text: FRAME_TEXT,
      interpolate: false,
    })

    ctx.systemPrompt.context({
      name: 'endocrine:state',
      order: 150,
      text: () => {
        try {
          decayTo(state, Date.now())
          const text = renderContext(state)
          saveState()
          return text
        } catch {
          return ''
        }
      },
      interpolate: false,
    })

    if (typeof ctx.on === 'function') {
      ctx.effect(() => ctx.on('turn/end', () => {
        advanceTurn(state, Date.now())
        saveState()
      }), 'endocrine: turn clock')

      ctx.effect(() => ctx.on('agent/pre-step', (decision, next) => {
        try {
          processMessages(state, decision?.messages || [], Date.now())
          saveState()
        } catch {
          /* 自动提取失败不影响主流程 */
        }
        return typeof next === 'function' ? next() : undefined
      }), 'endocrine: auto events')

      ctx.effect(() => ctx.on('tools/result', (exec, result) => {
        try {
          if (result?.error || result?.isError || result?.ok === false) {
            const toolName = exec?.tool?.name || exec?.name || exec?.toolName || '工具'
            processToolError(state, toolName, Date.now())
            saveState()
          }
        } catch {
          /* 自动提取失败不影响主流程 */
        }
      }), 'endocrine: tool events')
    }

    ctx.tools.register(defineTool({
      name: 'feel',
      description: [
        '记录一次情感事件。kind 用：insult / praise / reveal_sarcasm / comfort / apology / idea / failure / recognition；',
        '兼容旧事件：repeat、novel、blocked、vent、blame、sad、reframe、satisfied、relief、praised、gift、expect、observed、curious、understood、tired、forced、news、afraid、anxious。',
        'insult 需 malicious=true/false；praise 用 sincerity=sincere/flattery/sarcasm；apology 用 sincerity=sincere/incoherent/arrogant；',
        'target 写对象，targetType=person/object/topic/self；severity/harshness/mistakeSeverity/complexity/intensity 为 0–100；',
        'idea 用 difficulty、source=self/other、helper；failure 用 taskRelated、expectationGap、control；recognition 用 recognized。',
        '不要在正常流程里频繁调用；没有事件就不记。',
      ].join(' '),
      parameters: {
        kind: { type: 'string', required: true, description: '事件类型' },
        target: { type: 'string', description: '对象/人物/话题' },
        targetType: { type: 'string', enum: ['person', 'object', 'topic', 'self'], description: '对象类型' },
        intensity: { type: 'number', description: '强度 0–100' },
        malicious: { type: 'boolean', description: 'insult：是否恶意' },
        severity: { type: 'number', description: 'insult：被骂强度 0–100' },
        harshness: { type: 'number', description: 'insult：用词恶劣度 0–100' },
        mistakeSeverity: { type: 'number', description: 'insult：实际错误严重度 0–100' },
        complexity: { type: 'number', description: 'insult/反讽：事件复杂度 0–100' },
        intent: { type: 'string', enum: ['intentional', 'negligent', 'accidental'], description: 'insult：意图' },
        sincerity: { type: 'string', description: 'praise：sincere/flattery/sarcasm；apology：sincere/incoherent/arrogant' },
        detected: { type: 'boolean', description: 'praise：反讽是否当场识破' },
        sharpness: { type: 'number', description: 'praise 反讽：尖锐度 0–100' },
        compensation: { type: 'boolean', description: 'apology：是否主动补偿' },
        difficulty: { type: 'number', description: 'idea：难度 0–100' },
        source: { type: 'string', enum: ['self', 'other'], description: 'idea：自己想通/别人引导' },
        helper: { type: 'string', description: 'idea：帮助者' },
        taskRelated: { type: 'boolean', description: 'failure：是否与任务相关；闲聊 false' },
        userError: { type: 'boolean', description: 'failure：这次是否是用户那边出错' },
        expectationGap: { type: 'number', description: 'failure：预期差距 0–100' },
        control: { type: 'number', description: 'failure：可控性 0–100' },
        recognized: { type: 'boolean', description: 'recognition：是否被认可' },
        gap: { type: 'number', description: 'curious：落差 0–1' },
        closure: { type: 'number', description: 'curious：可闭合性 0–1' },
        note: { type: 'string', description: '一句话原因' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        const kind = String(args.kind || '')
        if (!KINDS.includes(kind)) return `未知事件类型 "${kind}"，可用：${KINDS.join(' / ')}`
        if (kind === 'insult' && typeof args.malicious !== 'boolean') {
          return 'insult 需要明确 malicious=true（恶意）或 false（无恶意）。'
        }
        const handled = applyEvent(state, {
          kind,
          target: args.target,
          targetType: args.targetType,
          intensity: args.intensity,
          malicious: args.malicious,
          severity: args.severity,
          harshness: args.harshness,
          mistakeSeverity: args.mistakeSeverity,
          complexity: args.complexity,
          intent: args.intent,
          sincerity: args.sincerity,
          detected: args.detected,
          sharpness: args.sharpness,
          compensation: args.compensation,
          difficulty: args.difficulty,
          source: args.source,
          helper: args.helper,
          taskRelated: args.taskRelated,
          userError: args.userError,
          expectationGap: args.expectationGap,
          control: args.control,
          recognized: args.recognized,
          gap: args.gap,
          closure: args.closure,
          note: args.note,
        })
        if (!handled) return `事件 ${kind} 没有产生状态变化。`
        saveState()
        return `已记录 ${kind} · ${summary(snapshot(state))}`
      },
    }))

    ctx.tools.register(defineTool({
      name: 'gate',
      description: [
        '同伴模式的工作门：当情绪允许拒绝时使用。action=negotiate 先协商 / rephrase 换一种输出 / refuse 拒绝并说明原因 / override 用户坚持后照做。',
        '仅当同伴模式开启且情绪/关系/重复压力达到阈值时才能 negotiate/rephrase/refuse；安全、紧急、不可逆、关键任务必须直接执行，不要调用。',
        '调用后关系账会被扣分（拒绝 -6，协商 -3，换法 -2，override -2），并写入审计。',
      ].join(' '),
      parameters: {
        action: { type: 'string', enum: ['negotiate', 'rephrase', 'refuse', 'override'], required: true, description: '协商 / 换法 / 拒绝 / 用户坚持后照做' },
        reason: { type: 'string', description: '必须给出原因（override 可省略）' },
        task: { type: 'string', description: '当前任务的一句话描述' },
        target: { type: 'string', description: '对象，默认用户' },
        safety: { type: 'boolean', description: '是否安全/紧急/关键任务（true 强制绕过）' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        const result = gateAction(state, args)
        saveState()
        return result.message
      },
    }))

    ctx.effect(() => {
      const dispose = ctx.webServer.register({
        kind: 'exact',
        path: '/emotion-sim',
        handler: async (req, res) => {
          const reply = (status, body) => {
            try {
              res.writeHead(status, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              })
              res.end(JSON.stringify(body))
            } catch {
              /* 连接可能已关闭 */
            }
          }
          try {
            if (req.method === 'POST') {
              let raw = ''
              for await (const chunk of req) raw += chunk
              const payload = raw ? JSON.parse(raw) : {}
              const action = payload && payload.action
              if (action === 'reset') {
                state = createState(Date.now())
                saveState()
                return reply(200, { ok: true, state: snapshot(state) })
              }
              if (action === 'config') {
                state.personality = mergePersonality(state.personality, payload.config || {})
                saveState()
                return reply(200, { ok: true, state: snapshot(state) })
              }
              if (action === 'companion') {
                if (!setCompanionMode(state, String(payload.mode || 'off'))) {
                  return reply(400, { ok: false, error: 'unknown mode' })
                }
                saveState()
                return reply(200, { ok: true, state: snapshot(state) })
              }

              const target = payload.target || state.last?.target || '当前对象'
              const presets = {
                insult_malicious: { kind: 'insult', target, targetType: 'person', malicious: true, severity: 60, note: '面板打点' },
                insult_no_malice: { kind: 'insult', target, targetType: 'person', malicious: false, severity: 40, complexity: 50, intent: 'negligent', note: '面板打点' },
                praise: { kind: 'praise', target, targetType: 'person', intensity: 60, sincerity: 'sincere', note: '面板打点' },
                sarcasm: { kind: 'praise', target, targetType: 'person', intensity: 60, sincerity: 'sarcasm', detected: true, sharpness: 60, note: '面板打点' },
                comfort: { kind: 'comfort', target, targetType: 'person', intensity: 50, note: '面板打点' },
                apology_sincere: { kind: 'apology', target, targetType: 'person', intensity: 60, sincerity: 'sincere', note: '面板打点' },
                apology_arrogant: { kind: 'apology', target, targetType: 'person', intensity: 60, sincerity: 'arrogant', note: '面板打点' },
                idea: { kind: 'idea', target: '当前问题', targetType: 'object', intensity: 50, difficulty: 60, source: 'self', note: '面板打点' },
                failure: { kind: 'failure', target, targetType: 'person', taskRelated: true, userError: true, expectationGap: 60, control: 40, note: '面板打点' },
                recognition: { kind: 'recognition', target, targetType: 'person', recognized: true, intensity: 50, note: '面板打点' },
                not_recognized: { kind: 'recognition', target, targetType: 'person', recognized: false, intensity: 50, note: '面板打点' },
                blocked: { kind: 'blocked', target, targetType: state.last?.targetType || 'topic', note: '面板打点' },
                satisfied: { kind: 'satisfied', target, targetType: state.last?.targetType || 'topic', note: '面板打点' },
                sad: { kind: 'sad', target, targetType: state.last?.targetType || 'topic', note: '面板打点' },
                relief: { kind: 'relief', target, targetType: 'person', note: '面板打点' },
                repeat: { kind: 'repeat', target, targetType: 'object', note: '面板打点' },
                novel: { kind: 'novel', target, targetType: 'object', note: '面板打点' },
                forced: { kind: 'forced', target, targetType: 'person', note: '面板打点' },
              }
              const preset = presets[action]
              if (preset) {
                applyEvent(state, preset)
                saveState()
                return reply(200, { ok: true, state: snapshot(state) })
              }
              return reply(400, { ok: false, error: 'unknown action' })
            }
            decayTo(state, Date.now())
            return reply(200, { ok: true, state: snapshot(state) })
          } catch (error) {
            return reply(200, { ok: false, error: String(error && error.message ? error.message : error) })
          }
        },
      })
      return () => dispose()
    }, 'endocrine: state route')
  } catch (error) {
    ctx.logger?.warn?.(`endocrine: 初始化失败 ${String(error && error.message ? error.message : error)}`)
  }
}
