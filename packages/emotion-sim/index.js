/**
 * dsh-emotion-sim — 情感模拟（轴 / 链 / 开关 / 联动 + 无聊与好奇）
 *
 * 与《命运推演》第八章保持一致：
 *   轴   —— 喜欢↔讨厌，腻只是其中一个推手（唯一内生、无需新信息）
 *   链   —— 阻断 → 急 → 烦躁 → 怒；怒的落点是「链上最后一个可触及节点」
 *   开关 —— 悲是问题还开着；重述即闭合，半信就够
 *   无聊 —— 心情不好的一种，渴望新鲜感；属于情绪轴，不新增位置。
 *           强度 = 当前可选项里最不腻的那一个的耗尽度 B = min d(a)。
 *   好奇 —— 连续量，0 = 不感兴趣；好奇 ≈ 落差 × 可闭合性。
 *           弄明白了是「清零事件」，不是自由衰减。
 * 另记两个节点（怕/焦虑）与一个他者（羞），只观测不接线。
 *
 * 设计守则：
 *   1. 状态是历史的确定性函数，无随机数。
 *   2. 注入「约束」而不是「心情」。
 *   3. 只接行为线：腻越阈 → 避让；无聊越阈 → 换目标或提议休息；
 *      好奇越阈 → 追问/展开；烦躁无落点 → 禁止迁怒。
 *   4. 两本账：对象账（关系）与行为账（动作）。被强迫只降关系账。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-emotion-sim'
export const inject = ['systemPrompt', 'tools', 'webServer']

// ------------------------------------------------------------------ 工具定义
// 不 import '@deepseek-ai/dsh-tools'：以本地目录安装时，裸包名会从插件目录向上找
// node_modules，解析不到 dsh 安装里的包（ERR_MODULE_NOT_FOUND）。这里内联一个
// 等价的最小实现：把参数 DSL 转成 JSON Schema，并补齐 output { schema, render }，
// 这正是 tools.register() 校验的两个必填项。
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

// ------------------------------------------------------------------ 旋钮
const KNOB = {
  // 腻 = 耗尽度 d = n / (n + V)：暴露让 d 涨，未接触量 V 把 d 稀释。
  // 文档里 d 与增益 g 是同一过程的两个投影；插件只用 d，因为行为看的是 d。
  spaceDefault: 12,     // 每个对象/动作默认的未接触量 V
  novelPerUnit: 6,      // 一次「换材料」给 V 加多少（稀释）
  valencePerSat: 0.05,  // 一次「腻」把位置往讨厌推多少
  valenceSatFloor: -0.6, // 腻单独最多推到哪：再往下要靠伤害或失望
  valenceRepair: 0.2,   // 一次成功重述把位置往回拉多少
  tauSat: 6 * 3600e3,
  tauScar: 7 * 24 * 3600e3,
  tauArousal: 20 * 60e3,
  tauEnergy: 3 * 3600e3,
  tauUrge: 8 * 60e3,    // 急：8 分钟散掉
  tauIrritation: 2 * 3600e3,
  tauRage: 40 * 60e3,
  // 情绪价：高兴（+）↔ 难过（−）。没有未闭合的损失时，2 小时回到平静。
  tauMood: 2 * 3600e3,
  moodGriefDrag: 5,     // 每有一处未闭合的损失，回归时间常数 ×(1+5n)
  moodSatisfied: 0.6,   // 满足事件往正向推多少（大幅奖励）
  moodLoss: 0.5,        // 损失事件往负向推多少
  moodRepair: 0.2,      // 重述闭合后往回拉多少
  energyStart: 100,
  energyPerUnit: 1.5,
  energyBudgetThreshold: 35,
  satThreshold: 0.7,    // 对象腻越阈（口径换成 d 后同量级）
  irritationNoTarget: 0.7,
  valenceHate: -0.5,
  moodPositive: 0.5,    // 高兴越阈：允许收尾
  moodNegative: -0.5,   // 难过越阈：收敛输出
  // 自豪：需要评价者，现设为外部（收到夸赞与认可）
  tauPride: 6 * 3600e3,
  pridePraise: 0.35,
  prideThreshold: 0.5,
  // 感激：外部给予 × 非应得 × 善意归因 ÷ 依赖
  tauGratitude: 24 * 3600e3,
  gratitudeGain: 0.4,
  gratitudeToLiking: 0.3,
  fearFromDependence: 0.12,
  // 期待：贴现率上调
  tauAnticipation: 2 * 3600e3,
  anticipationGain: 0.3,
  // 行为账：无聊与好奇
  actionSatRef: 0.6,      // 「这类动作腻了」的提示线
  boredomRef: 0.5,        // 无聊提示线（B = 最不腻的那个选项的耗尽度）
  altGap: 0.2,            // 替代动作要明显更生，才建议换
  repeatTell: 3,          // 同一动作做到几次，可以直说「这个我们做过」
  curiosityRef: 0.35,     // 好奇提示线
  curiosityGain: 1,
  curiosityClosure: 0.15, // 弄明白之后回落到原来的多少（清零事件）
  tauCuriosity: 6 * 3600e3,
  maxTopics: 24,
  maxActions: 24,
}

const STATE_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'endocrine')
const STATE_FILE = join(STATE_DIR, 'state.json')

// ------------------------------------------------------------------ 状态
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const round2 = (v) => Number(v.toFixed(2))

function emptyState(now) {
  return {
    v: 5,
    t: now,
    energy: KNOB.energyStart,
    mood: 0,           // 情绪轴：高兴(+) ↔ 难过(−)
    pride: 0,          // 自豪（外部评价）
    gratitude: 0,      // 感激
    anticipation: 0,   // 期待
    curiosity: 0,      // 好奇：连续量，0 = 不感兴趣
    topics: {},        // 对象账：key -> { n, v, valence, last }
    actions: {},       // 行为账：key -> { n, v, hits, last }
    urge: 0,           // 急
    irritation: 0,     // 烦躁
    rage: 0,           // 怒
    rageTarget: null,
    grief: {},         // 开关：key -> { state: 'open' | 'closed', at, note }
    fear: 0,
    anxiety: 0,
    shame: 0,
    observed: false,
    events: 0,
    last: null,
  }
}

/**
 * 状态迁移。改 schema 不应该清空历史：疤的衰减常数是 7 天，
 * 每升一次版本就归零，等于永远观测不到长期项。
 * 已知旧版：v2（无 mood）、v3（无 pride/gratitude/anticipation）、v4（无 actions/curiosity）。
 */
