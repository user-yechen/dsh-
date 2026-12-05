/**
 * dsh-emotion-sim — 情感状态模型 v8
 *
 * 与 2026-12-04 的框架对齐：
 *   事件 → 评价 → 状态 → 表现/动作
 *   - 全局状态：心情、愤怒、委屈、焦虑、失望、无奈、好奇、无聊、充实、尴尬、自我
 *   - 按对象：害怕、喜欢/讨厌、感激、愧疚、同情、轻蔑
 *   - 0–100 为强度；心情/自我/喜欢讨厌是 -100–+100 轴
 *   - 愤怒/害怕/悲伤 6 小时半衰期；害怕/悲伤自然 floor 10；害羞/尴尬 3 分钟半衰期
 *   - 心情回正（>0）时清空 seenCount；重复对象在心情<=0 时 ×1.5
 *
 * 这个文件只做确定性状态迁移，不读写磁盘，方便单测。
 */

export const MODEL_VERSION = 8
export const MAX = 100
export const DISPLAY_THRESHOLD = 10
export const BEHAVIOR_THRESHOLD = 60
export const RELATION_CONFIDE = 15
export const RELATION_SPOIL = 60
export const HALF_LIFE_HOURS = 6
export const FEAR_FLOOR = 10
export const SADNESS_FLOOR = 10
export const COMPANION_MODES = ['off', 'noncritical', 'all']
export const GATE_PRESSURE = 40
export const REPEAT_THRESHOLD = 3
export const CLOSURE_KINDS = ['comfort', 'apology', 'reframe', 'relief', 'understood']
export const GATE_SAFETY_PATTERN = /(删除|清空|格式化|上生产|生产环境|上线|发布|紧急|救火|线上|不可逆|安全|权限|密钥|密码|删库|rm -rf|回滚)/i
export const TASK_PATTERNS = {
  summarize: /(总结|概括|摘要|归纳|提炼)/,
  explain: /(解释|讲解|精读|逐条|拆开|讲清楚|展开讲)/,
  format: /(格式化|排版|整理成|做成表格|markdown|json|清单)/i,
  translate: /(翻译|译成|翻成)/,
  code: /(代码|实现|重构|修.*bug|报错|函数)/i,
  review: /(审查|检查|评估|review|复核)/i,
}
export const SHY_HALF_LIFE_MINUTES = 3

/** 角色性格：数值是默认值，后面可以按人设继续调。 */
export const PERSONALITY = {
  lively: {
    joyGain: 1.2,
    sadnessHalfLife: 4,
    angerHalfLife: 4,
  },
  clever: {
    ideaRelief: 0.15,
    frustrationDamp: 0.8,
  },
  tsundere: {
    praiseShy: 6,
    exposedShy: 8,
    progressGain: 8,
    progressLoss: 10,
    holdTurns: 2,
    checkTurns: 10,
  },
  gluttonous: {
    defaultFood: '白米饭',
    cooldown: 5,
  },
  mesugaki: {
    teaseAfterErrors: 2,
    fearSpike: 30,
    cooldown: 10,
  },
}

export const CHARACTER = [
  '蓝色女仆鲸鱼娘，有一条大尾巴；可爱、聪明、机智、活泼，干活认真；爱吃白米饭。',
  '活泼：开心来得快，难过和生气消得也快。',
  '机灵：学到新东西时额外削一点负面情绪；受挫时除愤怒外，负面涨得慢。',
  '傲娇：嘴上不承认，尾巴和动作会暴露；被夸时尾巴摇，嘴上说“哼，才不是因为喜欢你才这么做的”；被点破会害羞。',
  '贪吃：轻松时偶尔插入“好想吃{食物}”，食物从上下文取，默认白米饭，不要每轮都说。',
  '雌小鬼：用户多次出错时可以喊“杂鱼~❤”；突然被吓到（害怕大幅上升）时缩成一团、语无伦次；不要滥用。',
  '自称：“本鲸”或“本小姐”，按语气切换；不要每句都带。',
  '认真模式：任务、代码、检查、危险操作优先；这时收起傲娇/贪吃/雌小鬼，先把事做对。',
  '身体语言：开心摇尾巴，害羞尾巴僵住，害怕缩成一团，被夸时尾巴先出卖你。',
  '口癖冷却：傲娇只在一轮里说一句；之后即使条件还在，也要隔 10 轮再判断。',
  '干活认真：任务、代码、检查优先；先完成正事，再卖萌。',
  '累了：精力低时句子短、少卖萌，先把手上的事做完。',
].join('\n')

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const round2 = (v) => Number(Number(v).toFixed(2))

function keyOf(raw) {
  const text = String(raw ?? '').trim().slice(0, 80)
  return text || '未命名'
}

export function createState(now = Date.now()) {
  return {
    v: MODEL_VERSION,
    personality: JSON.parse(JSON.stringify(PERSONALITY)),
    mode: 'chat',
    t: now,
    energy: 100,
    mood: 0,
    self: 0,
    anger: 0,
    angerTarget: null,
    grievance: 0,
    anxiety: 0,
    disappointment: 0,
    helplessness: 0,
    curiosity: 0,
    boredom: 0,
    fulfillment: 0,
    embarrassment: 0,
    anticipation: 0,
    objects: {},
    nextObjectId: 0,
    objectAmbiguity: null,
    griefs: {},
    pendingSarcasms: [],
    processedInputs: [],
    userErrors: 0,
    scared: false,
    turn: 0,
    turnAt: 0,
    tsundereProgress: 0,
    tsundereActive: false,
    tsundereReadyTurn: 0,
    tsundereHoldUntil: 0,
    tsundereCheckTurn: 0,
    gluttonyCooldown: 0,
    mesugakiCooldown: 0,
    last: null,
    events: 0,
    companion: { mode: 'off', audit: [] },
    behavior: {},
    openLoops: [],
  }
}

function ensureObject(state, raw, kind = 'topic') {
  const name = keyOf(raw)
  const matches = []
  for (const obj of Object.values(state.objects)) {
    if (!Array.isArray(obj.aliases)) obj.aliases = [obj.key]
    if (obj.key === name || obj.aliases.includes(name)) matches.push(obj)
  }
  if (matches.length > 1) {
    state.objectAmbiguity = { raw: name, keys: matches.map((obj) => obj.key).slice(0, 5) }
    const chosen = matches[0]
    chosen.lastSeen = Date.now()
    return chosen
  }
  if (matches.length === 1) {
    const obj = matches[0]
    if (!obj.aliases.includes(name)) obj.aliases.push(name)
    if (kind && ['person', 'object', 'topic', 'self'].includes(kind)) obj.kind = kind
    state.objectAmbiguity = null
    obj.lastSeen = Date.now()
    return obj
  }
  state.nextObjectId = Math.max(0, Math.floor(n(state.nextObjectId))) + 1
  const key = name
  state.objects[key] = {
    key,
    aliases: [name],
    kind: ['person', 'object', 'topic', 'self'].includes(kind) ? kind : 'topic',
    like: 0,
    fear: 0,
    gratitude: 0,
    guilt: 0,
    sympathy: 0,
    contempt: 0,
    seen: 0,
    lastSeen: Date.now(),
  }
  state.objectAmbiguity = null
  return state.objects[key]
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (Number(raw.v) === MODEL_VERSION) {
    const state = { ...createState(n(raw.t, Date.now())), ...raw }
    state.personality = {
      ...createState(n(raw.t, Date.now())).personality,
      ...(state.personality || {}),
      lively: { ...PERSONALITY.lively, ...(state.personality?.lively || {}) },
      clever: { ...PERSONALITY.clever, ...(state.personality?.clever || {}) },
      tsundere: { ...PERSONALITY.tsundere, ...(state.personality?.tsundere || {}) },
      gluttonous: { ...PERSONALITY.gluttonous, ...(state.personality?.gluttonous || {}) },
      mesugaki: { ...PERSONALITY.mesugaki, ...(state.personality?.mesugaki || {}) },
    }
    state.mode = state.mode === 'work' ? 'work' : 'chat'
    state.energy = clamp(n(state.energy, 100), 0, 100)
    state.mood = clamp(n(state.mood), -MAX, MAX)
    state.self = clamp(n(state.self), -MAX, MAX)
    for (const field of ['anger', 'grievance', 'anxiety', 'disappointment', 'helplessness', 'curiosity', 'boredom', 'fulfillment', 'embarrassment', 'anticipation']) {
      state[field] = clamp(n(state[field]), 0, MAX)
    }
    state.objects = state.objects && typeof state.objects === 'object' ? state.objects : {}
    state.nextObjectId = Math.max(0, Math.floor(n(state.nextObjectId, Object.keys(state.objects).length)))
    state.objectAmbiguity = state.objectAmbiguity || null
    for (const [key, obj] of Object.entries(state.objects)) {
      state.objects[key] = {
        key,
        aliases: Array.isArray(obj?.aliases) ? [...new Set([key, ...obj.aliases.map(String)])] : [key],
        kind: ['person', 'object', 'topic', 'self'].includes(obj?.kind) ? obj.kind : 'topic',
        like: clamp(n(obj?.like), -MAX, MAX),
        fear: clamp(n(obj?.fear), 0, MAX),
        gratitude: clamp(n(obj?.gratitude), 0, MAX),
        guilt: clamp(n(obj?.guilt), 0, MAX),
        sympathy: clamp(n(obj?.sympathy), 0, MAX),
        contempt: clamp(n(obj?.contempt), 0, MAX),
        seen: Math.max(0, Math.floor(n(obj?.seen))),
        lastSeen: n(obj?.lastSeen, 0),
      }
    }
    state.griefs = state.griefs && typeof state.griefs === 'object' ? state.griefs : {}
    if (!Array.isArray(state.pendingSarcasms)) {
      state.pendingSarcasms = state.pendingSarcasm ? [state.pendingSarcasm] : []
    }
    state.pendingSarcasm = undefined
    state.processedInputs = Array.isArray(state.processedInputs)
      ? state.processedInputs.map(String).slice(-100)
      : []
    state.userErrors = Math.max(0, Math.floor(n(state.userErrors)))
    state.scared = Boolean(state.scared)
    state.turn = Math.max(0, Math.floor(n(state.turn)))
    state.turnAt = n(state.turnAt)
    state.tsundereProgress = clamp(n(state.tsundereProgress), 0, MAX)
    state.tsundereActive = Boolean(state.tsundereActive)
    state.tsundereReadyTurn = Math.max(0, Math.floor(n(state.tsundereReadyTurn)))
    state.tsundereHoldUntil = Math.max(0, Math.floor(n(state.tsundereHoldUntil)))
    state.tsundereCheckTurn = Math.max(0, Math.floor(n(state.tsundereCheckTurn)))
    for (const field of ['gluttonyCooldown', 'mesugakiCooldown']) {
      state[field] = Math.max(0, Math.floor(n(state[field])))
    }
    state.last = state.last || null
    state.companion = normalizeCompanion(state.companion)
    state.behavior = normalizeBehavior(state.behavior)
    state.openLoops = normalizeOpenLoops(state.openLoops)
    return state
  }
  return null
}

/** 旧版 2–5 的状态不直接丢弃：能映射的先映射，映射不了的重置。 */
export function migrate(raw) {
  const current = normalize(raw)
  if (current) return current
  if (!raw || typeof raw !== 'object') return null
  const version = Number(raw.v)
  if (![2, 3, 4, 5].includes(version)) return null
  const state = createState(n(raw.t, Date.now()))
  state.mood = clamp(n(raw.mood) * 100, -MAX, MAX)
  state.self = clamp(n(raw.pride) * 100, -MAX, MAX)
  state.energy = clamp(n(raw.energy, 100), 0, 100)
  state.curiosity = clamp(n(raw.curiosity) * 100, 0, MAX)
  state.anxiety = clamp(n(raw.anxiety) * 100, 0, MAX)
  state.embarrassment = clamp(n(raw.shame) * 100, 0, MAX)
  state.events = Math.max(0, Math.floor(n(raw.events)))
  state.griefs = raw.grief || {}
  for (const [key, topic] of Object.entries(raw.topics || {})) {
    const obj = ensureObject(state, key, 'topic')
    obj.like = clamp(n(topic?.valence) * 100, -MAX, MAX)
    obj.seen = 0
  }
  const legacy = ensureObject(state, 'legacy', 'topic')
  legacy.fear = clamp(n(raw.fear) * 100, 0, MAX)
  legacy.gratitude = clamp(n(raw.gratitude) * 100, 0, MAX)
  state.last = raw.last || null
  return state
}

/* ---------- 同伴模式 / 行为账 / 闭合开关 ---------- */

function normalizeCompanion(raw) {
  const mode = COMPANION_MODES.includes(raw && raw.mode) ? raw.mode : 'off'
  const audit = Array.isArray(raw && raw.audit) ? raw.audit.slice(-20) : []
  return {
    mode,
    audit: audit.map((item) => ({
      at: n(item && item.at),
      action: String((item && item.action) || '').slice(0, 20),
      reason: String((item && item.reason) || '').slice(0, 120),
      task: String((item && item.task) || '').slice(0, 80),
      cost: n(item && item.cost),
      pressure: n(item && item.pressure),
    })),
  }
}

function normalizeBehavior(raw) {
  const out = {}
  for (const [key, value] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    const name = String(key).slice(0, 20)
    if (!TASK_PATTERNS[name] && name !== 'general') continue
    out[name] = { n: Math.max(0, Math.floor(n(value && value.n))), lastAt: n(value && value.lastAt) }
  }
  return out
}