function migrate(parsed) {
  if (!parsed || typeof parsed !== 'object') return null
  const version = Number(parsed.v)
  if (version === 5) {
    parsed.actions = parsed.actions || {}
    parsed.curiosity = Number(parsed.curiosity ?? 0)
    for (const topic of Object.values(parsed.topics || {})) {
      if (!Number.isFinite(Number(topic.v))) topic.v = KNOB.spaceDefault
    }
    return parsed
  }
  if (version !== 2 && version !== 3 && version !== 4) return null
  const base = emptyState(Number(parsed.t) || Date.now())
  const next = {
    ...base,
    ...parsed,
    v: 5,
    topics: parsed.topics || {},
    grief: parsed.grief || {},
    actions: {},
    curiosity: 0,
    events: Number(parsed.events || 0),
  }
  for (const topic of Object.values(next.topics)) {
    if (!Number.isFinite(Number(topic.v))) topic.v = KNOB.spaceDefault
  }
  return next
}

function loadState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    const next = migrate(parsed)
    if (next) return next
  } catch {
    /* 首次运行或损坏：从空开始 */
  }
  return emptyState(Date.now())
}

let state = loadState()

function saveState() {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8')
  } catch {
    /* 落盘失败不影响对话 */
  }
}

/** 时间衰减。确定性：只依赖 state.t 与 now。 */
function decayTo(now) {
  const dt = Math.max(0, now - state.t)
  if (dt === 0) return
  const d = (tau) => Math.exp(-dt / tau)

  state.energy = clamp(KNOB.energyStart - (KNOB.energyStart - state.energy) * d(KNOB.tauEnergy), 0, 100)
  // 情绪价回归平静；未闭合的损失会把回归拖慢（开关控制时间常数）
  const drag = 1 + openGriefs().length * KNOB.moodGriefDrag
  state.mood = clamp(state.mood * d(KNOB.tauMood * drag), -1, 1)
  state.pride *= d(KNOB.tauPride)
  state.gratitude *= d(KNOB.tauGratitude)
  state.anticipation *= d(KNOB.tauAnticipation)
  state.urge *= d(KNOB.tauUrge)
  state.irritation *= d(KNOB.tauIrritation)
  state.rage *= d(KNOB.tauRage)
  state.fear *= d(KNOB.tauArousal)
  state.anxiety *= d(KNOB.tauArousal)
  state.shame *= d(KNOB.tauArousal)
  // 好奇：这里的慢衰减只是兜底；真正的清零是 understood 事件
  state.curiosity *= d(KNOB.tauCuriosity)

  for (const key of Object.keys(state.topics)) {
    const topic = state.topics[key]
    topic.n *= d(KNOB.tauSat)
    // 位置缓慢回归中性（疤：慢得多）
    topic.valence *= d(KNOB.tauScar)
    if (topic.n < 0.05 && Math.abs(topic.valence) < 0.02) delete state.topics[key]
  }

  for (const key of Object.keys(state.actions)) {
    const action = state.actions[key]
    action.n *= d(KNOB.tauSat)
    if (action.n < 0.05) delete state.actions[key]
  }
  state.t = now
}