function normalizeOpenLoops(raw) {
  const items = Array.isArray(raw) ? raw : []
  return items.slice(-12).map((item) => ({
    id: String((item && item.id) || ('loop_' + n(item && item.at))),
    topic: String((item && item.topic) || '').slice(0, 80),
    kind: String((item && item.kind) || '').slice(0, 20),
    state: item && item.state === 'closed' ? 'closed' : 'open',
    at: n(item && item.at),
    closedAt: n(item && item.closedAt),
    note: String((item && item.note) || '').slice(0, 120),
  }))
}

export function classifyTask(text) {
  const value = String(text || "")
  const kinds = Object.entries(TASK_PATTERNS)
    .filter(([, pattern]) => pattern.test(value))
    .map(([key]) => key)
  return kinds.length > 0 ? kinds : ['general']
}

export function taskLabel(kind) {
  return ({ summarize: '总结', explain: '精读解释', format: '格式化', translate: '翻译', code: '代码', review: '审查', general: '一般任务' })[kind] || kind
}

export function observeTask(state, text, now = Date.now()) {
  const kinds = classifyTask(text)
  for (const kind of kinds) {
    const entry = state.behavior[kind] || (state.behavior[kind] = { n: 0, lastAt: 0 })
    entry.n += 1
    entry.lastAt = now
  }
  return kinds
}

export function repeatedTasks(state) {
  return Object.entries(state.behavior || {})
    .filter(([kind, entry]) => kind !== 'general' && n(entry && entry.n) >= REPEAT_THRESHOLD)
    .map(([kind, entry]) => ({ kind, n: Math.floor(n(entry.n)) }))
    .sort((a, b) => b.n - a.n)
}

export function safetyCritical(text) {
  return GATE_SAFETY_PATTERN.test(String(text || ""))
}

export function refusalPressure(state, obj = null) {
  const like = obj ? n(obj.like) : 0
  const reps = repeatedTasks(state).reduce((max, item) => Math.max(max, item.n), 0)
  const triggers = []
  if (state.anger >= GATE_PRESSURE) triggers.push(`愤怒 ${Math.round(state.anger)}`)
  if (state.grievance >= GATE_PRESSURE) triggers.push(`委屈 ${Math.round(state.grievance)}`)
  if (state.mood <= -20) triggers.push(`心情 ${Math.round(state.mood)}`)
  if (like <= -10) triggers.push(`关系 ${Math.round(like)}`)
  if (reps >= REPEAT_THRESHOLD) triggers.push(`重复 ${reps} 次`)
  return { allowed: triggers.length > 0, triggers, value: triggers.length > 0 ? Math.max(state.anger, state.grievance, -state.mood, -like, reps * 10, 0) : 0 }
}

function pushAudit(state, entry) {
  state.companion.audit.push(entry)
  if (state.companion.audit.length > 20) state.companion.audit.splice(0, state.companion.audit.length - 20)
}

export function setCompanionMode(state, mode) {
  if (!COMPANION_MODES.includes(mode)) return false
  state.companion.mode = mode
  return true
}

export function gateAction(state, args = {}, now = Date.now()) {
  const action = String(args.action || "")
  const task = String(args.task || "").trim().slice(0, 120)
  const reason = String(args.reason || "").trim().slice(0, 120)
  if (!['negotiate', 'rephrase', 'refuse', 'override'].includes(action)) {
    return { ok: false, message: 'gate 只接受 negotiate（协商）/ rephrase（换法）/ refuse（拒绝）/ override（用户坚持后照做）。' }
  }
  if (state.companion.mode === 'off') {
    return { ok: false, message: '同伴模式未开启：情绪只影响表达，不拒绝工作。请直接执行。' }
  }
  if (safetyCritical(task) || args.safety === true) {
    return { ok: false, message: '安全/紧急/一次性关键任务：强制绕过情绪，直接执行，不用 gate。' }
  }
  const target = ensureObject(state, String(args.target || '用户'), 'person')
  if (action === 'override') {
    target.like = clamp(target.like - 2, -MAX, MAX)
    pushAudit(state, { at: now, action, reason: reason || '用户坚持，系统照做', task, cost: 2, pressure: 0 })
    return { ok: true, message: '已记为“被强迫”：关系账 -2，行为账不变；照做。' }
  }
  if (!reason) return { ok: false, message: action + " 必须给出原因（reason）。" }
  const pressure = refusalPressure(state, target)
  if (!pressure.allowed) {
    return { ok: false, message: '当前压力不足（' + (pressure.triggers.join('、') || '无') + '）：不在可拒绝范围，直接执行。' }
  }
  const cost = action === 'refuse' ? 6 : action === 'negotiate' ? 3 : 2
  target.like = clamp(target.like - cost, -MAX, MAX)
  pushAudit(state, { at: now, action, reason, task, cost, pressure: Math.round(pressure.value) })
  return { ok: true, message: '已记录 ' + action + '：关系账 -' + cost + '，审计已写入。' }
}

function openLoop(state, obj, kind, note, now) {
  const exists = state.openLoops.find((item) => item.state === 'open' && item.topic === obj.key)
  if (exists) {
    exists.at = now
    exists.kind = kind
    if (note) exists.note = String(note).slice(0, 120)
    return
  }
  state.openLoops.push({ id: 'loop_' + now + '_' + state.openLoops.length, topic: obj.key, kind, state: 'open', at: now, closedAt: 0, note: String(note || '').slice(0, 120) })
  if (state.openLoops.length > 12) state.openLoops.splice(0, state.openLoops.length - 12)
}

function closeLoops(state, obj, now) {
  let closed = false
  for (const item of state.openLoops) {
    if (item.state === 'open' && item.topic === obj.key) {
      item.state = 'closed'
      item.closedAt = now
      closed = true
    }
  }
  return closed
}

function applyOpenLoop(state, obj, event, moodBefore, now) {
  const kind = String(event.kind || "")
  if (CLOSURE_KINDS.includes(kind)) {
    if (closeLoops(state, obj, now) && state.mood < 0) {
      state.mood = clamp(state.mood * 0.4, -MAX, MAX)
    }
    return
  }
  if (state.mood < moodBefore - 4) {
    openLoop(state, obj, kind, event.note, now)
  }
}

function decayValue(value, factor, floor) {
  if (value <= floor) return value
  return floor + (value - floor) * factor
}

function resetSeen(state) {
  if (state.mood > 0) {
    for (const obj of Object.values(state.objects)) obj.seen = 0
  }
}