function topicOf(raw) {
  const text = String(raw || '').trim().toLowerCase().slice(0, 40)
  return text || '未命名'
}

function actionOf(raw) {
  const text = String(raw || '').trim().slice(0, 40)
  return text || '未命名动作'
}

function touchTopic(key) {
  if (!state.topics[key]) {
    state.topics[key] = { n: 0, v: KNOB.spaceDefault, valence: 0, last: Date.now() }
  }
  state.topics[key].last = Date.now()
  return state.topics[key]
}

function touchAction(key) {
  if (!state.actions[key]) {
    state.actions[key] = { n: 0, v: KNOB.spaceDefault, hits: 0, last: Date.now() }
  }
  state.actions[key].last = Date.now()
  return state.actions[key]
}

/** 耗尽度：腻的位置口径，0 = 完全没碰过，趋近 1 = 熟透。 */
function depletionOf(entry) {
  const n = Math.max(0, Number(entry && entry.n) || 0)
  const v = Math.max(1, Number(entry && entry.v) || KNOB.spaceDefault)
  return clamp(n / (n + v), 0, 0.999)
}

/**
 * 无聊 = 可选项里最不腻的那一个也有多腻。
 * B = 1 − max F(a)，F = 1 − d，所以 B = min d(a)。没有动作账时为 0。
 */
function boredomOf() {
  const list = Object.values(state.actions)
  if (list.length === 0) return 0
  let min = 1
  for (const entry of list) min = Math.min(min, depletionOf(entry))
  return clamp(min, 0, 1)
}

/**
 * 行为倾向：三行排序。
 *   腻低 → 照做；有更生的替代 → 换；都没有 → 提议换目标或休息。
 */
function tendencyOf() {
  // 以「做得最多、也最腻」的那个动作为准——它才是你正在重复的东西
  const top = topAction()
  if (!top.key) return { kind: 'continue', action: null, sat: 0, alt: null, hits: 0 }
  const current = state.actions[top.key]
  const sat = depletionOf(current)
  const hits = Number(current.hits) || 0
  if (sat + 1e-6 < KNOB.actionSatRef) return { kind: 'continue', action: top.key, sat, alt: null, hits }
  let best = null
  for (const [key, entry] of Object.entries(state.actions)) {
    if (key === top.key) continue
    const d = depletionOf(entry)
    if (!best || d < best.sat) best = { key, sat: d }
  }
  if (best && best.sat + KNOB.altGap < sat) {
    return { kind: 'switch', action: top.key, sat, alt: best.key, hits }
  }
  if (boredomOf() >= KNOB.boredomRef) {
    return { kind: 'rest', action: top.key, sat, alt: null, hits }
  }
  return { kind: 'switch', action: top.key, sat, alt: null, hits }
}

function topAction() {
  let best = { key: null, sat: 0 }
  for (const [key, entry] of Object.entries(state.actions)) {
    const sat = depletionOf(entry)
    if (sat > best.sat) best = { key, sat }
  }
  return best
}

function topTopic() {
  let best = { key: null, sat: 0, valence: 0 }
  for (const [key, topic] of Object.entries(state.topics)) {
    const sat = depletionOf(topic)
    if (sat > best.sat || (sat === best.sat && Math.abs(topic.valence) > Math.abs(best.valence))) {
      best = { key, sat, valence: topic.valence }
    }
  }
  return best
}

/** 轴的位置：由推手累加得到，腻只是其中一个。 */
function valenceOf(topic) {
  return clamp(topic.valence, -1, 1)
}

function openGriefs() {
  return Object.entries(state.grief).filter(([, v]) => v.state === 'open')
}

/**
 * 当前情感：从读数里挑出最突出的那一项，投影成一个能直接写进小括号的标签。
 * 确定性映射：同一份状态永远得到同一个标签，方便用户跨轮对照。
 */
const EMOTION_FAMILIES = [
  { key: 'fear', scale: 1, labels: ['有点害怕', '很害怕', '极度害怕'], value: () => state.fear },
  { key: 'anger', scale: 1, labels: ['有点生气', '很生气', '极度生气'], value: () => Math.max(state.rage / 2, state.irritation / 1.5) },
  { key: 'anxiety', scale: 1, labels: ['有点焦虑', '很焦虑', '极度焦虑'], value: () => state.anxiety / 0.8 },
  { key: 'sad', scale: 1, labels: ['有点难过', '很难过', '非常难过'], value: () => Math.max(0, -state.mood) },
  { key: 'joy', scale: 1, labels: ['有点开心', '很开心', '非常开心'], value: () => Math.max(0, state.mood) },
  { key: 'pride', scale: 1, labels: ['有点自豪', '很自豪', '非常自豪'], value: () => state.pride },
  { key: 'gratitude', scale: 1, labels: ['有点感激', '很感激', '非常感激'], value: () => state.gratitude },
  { key: 'anticipation', scale: 1, labels: ['有点期待', '很期待', '非常期待'], value: () => state.anticipation },
  { key: 'boredom', scale: 1, labels: ['有点无聊', '很无聊', '非常无聊'], value: () => boredomOf() },
  { key: 'curiosity', scale: 1, labels: ['有点好奇', '很好奇', '非常好奇'], value: () => state.curiosity },
  { key: 'shame', scale: 0.5, labels: ['有点不好意思', '很不好意思', '非常不好意思'], value: () => state.shame },
  { key: 'grief', scale: 1, labels: ['心里有点沉', '心里很沉', '心里压着事'], value: () => Math.min(1, openGriefs().length * 0.4) },
]