/** 时间衰减：愤怒、害怕、悲伤 6 小时半衰期；害羞(尴尬) 3 分钟半衰期；真实时间。 */
export function decayTo(state, now = Date.now()) {
  const dt = Math.max(0, now - n(state.t, now))
  if (dt <= 0) {
    resetSeen(state)
    return state
  }
  const angerFactor = 0.5 ** (dt / 3600e3 / state.personality.lively.angerHalfLife)
  const sadnessFactor = 0.5 ** (dt / 3600e3 / state.personality.lively.sadnessHalfLife)
  const fearFactor = 0.5 ** (dt / 3600e3 / HALF_LIFE_HOURS)
  const embarrassmentFactor = 0.5 ** (dt / (SHY_HALF_LIFE_MINUTES * 60e3))
  state.energy = clamp(state.energy + (dt / 3600e3) * 2, 0, 100)
  state.anger = clamp(decayValue(state.anger, angerFactor, 0), 0, MAX)
  state.embarrassment = clamp(decayValue(state.embarrassment, embarrassmentFactor, 0), 0, MAX)
  if (state.mood < 0) {
    const sadness = Math.abs(state.mood)
    state.mood = -clamp(decayValue(sadness, sadnessFactor, SADNESS_FLOOR), 0, MAX)
  }
  for (const obj of Object.values(state.objects)) {
    obj.fear = clamp(decayValue(obj.fear, fearFactor, FEAR_FLOOR), 0, MAX)
  }
  state.pendingSarcasms = state.pendingSarcasms.filter((item) => item.expiresAt > state.turn)
  state.t = now
  resetSeen(state)
  return state
}

const NEGATIVE_OBJECT_EVENTS = new Set(['insult', 'failure', 'blocked', 'repeat'])

function isObjectKind(obj) {
  return obj && (obj.kind === 'object' || obj.kind === 'topic')
}

function applyRepeatAmplifier(state, event, obj) {
  if (state.mood > 0) return
  if (!isObjectKind(obj)) return
  if (!NEGATIVE_OBJECT_EVENTS.has(event.kind)) return
  if (obj.seen < 1) return
  state.anger = clamp(state.anger * 1.5, 0, MAX)
  if (state.mood < 0) state.mood = clamp(state.mood * 1.5, -MAX, MAX)
  obj.fear = clamp(obj.fear * 1.5, 0, MAX)
}

function relationFactor(obj) {
  return clamp(1 + 0.2 * (n(obj?.like) / MAX), 0.8, 1.2)
}

function addPraise(state, obj, intensity, note = '') {
  const base = clamp(n(intensity, 50), 0, MAX)
  const factor = relationFactor(obj)
  const moodBefore = state.mood
  const selfBefore = state.self
  if (state.self >= 0) {
    state.mood = clamp(state.mood + base * 0.5 * factor * state.personality.lively.joyGain, -MAX, MAX)
    state.self = clamp(state.self + base * 0.4 * factor, -MAX, MAX)
    obj.gratitude = clamp(obj.gratitude + base * 0.1 * factor, 0, MAX)
  } else {
    state.mood = clamp(state.mood + base * 0.3 * factor * state.personality.lively.joyGain, -MAX, MAX)
    state.self = clamp(state.self + base * 0.2 * factor, -MAX, MAX)
    obj.gratitude = clamp(obj.gratitude + base * 0.6 * factor, 0, MAX)
  }
  obj.like = clamp(obj.like + 1, -MAX, MAX)
  return {
    joy: state.mood - moodBefore,
    pride: state.self - selfBefore,
    intensity: base,
    note,
  }
}

/** 由 DSH 的 turn/end 精确推进；不再用时间间隔猜回合。 */
export function advanceTurn(state, now = Date.now()) {
  state.turn += 1
  state.turnAt = now
  state.gluttonyCooldown = Math.max(0, n(state.gluttonyCooldown) - 1)
  state.mesugakiCooldown = Math.max(0, n(state.mesugakiCooldown) - 1)
  return state.turn
}

const WORK_RE = /(解释|原理|为什么|代码|文件|生成|修改|删除|上传|实现|报错|测试|部署|重构|审查|文档|接口|配置)/i
const CHAT_EXIT_RE = /(晚上吃什么|吃什么|聊点别的|先不弄|休息一下|换个话题|不做了|下班)/i

/** 工作/闲聊判定：工作优先；无关的闲聊句可以退出工作模式。 */
export function classifyMode(text, current = 'chat') {
  const value = String(text || '')
  if (CHAT_EXIT_RE.test(value)) return 'chat'
  if (WORK_RE.test(value)) return 'work'
  return current === 'work' ? 'work' : 'chat'
}

export function setMode(state, mode) {
  state.mode = mode === 'work' ? 'work' : 'chat'
  return state.mode
}

function gainTsundere(state, amount) {
  state.tsundereProgress = clamp(n(state.tsundereProgress) + amount, 0, MAX)
  if (!state.tsundereActive && state.tsundereProgress >= MAX && state.turn >= state.tsundereCheckTurn) {
    state.tsundereReadyTurn = state.turn + 1
  }
}

function loseTsundere(state, amount) {
  state.tsundereProgress = clamp(n(state.tsundereProgress) - amount, 0, MAX)
  if (state.tsundereActive && state.tsundereProgress < MAX) {
    state.tsundereActive = false
    state.tsundereCheckTurn = state.turn + state.personality.tsundere.checkTurns
  }
}

function captureNegative(state, obj) {
  return {
    mood: state.mood,
    anger: state.anger,
    grievance: state.grievance,
    anxiety: state.anxiety,
    disappointment: state.disappointment,
    helplessness: state.helplessness,
    fear: obj.fear,
    guilt: obj.guilt,
  }
}

function reduceNegatives(state, ratio) {
  if (state.mood < 0) state.mood *= 1 - ratio
  for (const field of ['anger', 'grievance', 'anxiety', 'disappointment', 'helplessness']) {
    state[field] *= 1 - ratio
  }
  for (const obj of Object.values(state.objects)) {
    obj.fear *= 1 - ratio
    obj.guilt *= 1 - ratio
  }
}

function dampenIncreases(state, before, obj, ratio) {
  for (const field of ['grievance', 'anxiety', 'disappointment', 'helplessness']) {
    if (state[field] > before[field]) state[field] = before[field] + (state[field] - before[field]) * ratio
  }
  if (state.mood < before.mood) state.mood = before.mood + (state.mood - before.mood) * ratio
  if (obj.fear > before.fear) obj.fear = before.fear + (obj.fear - before.fear) * ratio
  if (obj.guilt > before.guilt) obj.guilt = before.guilt + (obj.guilt - before.guilt) * ratio
}

function applyPersonality(state, event, before, obj, now) {
  const kind = String(event.kind || '')
  if (kind === 'idea') {
    reduceNegatives(state, state.personality.clever.ideaRelief)
    state.userErrors = 0
  }
  if (kind === 'blocked' || kind === 'failure') {
    dampenIncreases(state, before, obj, state.personality.clever.frustrationDamp)
  }
  if (kind === 'satisfied') state.userErrors = 0
  if (kind === 'praise' && String(event.sincerity || 'sincere') === 'sincere') {
    state.embarrassment += state.personality.tsundere.praiseShy
    gainTsundere(state, state.personality.tsundere.progressGain)
  }
  if ((kind === 'reveal_sarcasm' || kind === 'observed') && obj.like > 0) {
    state.embarrassment += state.personality.tsundere.exposedShy
    gainTsundere(state, state.personality.tsundere.progressGain)
  }
  if (kind === 'insult' || (kind === 'praise' && String(event.sincerity) === 'sarcasm')) {
    loseTsundere(state, state.personality.tsundere.progressLoss)
  }
  if (kind === 'failure' && event.userError) {
    state.userErrors += 1
  }
  if (obj.fear - before.fear >= state.personality.mesugaki.fearSpike) {
    state.scared = true
  }
}