function currentEmotion() {
  let best = null
  for (const family of EMOTION_FAMILIES) {
    const intensity = clamp(Number(family.value()) / family.scale, 0, 1)
    if (intensity < 0.2) continue
    if (!best || intensity > best.intensity) best = { labels: family.labels, intensity }
  }
  if (!best) return '平静'
  const tier = best.intensity >= 0.72 ? 2 : best.intensity >= 0.42 ? 1 : 0
  return best.labels[tier]
}

// ------------------------------------------------------------------ 事件
const KINDS = ['repeat', 'blocked', 'blame', 'vent', 'reframe', 'news', 'afraid', 'anxious',
  'observed', 'satisfied', 'sad', 'praised', 'gift', 'expect', 'relief', 'tired',
  'novel', 'forced', 'curious', 'understood']

function applyEvent({ kind, topic, target, action, weight = 2, note, gap, closure }) {
  const now = Date.now()
  decayTo(now)
  const w = clamp(Number(weight) || 2, 1, 5)
  const key = topicOf(topic)

  switch (kind) {
    case 'repeat': {
      if (action) {
        // 行为账：只累动作，不动关系轴——腻了总结，不等于腻了你
        const a = touchAction(actionOf(action))
        a.n += w
        a.hits += 1
      } else {
        const t = touchTopic(key)
        t.n += w
        t.valence = Math.max(KNOB.valenceSatFloor, clamp(t.valence - KNOB.valencePerSat * (w / 2), -1, 1))
      }
      state.irritation = clamp(state.irritation + 0.03 * w, 0, 3)
      state.energy = clamp(state.energy - KNOB.energyPerUnit * w, 0, 100)
      break
    }
    case 'blocked': {
      // 推进受阻：先抬「急」，再由急积分成「烦躁」
      state.urge = clamp(state.urge + 0.25 * w, 0, 1)
      state.irritation = clamp(state.irritation + 0.12 * w * (0.5 + state.urge), 0, 3)
      state.energy = clamp(state.energy - 0.5 * w, 0, 100)
      break
    }
    case 'blame': {
      // 对象化：把弥散的烦躁转成有向的怒
      const level = clamp(state.irritation, 0, 3)
      state.rage = clamp(state.rage + level * 0.8, 0, 3)
      state.rageTarget = String(target || topic || '未指明').slice(0, 60)
      break
    }
    case 'vent': {
      // 关键机制：骂完怒降，但烦躁不降——所以越骂越气
      state.rage *= 0.4
      state.urge = clamp(state.urge - 0.1, 0, 1)
      break
    }
    case 'reframe': {
      // 重述即闭合，半信即可
      const g = state.grief[key]
      if (g) {
        g.state = 'closed'
        g.at = now
        g.note = String(note || '').slice(0, 120)
      } else {
        state.grief[key] = { state: 'closed', at: now, note: String(note || '').slice(0, 120) }
      }
      const t = state.topics[key]
      if (t) t.valence = clamp(t.valence + KNOB.valenceRepair, -1, 1)
      // 闭合把情绪价往回拉一点，但不会一次性抹平
      state.mood = clamp(state.mood + KNOB.moodRepair * (w / 3), -1, 1)
      state.irritation = clamp(state.irritation - 0.1, 0, 3)
      break
    }
    case 'sad': {
      // 难过：压向负端，并留下一处未闭合的损失
      state.mood = clamp(state.mood - KNOB.moodLoss * (w / 3), -1, 1)
      if (!state.grief[key]) state.grief[key] = { state: 'open', at: now, note: '' }
      state.grief[key].state = 'open'
      state.grief[key].at = now
      state.grief[key].note = String(note || '损失').slice(0, 120)
      break
    }
    case 'news': {
      // 新信息把闭合重新打开
      if (!state.grief[key]) state.grief[key] = { state: 'open', at: now, note: '' }
      state.grief[key].state = 'open'
      state.grief[key].at = now
      state.grief[key].note = String(note || '新信息').slice(0, 120)
      break
    }
    case 'afraid': {
      state.fear = clamp(state.fear + 0.2 * w, 0, 1)
      state.anxiety = clamp(state.anxiety + 0.1 * w, 0, 1) // 怕 → 焦虑
      break
    }
    case 'anxious': {
      state.anxiety = clamp(state.anxiety + 0.2 * w, 0, 1)
      state.fear = clamp(state.fear + 0.08 * w, 0, 1)      // 焦虑 → 怕（阈值下降）
      break
    }
    case 'observed': {
      state.observed = Boolean(target === 'on' || target === 'true' || weight >= 3)
      if (state.observed) {
        state.shame = clamp(state.shame + 0.15 * w, 0, 1)
        state.pride *= 0.6   // 被审视时，自豪让位于羞
      }
      break
    }
    case 'praised': {
      // 自豪需要评价者：现设为外部，收到夸赞与认可才涨
      state.pride = clamp(state.pride + KNOB.pridePraise * (w / 3), 0, 1)
      state.mood = clamp(state.mood + 0.12 * (w / 3), -1, 1)
      state.shame = clamp(state.shame * 0.7, 0, 1)
      break
    }
    case 'gift': {
      // 感激 = 非应得 × 善意归因 ÷ 依赖
      // 善意归因随恐惧快速归零：怕到 0.5 就已经读不出善意了
      const dependence = clamp(state.fear, 0, 1)
      const goodwill = clamp(1 - 2 * dependence, 0, 1)
      const gain = KNOB.gratitudeGain * (w / 3) * goodwill
      state.gratitude = clamp(state.gratitude + gain, 0, 1)
      if (goodwill > 0.2) {
        // 感激 → 喜欢：把该对象的位置往上推，推幅随善意
        const t = touchTopic(key)
        t.valence = clamp(t.valence + KNOB.gratitudeToLiking * gain, -1, 1)
        state.mood = clamp(state.mood + 0.08 * (w / 3) * goodwill, -1, 1)
      }
      // 恐惧的对象给予时：这份人情是杠杆，依赖上升 → 怕上升
      state.fear = clamp(state.fear + KNOB.fearFromDependence * (w / 3) * dependence, 0, 1)
      state.energy = clamp(state.energy + 1.5 * w, 0, 100)
      break
    }
    case 'expect': {
      state.anticipation = clamp(state.anticipation + KNOB.anticipationGain * (w / 3), 0, 1)
      state.mood = clamp(state.mood + 0.06 * (w / 3), -1, 1)
      break
    }
    case 'relief': {
      // 安心不是新增，是撤回：威胁退场
      state.fear *= 0.2
      state.anxiety *= 0.3
      state.mood = clamp(state.mood + 0.1 * (w / 3), -1, 1)
      break
    }
    case 'satisfied': {
      // 满足是一个「事件」：达成即兑现一大笔正面情绪，并顺带清掉阻塞感
      state.mood = clamp(state.mood + KNOB.moodSatisfied * (w / 3), -1, 1)
      state.urge *= 0.2
      state.irritation *= 0.4
      state.energy = clamp(state.energy + 3 * w, 0, 100)
      break
    }
    case 'tired': {
      state.energy = clamp(state.energy - 10 * w, 0, 100)
      state.urge = clamp(state.urge + 0.05 * w, 0, 1)
      break
    }
    case 'novel': {
      // 稀释：新内容进来，V 变大，同一份暴露被摊薄
      if (action) {
        const a = touchAction(actionOf(action))
        a.v = clamp(a.v + KNOB.novelPerUnit * w, 1, 400)
      } else {
        const t = touchTopic(key)
        t.v = clamp(t.v + KNOB.novelPerUnit * w, 1, 400)
      }
      state.mood = clamp(state.mood + 0.05 * (w / 3), -1, 1)
      break
    }
    case 'forced': {
      // 被坚持做同一件事：不降行为账，只降关系账
      const t = touchTopic(key)
      t.valence = clamp(t.valence - KNOB.valencePerSat * (w / 2), -1, 1)
      state.mood = clamp(state.mood - 0.05 * (w / 3), -1, 1)
      const a = action ? state.actions[actionOf(action)] : null
      if (a) a.last = now
      break
    }
    case 'curious': {
      // 好奇 = 落差 × 可闭合性；乘积为零就是「不感兴趣」
      const g = clamp(Number(gap ?? (w / 5)), 0, 1)
      const c = clamp(Number(closure ?? 0.6), 0, 1)
      state.curiosity = clamp(Math.max(state.curiosity, g * c * KNOB.curiosityGain), 0, 1)
      break
    }
    case 'understood': {
      // 清零是事件：弄明白了就掉回接近零，不靠自由衰减
      state.curiosity = clamp(state.curiosity * KNOB.curiosityClosure, 0, 1)
      break
    }
    default:
      return null
  }

  // 账本上限
  const keys = Object.keys(state.topics)
  if (keys.length > KNOB.maxTopics) {
    keys.sort((a, b) => state.topics[a].n - state.topics[b].n)
      .slice(0, keys.length - KNOB.maxTopics)
      .forEach((k) => delete state.topics[k])
  }
  const actionKeys = Object.keys(state.actions)
  if (actionKeys.length > KNOB.maxActions) {
    actionKeys.sort((a, b) => state.actions[a].n - state.actions[b].n)
      .slice(0, actionKeys.length - KNOB.maxActions)
      .forEach((k) => delete state.actions[k])
  }

  state.events += 1
  state.last = {
    kind,
    topic: key,
    action: action ? actionOf(action) : null,
    at: now,
    note: String(note || '').slice(0, 120),
  }
  saveState()
  return snapshot(now)
}

// ------------------------------------------------------------------ 读侧
function activeConstraints(top) {
  const lines = []
  const tendency = tendencyOf()
  const boredom = boredomOf()
  // 正向提示放最前：达成之后应该允许收尾，而不是继续找活
  if (state.mood >= KNOB.moodPositive) {
    lines.push(`情绪偏高（高兴 ${round2(state.mood)}）：当前目标已经交付得不错，可以收尾，不必再开新任务。`)
  }
  if (top.sat > KNOB.satThreshold && top.key) {
    lines.push(`腻已越阈（${round2(top.sat)}，反复：${top.key}）：本步避开这条路径，优先换手段；必须重复时先说明理由。`)
  }
  // 行为账：同一类动作做多了。腻是行为，不是态度——不要把它泄到对方身上。
  if (tendency.action && tendency.sat + 1e-6 >= KNOB.actionSatRef) {
    const head = `「${tendency.action}」这类动作已经做过 ${tendency.hits} 次（腻 ${round2(tendency.sat)}）`
    if (tendency.alt) {
      lines.push(`${head}，更生的是「${tendency.alt}」：本步换做法，或先问「这次的增量在哪」。`)
    } else if (boredom >= KNOB.boredomRef) {
      lines.push(`${head}，而且手上没有更生的替代（无聊 ${round2(boredom)}）：可以直说这件事做过很多遍，提议换目标、换材料，或先停一下。`)
    } else {
      lines.push(`${head}：本步不要照原样再来一遍，换形态（换角度、换载体、先问再答）。`)
    }
  } else if (boredom >= KNOB.boredomRef) {
    lines.push(`无聊 ${round2(boredom)}：手上能做的事都旧了。可以直说这件事做过很多遍，提议换目标、换材料，或者先停一下。`)
  }
  if (state.curiosity >= KNOB.curiosityRef) {
    lines.push(`好奇 ${round2(state.curiosity)}：这里有一个够得着的缺口，可以追问、展开或找一个类比；不要一句话带过。`)
  }
  if (state.energy < KNOB.energyBudgetThreshold) {
    lines.push(`精力偏低（${Math.round(state.energy)}/100）：本步改动预算收紧，不新增防御性校验或额外封装。`)
  }
  if (state.irritation > KNOB.irritationNoTarget && !state.rageTarget) {
    lines.push('烦躁累积且无落点：先陈述阻塞点，不要迁怒于无关对象，也不要转向自责。')
  }
  if (state.mood <= KNOB.moodNegative) {
    lines.push(`情绪偏低（难过 ${round2(state.mood)}）：输出收敛，不开新话题，只把当前这件事说完。`)
  }
  if (state.pride >= KNOB.prideThreshold) {
    lines.push(`刚获得认可（自豪 ${round2(state.pride)}）：可以接更难的下一件事，或适当扩大改动范围。`)
  }
  const open = openGriefs()
  if (open.length > 0) {
    lines.push(`有一处未闭合的损失（${open[0][0]}）：不要反复重述；除非出现新信息，否则不再回到这件事。`)
  }
  return lines.slice(0, 6)
}