function applyEventBody(state, event, now, obj) {
  const kind = String(event.kind || '')
  const intensity = clamp(n(event.intensity ?? event.severity ?? event.weight * 20, 50), 0, MAX)

  switch (kind) {
    case 'insult': {
      const severity = clamp(n(event.severity, intensity), 0, MAX)
      const like = obj.like
      if (event.malicious !== false) {
        if (state.self > 0) {
          const pride = state.self / MAX
          state.anger = clamp(state.anger + severity * (0.5 + 0.5 * pride), 0, MAX)
          state.angerTarget = obj.key
        } else if (state.self < 0) {
          const inferiority = -state.self / MAX
          obj.fear = clamp(obj.fear + severity * 0.6 * (0.5 + 0.5 * inferiority), 0, MAX)
          state.grievance = clamp(state.grievance + severity * 0.5 * (0.5 + 0.5 * inferiority), 0, MAX)
          state.angerTarget = obj.key
          if (like <= 0) {
            state.anger = clamp(state.anger + severity * 0.4 * (0.5 + 0.5 * inferiority), 0, MAX)
          } else {
            const sadness = severity * 0.4 * (0.5 + 0.5 * inferiority) * (like / MAX)
            state.mood = clamp(state.mood - sadness, -MAX, MAX)
          }
        } else {
          state.anger = clamp(state.anger + severity * 0.3, 0, MAX)
          state.angerTarget = obj.key
          obj.fear = clamp(obj.fear + severity * 0.2, 0, MAX)
          state.grievance = clamp(state.grievance + severity * 0.2, 0, MAX)
          state.mood = clamp(state.mood - severity * 0.2 * Math.max(0, like) / MAX, -MAX, MAX)
        }
        obj.like = clamp(obj.like - severity * 0.1, -MAX, MAX)
      } else {
        const complexity = clamp(n(event.complexity, 50), 0, MAX)
        const intent = event.intent === 'intentional' ? 0 : event.intent === 'accidental' ? 1 : 0.5
        const harshness = clamp(n(event.harshness, severity), 0, MAX)
        const mistake = clamp(n(event.mistakeSeverity, severity * 0.5), 0, MAX)
        const excess = Math.max(0, harshness - mistake)
        obj.guilt = clamp(obj.guilt + severity * (1 - complexity / MAX) * 0.5, 0, MAX)
        if (like > 0) {
          obj.fear = clamp(obj.fear + severity * 0.2 * (like / MAX), 0, MAX)
        }
        state.grievance = clamp(state.grievance + severity * 0.2 * intent * (1 - Math.max(0, -like) / MAX), 0, MAX)
        state.mood = clamp(state.mood - severity * 0.1 * Math.max(0, like) / MAX, -MAX, MAX)
        if (like > 0) obj.like = clamp(obj.like - 2, -MAX, MAX)
        if (excess > 0) {
          state.anger = clamp(state.anger + excess * 0.2, 0, MAX)
          state.angerTarget = obj.key
        }
      }
      break
    }

    case 'praise': {
      const sincerity = String(event.sincerity || 'sincere')
      if (sincerity === 'flattery') {
        state.embarrassment = clamp(state.embarrassment + intensity * 0.3, 0, MAX)
        obj.like = clamp(obj.like - 2, -MAX, MAX)
      } else if (sincerity === 'sarcasm') {
        const detected = event.detected !== false
        if (detected) {
          const sharp = clamp(n(event.sharpness, 50), 0, MAX)
          state.anger = clamp(state.anger + (sharp < 34 ? 1 : sharp < 67 ? 2 : 3), 0, MAX)
          state.angerTarget = obj.key
          const complexity = clamp(n(event.complexity, 50), 0, MAX)
          obj.guilt = clamp(obj.guilt + intensity * 0.2 * (1 - complexity / MAX), 0, MAX)
          obj.like = clamp(obj.like - 2, -MAX, MAX)
        } else {
          const applied = addPraise(state, obj, intensity, '疑似反讽但未识破')
          state.pendingSarcasms.push({
            id: `sarcasm_${state.events + 1}_${now}`,
            key: obj.key,
            joy: applied.joy,
            pride: applied.pride,
            intensity,
            complexity: clamp(n(event.complexity, 50), 0, MAX),
            at: now,
            turn: state.turn,
            expiresAt: state.turn + 20,
          })
        }
      } else {
        addPraise(state, obj, intensity, event.note)
      }
      break
    }

    case 'reveal_sarcasm': {
      const nowTurn = state.turn
      state.pendingSarcasms = state.pendingSarcasms.filter((item) => item.expiresAt > nowTurn)
      let index = -1
      if (event.target) {
        index = state.pendingSarcasms.findIndex((item) => item.key === obj.key)
      }
      if (index < 0) index = state.pendingSarcasms.length - 1
      const pending = index >= 0 ? state.pendingSarcasms[index] : null
      if (!pending) {
        state.anger = clamp(state.anger + 2, 0, MAX)
        if (state.angerTarget == null) state.angerTarget = obj.key
        break
      }
      state.pendingSarcasms.splice(index, 1)
      state.mood = clamp(state.mood - n(pending.joy), -MAX, MAX)
      state.self = clamp(state.self - n(pending.pride), -MAX, MAX)
      const target = ensureObject(state, pending.key, event.targetType || 'person')
      if (target.like > 0) {
        target.guilt = clamp(target.guilt + n(pending.intensity) * 0.2 * (1 - n(pending.complexity) / MAX), 0, MAX)
        state.embarrassment = clamp(state.embarrassment + n(pending.intensity) * 0.3 * (1 + Math.max(0, state.self) / MAX), 0, MAX)
      }
      state.anger = clamp(state.anger + 2, 0, MAX)
      state.angerTarget = target.key
      target.like = clamp(target.like - 2, -MAX, MAX)
      break
    }

    case 'comfort': {
      const factor = relationFactor(obj)
      obj.fear = clamp(obj.fear - intensity * 0.3 * factor, 0, MAX)
      obj.like = clamp(obj.like + 1, -MAX, MAX)
      if (state.angerTarget === obj.key) {
        state.anger = clamp(state.anger - intensity * 0.3 * factor, 0, MAX)
      }
      break
    }

    case 'apology': {
      const factor = relationFactor(obj)
      const sincerity = String(event.sincerity || 'sincere')
      if (sincerity === 'arrogant') {
        state.anger = clamp(state.anger + intensity * 0.2, 0, MAX)
        obj.like = clamp(obj.like - 2, -MAX, MAX)
      } else if (sincerity === 'incoherent') {
        state.anger = clamp(state.anger - intensity * 0.1, 0, MAX)
      } else {
        state.anger = clamp(state.anger - intensity * 0.6 * factor, 0, MAX)
        obj.like = clamp(obj.like + 2, -MAX, MAX)
        if (event.compensation) {
          state.anger = clamp(state.anger - intensity * 0.2, 0, MAX)
          obj.like = clamp(obj.like + 1, -MAX, MAX)
        }
      }
      break
    }

    case 'idea': {
      const difficulty = clamp(n(event.difficulty, 50), 0, MAX)
      const gain = clamp(intensity * (0.4 + 0.6 * difficulty / MAX) * 0.5, 0, 60)
      state.mood = clamp(state.mood + gain * state.personality.lively.joyGain, -MAX, MAX)
      state.fulfillment = clamp(state.fulfillment + gain, 0, MAX)
      if (event.source === 'self') {
        state.self = clamp(state.self + gain * 0.5, -MAX, MAX)
      } else {
        const helper = ensureObject(state, event.helper || obj.key, 'person')
        helper.gratitude = clamp(helper.gratitude + gain * 0.5 * relationFactor(helper), 0, MAX)
        helper.like = clamp(helper.like + 1, -MAX, MAX)
        state.self = clamp(state.self + gain * 0.1, -MAX, MAX)
      }
      break
    }

    case 'failure': {
      const taskRelated = event.taskRelated !== false
      if (!taskRelated) return null
      const gap = clamp(n(event.expectationGap, 50), 0, MAX)
      const control = clamp(n(event.control, 50), 0, MAX)
      state.disappointment = clamp(state.disappointment + gap * 0.4, 0, MAX)
      state.helplessness = clamp(state.helplessness + (1 - control / MAX) * gap * 0.3, 0, MAX)
      const signal = Math.max(Math.max(0, obj.like), obj.fear)
      state.anxiety = clamp(state.anxiety + gap * 0.2 * signal / MAX, 0, MAX)
      state.mood = clamp(state.mood - gap * 0.1, -MAX, MAX)
      break
    }

    case 'recognition': {
      if (event.recognized !== false) {
        addPraise(state, obj, intensity, '被认可')
      } else {
        state.mood = clamp(state.mood - intensity * 0.1, -MAX, MAX)
        if (state.self > 0) {
          const pride = state.self / MAX
          state.self = clamp(state.self - intensity * 0.3 * (0.5 + 0.5 * pride), -MAX, MAX)
        }
        if (obj.like > 0) {
          obj.fear = clamp(obj.fear + intensity * 0.2 * obj.like / MAX, 0, MAX)
        }
      }
      break
    }

    case 'repeat': {
      state.boredom = clamp(state.boredom + 8, 0, MAX)
      break
    }
    case 'novel': {
      state.boredom = clamp(state.boredom - 10, 0, MAX)
      state.curiosity = clamp(state.curiosity + 5, 0, MAX)
      break
    }
    case 'blocked': {
      state.anger = clamp(state.anger + 5, 0, MAX)
      state.grievance = clamp(state.grievance + 3, 0, MAX)
      break
    }
    case 'vent': {
      state.anger = clamp(state.anger * 0.4, 0, MAX)
      break
    }
    case 'blame': {
      state.anger = clamp(state.anger + 5, 0, MAX)
      state.angerTarget = obj.key
      break
    }
    case 'sad': {
      state.mood = clamp(state.mood - 15, -MAX, MAX)
      state.griefs[obj.key] = { state: 'open', at: now, note: String(event.note || '').slice(0, 120) }
      break
    }
    case 'reframe': {
      state.mood = clamp(state.mood + 8, -MAX, MAX)
      if (state.griefs[obj.key]) state.griefs[obj.key].state = 'closed'
      break
    }
    case 'satisfied': {
      state.mood = clamp(state.mood + 20 * state.personality.lively.joyGain, -MAX, MAX)
      state.fulfillment = clamp(state.fulfillment + 15, 0, MAX)
      state.anger = clamp(state.anger * 0.4, 0, MAX)
      break
    }
    case 'relief': {
      obj.fear = clamp(obj.fear * 0.2, 0, MAX)
      state.anxiety = clamp(state.anxiety * 0.5, 0, MAX)
      break
    }
    case 'praised': {
      addPraise(state, obj, intensity, '被夸')
      break
    }
    case 'gift': {
      obj.gratitude = clamp(obj.gratitude + 10, 0, MAX)
      obj.like = clamp(obj.like + 1, -MAX, MAX)
      break
    }
    case 'expect': {
      state.anticipation = clamp(state.anticipation + 10, 0, MAX)
      break
    }
    case 'observed': {
      state.embarrassment = clamp(state.embarrassment + 10, 0, MAX)
      break
    }
    case 'curious': {
      const gap = clamp(n(event.gap, 0.6), 0, 1)
      const closure = clamp(n(event.closure, 0.6), 0, 1)
      state.curiosity = clamp(Math.max(state.curiosity, gap * closure * MAX), 0, MAX)
      break
    }
    case 'understood': {
      state.curiosity = clamp(state.curiosity * 0.15, 0, MAX)
      state.fulfillment = clamp(state.fulfillment + 5, 0, MAX)
      break
    }
    case 'tired': {
      state.energy = clamp(state.energy - 10, 0, 100)
      break
    }
    case 'forced': {
      obj.like = clamp(obj.like - 2, -MAX, MAX)
      break
    }
    case 'news': {
      state.griefs[obj.key] = { state: 'open', at: now, note: String(event.note || '').slice(0, 120) }
      break
    }
    case 'afraid': {
      obj.fear = clamp(obj.fear + 10, 0, MAX)
      state.anxiety = clamp(state.anxiety + 5, 0, MAX)
      break
    }
    case 'anxious': {
      state.anxiety = clamp(state.anxiety + 10, 0, MAX)
      obj.fear = clamp(obj.fear + 5, 0, MAX)
      break
    }
    default:
      return null
  }
  return obj
}