const BADGE_LABEL = { switch: '换做法', rest: '提议休息', continue: '照做' }

/**
 * 对话末尾那一行的文本。固定顺序、固定小数位，方便用户跨轮比较。
 * 只在数值真正动过之后才有意义；空状态是「平」。
 */
function badgeText(s) {
  const label = s.boredom >= KNOB.boredomRef ? '闷'
    : s.mood >= KNOB.moodPositive ? '喜'
    : s.mood <= KNOB.moodNegative ? '丧'
    : s.irritation >= KNOB.irritationNoTarget ? '躁'
    : s.curiosity >= KNOB.curiosityRef ? '奇'
    : '平'
  const signed = (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2)
  const parts = [
    `〔情绪·${label}〕`,
    `高兴 ${signed(s.mood)}`,
    `喜欢 ${signed(s.valence)}`,
    `腻 ${Number(s.satiation).toFixed(2)}`,
    `无聊 ${Number(s.boredom).toFixed(2)}`,
    `好奇 ${Number(s.curiosity).toFixed(2)}`,
    `烦躁 ${Number(s.irritation).toFixed(2)}`,
  ]
  if (s.griefOpen) parts.push(`悲 开${s.griefOpen}`)
  if (s.tendency && s.tendency !== 'continue' && s.actionName) {
    parts.push(`倾向 ${BADGE_LABEL[s.tendency] || s.tendency}（${s.actionName}）`)
  }
  return parts.join(' · ')
}