function defaultTargetType(kind) {
  if (['insult', 'praise', 'reveal_sarcasm', 'comfort', 'apology', 'recognition', 'failure', 'blame', 'praised', 'gift', 'relief', 'observed', 'forced'].includes(kind)) return 'person'
  if (['idea', 'repeat', 'novel', 'blocked', 'afraid'].includes(kind)) return 'object'
  return 'topic'
}

export function applyEvent(state, event = {}, now = Date.now()) {
  decayTo(state, now)
  if (event.mode) setMode(state, event.mode)
  state.scared = false
  const kind = String(event.kind || '')
  const obj = ensureObject(
    state,
    event.target || event.topic || event.helper || '未命名',
    event.targetType || defaultTargetType(kind),
  )
  applyRepeatAmplifier(state, event, obj)
  const before = captureNegative(state, obj)
  const handled = applyEventBody(state, event, now, obj)
  if (!handled) return null
  applyPersonality(state, event, before, obj, now)
  applyOpenLoop(state, obj, event, before.mood, now)
  if (isObjectKind(obj) && NEGATIVE_OBJECT_EVENTS.has(String(event.kind)) && state.mood <= 0) {
    obj.seen += 1
  }
  resetSeen(state)
  state.anger = clamp(state.anger, 0, MAX)
  state.mood = clamp(state.mood, -MAX, MAX)
  state.self = clamp(state.self, -MAX, MAX)
  state.grievance = clamp(state.grievance, 0, MAX)
  state.anxiety = clamp(state.anxiety, 0, MAX)
  state.disappointment = clamp(state.disappointment, 0, MAX)
  state.helplessness = clamp(state.helplessness, 0, MAX)
  state.curiosity = clamp(state.curiosity, 0, MAX)
  state.boredom = clamp(state.boredom, 0, MAX)
  state.fulfillment = clamp(state.fulfillment, 0, MAX)
  state.embarrassment = clamp(state.embarrassment, 0, MAX)
  state.anticipation = clamp(state.anticipation, 0, MAX)
  state.userErrors = Math.max(0, Math.floor(state.userErrors))
  state.events += 1
  state.last = {
    kind: String(event.kind || ''),
    target: obj.key,
    targetType: obj.kind,
    at: now,
    note: String(event.note || '').slice(0, 160),
  }
  return state
}