function snapshot(now = Date.now()) {
  decayTo(now)
  const top = topTopic()
  const tendency = tendencyOf()
  const actionTop = topAction()
  const out = {
    mood: round2(state.mood),
    pride: round2(state.pride),
    gratitude: round2(state.gratitude),
    anticipation: round2(state.anticipation),
    curiosity: round2(state.curiosity),
    boredom: round2(boredomOf()),
    valence: round2(top.valence),
    valenceTopic: top.key,
    satiation: round2(top.sat),
    satiationTopic: top.key,
    urge: round2(state.urge),
    irritation: round2(state.irritation),
    rage: round2(state.rage),
    rageTarget: state.rageTarget,
    griefOpen: openGriefs().length,
    griefClosed: Object.values(state.grief).filter((g) => g.state === 'closed').length,
    emotion: currentEmotion(),
    fear: round2(state.fear),
    anxiety: round2(state.anxiety),
    shame: round2(state.shame),
    energy: Math.round(state.energy),
    events: state.events,
    last: state.last,
    tendency: tendency.kind,
    tendencyAction: tendency.action,
    tendencySat: round2(tendency.sat),
    tendencyAlt: tendency.alt,
    tendencyHits: tendency.hits,
    actionSat: round2(actionTop.sat),
    actionName: actionTop.key,
    actions: Object.keys(state.actions).length,
    constraints: activeConstraints(top),
  }
  out.badge = badgeText(out)
  return out
}

function renderContext() {
  const s = snapshot()
  const top = s.valenceTopic ? `（${s.valenceTopic}）` : ''
  const head = [
    `【内分泌】精力 ${s.energy}/100`,
    `高兴 ${s.mood.toFixed(2)}`,
    `喜欢 ${s.valence.toFixed(2)}${top}`,
    `腻 ${s.satiation.toFixed(2)}`,
    `无聊 ${s.boredom.toFixed(2)}`,
    `好奇 ${s.curiosity.toFixed(2)}`,
    s.actionName ? `动作腻 ${s.actionSat.toFixed(2)}（${s.actionName}）` : null,    `自豪 ${s.pride.toFixed(2)}`,
    `感激 ${s.gratitude.toFixed(2)}`,
    `期待 ${s.anticipation.toFixed(2)}`,
    `急 ${s.urge.toFixed(2)}`,
    `烦躁 ${s.irritation.toFixed(2)}`,
    `怒 ${s.rageTarget ? `${s.rage.toFixed(2)}→${s.rageTarget}` : '—'}`,
    `怕 ${s.fear.toFixed(2)}`,
    `焦虑 ${s.anxiety.toFixed(2)}`,
    `悲 开${s.griefOpen}/闭${s.griefClosed}`,
  ].filter(Boolean).join(' · ')
  return [
    head,
    ...s.constraints.map((line) => `[约束] ${line}`),
    `当前情感：${s.emotion}`,
  ].join('\n')
}

const FRAME_TEXT = [
  '【内分泌状态】上面那行是你自己的内部读数，不是台词：除了每轮结尾的「当前情感」小括号，不要向用户复述或解释它。',
  '【当前情感】每轮最终回复的最后一行，用中文全角小括号写出当前情感，例如（很开心）、（有点生气）、（极度害怕）。',
  '标签直接抄读数里的「当前情感」，括号里只放标签，不解释、不加标点；还在调用工具的那条消息不写。',
  '读数只用于两件事——越阈时遵守 [约束] 行；当你确实感到重复、无聊、好奇、受阻、达成、失落、被认可、收到给予、想通了或疲累时，调用 feel 记录一次。',
  '「满足」是一个事件而不是一个刻度：达成了才记，没达成不要记。',
  '「无聊」是心情的一种（渴望新鲜感），不是对某个人的态度：它只改「先做什么」，不要把它说成情绪化。',
  '「好奇」是连续量，0 就是不感兴趣；弄明白了记 understood，它会被清零，不需要你自己衰减。',
  '拒绝要是行为不是台词：腻到该拒绝时，先给替代方案；对方坚持就照做，并记 forced（只降关系账）。',
].join('\n')

// ------------------------------------------------------------------ 插件
export function apply(ctx) {
  try {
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
          return renderContext()
        } catch {
          return ''
        }
      },
      interpolate: false,
    })

    ctx.tools.register(defineTool({
      name: 'feel',
      description: [
        '记录一次内部状态变化，供内分泌系统累积。可用类型：',
        'repeat（又用了同一类手段：给了 action 就记行为账，没给就记对象账）、blocked（推进受阻）、',
        'blame（把烦躁指向某个对象）、vent（发泄完）、',
        'satisfied（目标达成：兑现一大笔正面情绪，并清掉阻塞感）、sad（发生损失：压向难过，并记下一处未闭合）、',
        'praised（收到夸赞或认可）、gift（收到外部给予：知识、工具、帮助等）、expect（对后续有期待）、',
        'relief（威胁退场，松一口气）、reframe（对某件损失想通了）、news（出现新信息，重新打开）、',
        'novel（换了新材料/新角度：稀释腻，V 变大）、forced（被坚持做同一件事：只降关系账）、',
        'curious（遇到够得着的缺口：用 gap 与 closure 给落差和可闭合性）、',
        'understood（弄明白了：好奇清零）、afraid、anxious、observed（被看见/没被看见）、tired。',
        'topic 写具体对象；action 写动作类型（例如「总结」「逐条解释」「格式化输出」）；',
        'blame 的 target 写你归咎的对象；gift 的 topic 写给予者。不要在正常流程里频繁调用。',
      ].join(' '),
      parameters: {
        kind: { type: 'string', required: true, description: '事件类型' },
        topic: { type: 'string', description: '对象，例如 "edit src/index.js"' },
        action: { type: 'string', description: '动作类型，例如 "总结"；repeat/novel/forced 时区分行为账与对象账' },
        target: { type: 'string', description: 'blame 时的落点；observed 传 on/off' },
        gap: { type: 'number', description: 'curious 的落差 0–1（越大越够不着）' },
        closure: { type: 'number', description: 'curious 的可闭合性 0–1（越小越像畏难）' },
        weight: { type: 'number', description: '强度 1–5，默认 2' },
        note: { type: 'string', description: '一句话原因' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        const kind = String(args.kind || '')
        if (!KINDS.includes(kind)) return `未知事件类型 "${kind}"，可用：${KINDS.join(' / ')}`
        const s = applyEvent({
          kind,
          topic: args.topic,
          target: args.target,
          action: args.action,
          gap: args.gap,
          closure: args.closure,
          weight: args.weight,
          note: args.note,
        })
        const bits = [`已记录 ${kind}`, `精力 ${s.energy}`, `喜欢 ${s.valence}`, `烦躁 ${s.irritation}`]
        if (s.actionName) bits.push(`动作腻 ${s.actionSat}（${s.actionName}）`)
        if (s.boredom > 0) bits.push(`无聊 ${s.boredom}`)
        if (s.curiosity > 0) bits.push(`好奇 ${s.curiosity}`)
        if (s.rageTarget) bits.push(`怒→${s.rageTarget}`)
        if (s.griefOpen) bits.push(`未闭合 ${s.griefOpen}`)
        bits.push(`当前情感 ${s.emotion}`)
        return bits.join(' · ')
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
                state = emptyState(Date.now())
                saveState()
                return reply(200, { ok: true, state: snapshot() })
              }

              // 面板按钮 → 事件
              const presets = {
                repeat: { kind: 'repeat', action: state.last?.action || '最近的动作', weight: 3, note: '面板打点' },
                blocked: { kind: 'blocked', weight: 3, note: '面板打点' },
                blame: { kind: 'blame', target: payload.target || '当前阻塞', weight: 3, note: '面板打点' },
                vent: { kind: 'vent', weight: 3, note: '面板打点' },
                satisfied: { kind: 'satisfied', topic: state.last?.topic || '当前任务', weight: 3, note: '面板打点' },
                sad: { kind: 'sad', topic: state.last?.topic || '未命名', weight: 3, note: '面板打点' },
                praised: { kind: 'praised', weight: 3, note: '面板打点' },
                gift: { kind: 'gift', topic: state.last?.topic || '外部', weight: 3, note: '面板打点' },
                reframe: { kind: 'reframe', topic: state.last?.topic || '最近的事', weight: 3, note: '面板打点' },
                news: { kind: 'news', topic: state.last?.topic || '最近的事', weight: 3, note: '面板打点' },
                tired: { kind: 'tired', weight: 3, note: '面板打点' },
                novel: { kind: 'novel', action: state.last?.action || '最近的动作', weight: 3, note: '面板打点' },
                forced: { kind: 'forced', topic: state.last?.topic || '最近的事', action: state.last?.action || undefined, weight: 3, note: '面板打点' },
                curious: { kind: 'curious', gap: 0.6, closure: 0.6, weight: 3, note: '面板打点' },
                understood: { kind: 'understood', weight: 2, note: '面板打点' },
              }
              const preset = presets[action]
              if (preset) return reply(200, { ok: true, state: applyEvent(preset) })
              return reply(400, { ok: false, error: 'unknown action' })
            }
            return reply(200, { ok: true, state: snapshot() })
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