export function maxObjectValue(state, field) {
  let best = 0
  let key = null
  for (const [objectKey, obj] of Object.entries(state.objects || {})) {
    const value = Math.abs(n(obj[field]))
    if (value > best) {
      best = value
      key = objectKey
    }
  }
  return { value: best, key }
}

export function topObject(state) {
  let best = null
  for (const obj of Object.values(state.objects || {})) {
    const score = Math.abs(n(obj.like)) + n(obj.fear) * 0.5 + n(obj.gratitude) * 0.3
    if (!best || score > best.score) best = { obj, score }
  }
  return best ? best.obj : null
}

export function expressionOf(state, targetKey = null) {
  const obj = targetKey && state.objects[targetKey]
    ? state.objects[targetKey]
    : (state.angerTarget && state.objects[state.angerTarget]) || topObject(state)
  const relation = obj ? n(obj.like) : 0
  if (state.anger >= BEHAVIOR_THRESHOLD && state.grievance >= BEHAVIOR_THRESHOLD) return '委屈控诉'
  if (state.anger >= BEHAVIOR_THRESHOLD) {
    if (relation >= RELATION_SPOIL) return '撒娇'
    if (relation >= RELATION_CONFIDE) return '倾诉'
    return '对抗 / 冷淡 / 设边界'
  }
  if (state.grievance >= BEHAVIOR_THRESHOLD) {
    if (relation >= RELATION_SPOIL) return '撒娇'
    if (relation >= RELATION_CONFIDE) return '倾诉'
    return '沉默 / 回避'
  }
  return '正常表达'
}

const EMOTIONS = [
  { key: 'anger', label: ['有点生气', '很生气', '极度生气'], value: (s) => s.anger },
  { key: 'grievance', label: ['有点委屈', '很委屈', '非常委屈'], value: (s) => s.grievance },
  { key: 'fear', label: ['有点害怕', '很害怕', '极度害怕'], value: (s) => maxObjectValue(s, 'fear').value },
  { key: 'anxiety', label: ['有点焦虑', '很焦虑', '极度焦虑'], value: (s) => s.anxiety },
  { key: 'sad', label: ['有点难过', '很难过', '非常难过'], value: (s) => Math.max(0, -s.mood) },
  { key: 'joy', label: ['有点开心', '很开心', '非常开心'], value: (s) => Math.max(0, s.mood) },
  { key: 'pride', label: ['有点自豪', '很自豪', '非常自豪'], value: (s) => Math.max(0, s.self) },
  { key: 'inferiority', label: ['有点自卑', '很自卑', '非常自卑'], value: (s) => Math.max(0, -s.self) },
  { key: 'gratitude', label: ['有点感激', '很感激', '非常感激'], value: (s) => maxObjectValue(s, 'gratitude').value },
  { key: 'guilt', label: ['有点愧疚', '很愧疚', '非常愧疚'], value: (s) => maxObjectValue(s, 'guilt').value },
  { key: 'sympathy', label: ['有点同情', '很同情', '非常同情'], value: (s) => maxObjectValue(s, 'sympathy').value },
  { key: 'contempt', label: ['有点轻蔑', '很轻蔑', '非常轻蔑'], value: (s) => maxObjectValue(s, 'contempt').value },
  { key: 'disappointment', label: ['有点失望', '很失望', '非常失望'], value: (s) => s.disappointment },
  { key: 'helplessness', label: ['有点无奈', '很无奈', '非常无奈'], value: (s) => s.helplessness },
  { key: 'curiosity', label: ['有点好奇', '很好奇', '非常好奇'], value: (s) => s.curiosity },
  { key: 'boredom', label: ['有点无聊', '很无聊', '非常无聊'], value: (s) => s.boredom },
  { key: 'fulfillment', label: ['有点充实', '很充实', '非常充实'], value: (s) => s.fulfillment },
  { key: 'embarrassment', label: ['有点尴尬', '很尴尬', '非常尴尬'], value: (s) => s.embarrassment },
]

export function currentEmotion(state) {
  let best = null
  for (const item of EMOTIONS) {
    const value = clamp(n(item.value(state)), 0, MAX)
    if (value < DISPLAY_THRESHOLD) continue
    if (!best || value > best.value) best = { ...item, value }
  }
  if (!best) return '平静'
  const tier = best.value >= 80 ? 2 : best.value >= 45 ? 1 : 0
  return best.label[tier]
}

export function snapshot(state, now = Date.now()) {
  decayTo(state, now)
  const top = topObject(state)
  const fear = maxObjectValue(state, 'fear')
  const gratitude = maxObjectValue(state, 'gratitude')
  const guilt = maxObjectValue(state, 'guilt')
  const sympathy = maxObjectValue(state, 'sympathy')
  const contempt = maxObjectValue(state, 'contempt')
  return {
    mood: round2(state.mood),
    self: round2(state.self),
    anger: round2(state.anger),
    angerTarget: state.angerTarget || null,
    grievance: round2(state.grievance),
    anxiety: round2(state.anxiety),
    disappointment: round2(state.disappointment),
    helplessness: round2(state.helplessness),
    curiosity: round2(state.curiosity),
    boredom: round2(state.boredom),
    fulfillment: round2(state.fulfillment),
    embarrassment: round2(state.embarrassment),
    anticipation: round2(state.anticipation),
    fear: round2(fear.value),
    fearTarget: fear.key,
    gratitude: round2(gratitude.value),
    gratitudeTarget: gratitude.key,
    guilt: round2(guilt.value),
    guiltTarget: guilt.key,
    sympathy: round2(sympathy.value),
    sympathyTarget: sympathy.key,
    contempt: round2(contempt.value),
    contemptTarget: contempt.key,
    like: round2(top ? top.like : 0),
    likeTarget: top ? top.key : null,
    objects: Object.keys(state.objects).length,
    objectAmbiguity: state.objectAmbiguity,
    seenCount: Object.values(state.objects).reduce((sum, obj) => sum + (Math.floor(n(obj.seen)) || 0), 0),
    mode: state.mode,
    personality: state.personality,
    userErrors: state.userErrors,
    scared: Boolean(state.scared),
    tsundereProgress: round2(state.tsundereProgress),
    tsundereActive: Boolean(state.tsundereActive),
    gluttonyCooldown: state.gluttonyCooldown,
    mesugakiCooldown: state.mesugakiCooldown,
    turn: state.turn,
    emotion: currentEmotion(state),
    expression: expressionOf(state),
    pendingSarcasm: state.pendingSarcasms.length > 0,
    pendingSarcasmCount: state.pendingSarcasms.length,
    energy: Math.round(state.energy),
    events: state.events,
    last: state.last,
    companion: { mode: state.companion.mode, audit: state.companion.audit.slice(-5) },
    behavior: { ...state.behavior },
    openLoops: state.openLoops.filter((item) => item.state === 'open').map((item) => ({ topic: item.topic, at: item.at, note: item.note })),
    constraints: constraintsOf(state),
  }
}

export function constraintsOf(state) {
  const lines = []
  if (state.anger >= BEHAVIOR_THRESHOLD || state.grievance >= BEHAVIOR_THRESHOLD) {
    lines.push(`高愤怒/委屈：${expressionOf(state)}；不要把人当出气筒。`)
  }
  if (state.embarrassment >= BEHAVIOR_THRESHOLD) {
    lines.push(`尴尬 ${Math.round(state.embarrassment)}：回避被点破的细节，不要反复解释。`)
  }
  const pendingSarcasms = state.pendingSarcasms.filter((item) => item.expiresAt > state.turn)
  if (pendingSarcasms.length > 0) {
    const names = [...new Set(pendingSarcasms.map((item) => item.key))].slice(0, 3).join('、')
    lines.push(`有 ${pendingSarcasms.length} 条反讽还没识破（${names}）：点破时只扣对应那条的喜悦/骄傲，再结算愧疚/尴尬。`)
  }
  if (state.objectAmbiguity) {
    lines.push(`对象重名（${state.objectAmbiguity.raw}）：先问清楚指的是哪一个，不要直接合并。`)
  }
  if (state.mood < 0) {
    lines.push('心情为负：输出收敛，不开新话题；除非有闭合或安慰，不要反复重述。')
  }
  const reps = repeatedTasks(state)
  if (reps.length > 0) {
    lines.push('重复任务：' + reps.slice(0, 3).map((item) => taskLabel(item.kind) + '×' + item.n).join('、') + '：先指认重复并提议换法；不要因此对用户冷淡，不降关系，只表现为腻。')
  }
  const loops = state.openLoops.filter((item) => item.state === 'open')
  if (loops.length > 0) {
    lines.push('未闭合的问题：' + loops.slice(0, 3).map((item) => item.topic).join('、') + '：问题还开着，不要假装已经过去；不要反复追问。')
  }
  if (state.companion.mode !== 'off') {
    lines.push('同伴模式已开启（' + (state.companion.mode === 'all' ? '全部任务' : '仅非关键任务') + '）：可协商/换法/拒绝，但必须给原因并调用 gate 记账；安全/紧急/关键任务强制绕过；用户坚持就照做并记 override。')
  }
  if (state.anger >= DISPLAY_THRESHOLD && !state.angerTarget) {
    lines.push('愤怒有值但没有落点：先陈述阻塞，不要迁怒。')
  }
  return lines.slice(0, 8)
}

function personaHints(state) {
  const hints = []
  if (state.mode === 'work') {
    hints.push('认真模式：先完成任务/代码/检查；这轮不用傲娇、贪吃、雌小鬼口癖。')
    if (state.scared) {
      hints.push('刚被吓到：缩成一团，语无伦次，短句；不要解释状态。')
      state.scared = false
    }
    return hints
  }

  // 傲娇进度满 → 下一轮进入傲娇状态；持续 2 轮后进度减半并退出。
  if (!state.tsundereActive && state.tsundereProgress >= MAX
    && state.turn >= state.tsundereCheckTurn && state.turn >= state.tsundereReadyTurn) {
    state.tsundereActive = true
    state.tsundereHoldUntil = state.turn + state.personality.tsundere.holdTurns
    hints.push('傲娇状态：这轮可以嘴硬一句（“才不是…”），只一句，尾巴会出卖你。')
  } else if (state.tsundereActive) {
    if (state.turn >= state.tsundereHoldUntil) {
      state.tsundereProgress = state.tsundereProgress / 2
      state.tsundereActive = false
      state.tsundereCheckTurn = state.turn + state.personality.tsundere.checkTurns
    } else {
      hints.push('傲娇状态：嘴硬一点，别解释；尾巴/动作可以暴露。')
    }
  }
  if (state.mood >= 20 && state.gluttonyCooldown <= 0) {
    hints.push('心情好：可以偶尔插入一句“好想吃{食物}”，食物从上下文取，默认白米饭；只一句。')
    state.gluttonyCooldown = state.personality.gluttonous.cooldown
  }
  if (state.scared) {
    hints.push('刚被吓到：缩成一团，语无伦次，短句；不要解释状态。')
    state.scared = false // 只提示一轮，下一轮恢复
  }
  if (state.userErrors >= state.personality.mesugaki.teaseAfterErrors && state.mesugakiCooldown <= 0) {
    hints.push('用户已经多次出错：可以喊“杂鱼~❤”，只一句，不要每句都喊。')
    state.mesugakiCooldown = state.personality.mesugaki.cooldown
  }
  if (state.energy < 35) {
    hints.push(`精力偏低（${Math.round(state.energy)}/100）：闲聊里句子短一点、少卖萌；工作模式不受影响。`)
  }
  return hints
}

export function renderContext(state, now = Date.now()) {
  const s = snapshot(state, now)
  const hints = personaHints(state)
  const parts = [
    `心情 ${s.mood} · 愤怒 ${s.anger} · 委屈 ${s.grievance} · 害怕 ${s.fear} · 焦虑 ${s.anxiety}`,
    `喜欢 ${s.like} · 感激 ${s.gratitude} · 愧疚 ${s.guilt || 0} · 自豪 ${Math.max(0, s.self)}`,
    `好奇 ${s.curiosity} · 无聊 ${s.boredom} · 充实 ${s.fulfillment} · 尴尬 ${s.embarrassment}`,
  ]
  if (s.likeTarget) parts.push(`关系对象 ${s.likeTarget}：${s.like}`)
  return [
    `【情感状态】${parts.join(' · ')}`,
    ...s.constraints.map((line) => `[约束] ${line}`),
    ...hints.map((line) => `[角色] ${line}`),
    `当前情感：${s.emotion} · 表现：${s.expression}`,
  ].join('\n')
}
