/**
 * dsh-emotion-sim — 情感状态模型 v8
 *
 * 与 2026-12-04 的框架对齐：
 *   事件 → 评价 → 状态 → 表现/动作
 *   - 全局状态：心情、愤怒、委屈、焦虑、失望、无奈、好奇、无聊、充实、尴尬、自我
 *   - 按对象：害怕、喜欢/讨厌、感激、愧疚、同情、轻蔑
 *   - 0–100 为强度；心情/自我/喜欢讨厌是 -100–+100 轴
 *   - 愤怒/害怕/悲伤 6 小时半衰期；害怕/悲伤自然 floor 10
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
  },
  mesugaki: {
    teaseAfterErrors: 2,
    fearSpike: 30,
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
    griefs: {},
    pendingSarcasm: null,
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
  }
}

function ensureObject(state, raw, kind = 'topic') {
  const key = keyOf(raw)
  if (!state.objects[key]) {
    state.objects[key] = {
      key,
      kind: ['person', 'object', 'topic', 'self'].includes(kind) ? kind : 'topic',
      like: 0,
      fear: 0,
      gratitude: 0,
      guilt: 0,
      sympathy: 0,
      contempt: 0,
      seen: 0,
      lastSeen: 0,
    }
  } else if (kind && ['person', 'object', 'topic', 'self'].includes(kind)) {
    state.objects[key].kind = kind
  }
  state.objects[key].lastSeen = Date.now()
  return state.objects[key]
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (Number(raw.v) === MODEL_VERSION) {
    const state = { ...createState(n(raw.t, Date.now())), ...raw }
    state.energy = clamp(n(state.energy, 100), 0, 100)
    state.mood = clamp(n(state.mood), -MAX, MAX)
    state.self = clamp(n(state.self), -MAX, MAX)
    for (const field of ['anger', 'grievance', 'anxiety', 'disappointment', 'helplessness', 'curiosity', 'boredom', 'fulfillment', 'embarrassment', 'anticipation']) {
      state[field] = clamp(n(state[field]), 0, MAX)
    }
    state.objects = state.objects && typeof state.objects === 'object' ? state.objects : {}
    for (const [key, obj] of Object.entries(state.objects)) {
      state.objects[key] = {
        key,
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
    state.pendingSarcasm = state.pendingSarcasm || null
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

function decayValue(value, factor, floor) {
  if (value <= floor) return value
  return floor + (value - floor) * factor
}

function resetSeen(state) {
  if (state.mood > 0) {
    for (const obj of Object.values(state.objects)) obj.seen = 0
  }
}

/** 时间衰减：只对愤怒、害怕、悲伤；真实时间，半衰期 6 小时。 */
export function decayTo(state, now = Date.now()) {
  const dt = Math.max(0, now - n(state.t, now))
  if (dt <= 0) {
    resetSeen(state)
    return state
  }
  const angerFactor = 0.5 ** (dt / 3600e3 / PERSONALITY.lively.angerHalfLife)
  const sadnessFactor = 0.5 ** (dt / 3600e3 / PERSONALITY.lively.sadnessHalfLife)
  const fearFactor = 0.5 ** (dt / 3600e3 / HALF_LIFE_HOURS)
  state.energy = clamp(state.energy + (dt / 3600e3) * 2, 0, 100)
  state.anger = clamp(decayValue(state.anger, angerFactor, 0), 0, MAX)
  if (state.mood < 0) {
    const sadness = Math.abs(state.mood)
    state.mood = -clamp(decayValue(sadness, sadnessFactor, SADNESS_FLOOR), 0, MAX)
  }
  for (const obj of Object.values(state.objects)) {
    obj.fear = clamp(decayValue(obj.fear, fearFactor, FEAR_FLOOR), 0, MAX)
  }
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
    state.mood = clamp(state.mood + base * 0.5 * factor * PERSONALITY.lively.joyGain, -MAX, MAX)
    state.self = clamp(state.self + base * 0.4 * factor, -MAX, MAX)
    obj.gratitude = clamp(obj.gratitude + base * 0.1 * factor, 0, MAX)
  } else {
    state.mood = clamp(state.mood + base * 0.3 * factor * PERSONALITY.lively.joyGain, -MAX, MAX)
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
    state.tsundereCheckTurn = state.turn + PERSONALITY.tsundere.checkTurns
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
    reduceNegatives(state, PERSONALITY.clever.ideaRelief)
    state.userErrors = 0
  }
  if (kind === 'blocked' || kind === 'failure') {
    dampenIncreases(state, before, obj, PERSONALITY.clever.frustrationDamp)
  }
  if (kind === 'satisfied') state.userErrors = 0
  if (kind === 'praise' && String(event.sincerity || 'sincere') === 'sincere') {
    state.embarrassment += PERSONALITY.tsundere.praiseShy
    gainTsundere(state, PERSONALITY.tsundere.progressGain)
  }
  if ((kind === 'reveal_sarcasm' || kind === 'observed') && obj.like > 0) {
    state.embarrassment += PERSONALITY.tsundere.exposedShy
    gainTsundere(state, PERSONALITY.tsundere.progressGain)
  }
  if (kind === 'insult' || (kind === 'praise' && String(event.sincerity) === 'sarcasm')) {
    loseTsundere(state, PERSONALITY.tsundere.progressLoss)
  }
  if (kind === 'failure' && event.userError) {
    state.userErrors += 1
  }
  if (obj.fear - before.fear >= PERSONALITY.mesugaki.fearSpike) {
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
          state.pendingSarcasm = {
            key: obj.key,
            joy: applied.joy,
            pride: applied.pride,
            intensity,
            complexity: clamp(n(event.complexity, 50), 0, MAX),
            at: now,
          }
        }
      } else {
        addPraise(state, obj, intensity, event.note)
      }
      break
    }

    case 'reveal_sarcasm': {
      const pending = state.pendingSarcasm
      if (!pending) {
        state.anger = clamp(state.anger + 2, 0, MAX)
        if (state.angerTarget == null) state.angerTarget = obj.key
        break
      }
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
      state.pendingSarcasm = null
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
      state.mood = clamp(state.mood + gain * PERSONALITY.lively.joyGain, -MAX, MAX)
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
      state.mood = clamp(state.mood + 20 * PERSONALITY.lively.joyGain, -MAX, MAX)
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
    seenCount: Object.values(state.objects).reduce((sum, obj) => sum + (Math.floor(n(obj.seen)) || 0), 0),
    userErrors: state.userErrors,
    scared: Boolean(state.scared),
    tsundereProgress: round2(state.tsundereProgress),
    tsundereActive: Boolean(state.tsundereActive),
    gluttonyCooldown: state.gluttonyCooldown,
    mesugakiCooldown: state.mesugakiCooldown,
    turn: state.turn,
    emotion: currentEmotion(state),
    expression: expressionOf(state),
    pendingSarcasm: Boolean(state.pendingSarcasm),
    energy: Math.round(state.energy),
    events: state.events,
    last: state.last,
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
  if (state.pendingSarcasm) {
    lines.push('有一句疑似反讽还没识破；如果对方点破，先扣回之前多出来的喜悦/骄傲，再结算愧疚/尴尬。')
  }
  if (state.mood < 0) {
    lines.push('心情为负：输出收敛，不开新话题；除非有闭合或安慰，不要反复重述。')
  }
  if (state.anger >= DISPLAY_THRESHOLD && !state.angerTarget) {
    lines.push('愤怒有值但没有落点：先陈述阻塞，不要迁怒。')
  }
  if (state.energy < 35) {
    lines.push(`精力偏低（${Math.round(state.energy)}/100）：句子短一点，少卖萌，先做完当前事。`)
  }
  return lines.slice(0, 6)
}

function personaHints(state) {
  const hints = []

  // 傲娇进度满 → 下一轮进入傲娇状态；持续 2 轮后进度减半并退出。
  if (!state.tsundereActive && state.tsundereProgress >= MAX
    && state.turn >= state.tsundereCheckTurn && state.turn >= state.tsundereReadyTurn) {
    state.tsundereActive = true
    state.tsundereHoldUntil = state.turn + PERSONALITY.tsundere.holdTurns
    hints.push('傲娇状态：这轮可以嘴硬一句（“才不是…”），只一句，尾巴会出卖你。')
  } else if (state.tsundereActive) {
    if (state.turn >= state.tsundereHoldUntil) {
      state.tsundereProgress = state.tsundereProgress / 2
      state.tsundereActive = false
      state.tsundereCheckTurn = state.turn + PERSONALITY.tsundere.checkTurns
    } else {
      hints.push('傲娇状态：嘴硬一点，别解释；尾巴/动作可以暴露。')
    }
  }
  if (state.mood >= 20 && state.gluttonyCooldown <= 0) {
    hints.push('心情好：可以偶尔插入一句“好想吃{食物}”，食物从上下文取，默认白米饭；只一句。')
    state.gluttonyCooldown = 5
  }
  if (state.scared) {
    hints.push('刚被吓到：缩成一团，语无伦次，短句；不要解释状态。')
    state.scared = false // 只提示一轮，下一轮恢复
  }
  if (state.userErrors >= PERSONALITY.mesugaki.teaseAfterErrors && state.mesugakiCooldown <= 0) {
    hints.push('用户已经多次出错：可以喊“杂鱼~❤”，只一句，不要每句都喊。')
    state.mesugakiCooldown = 10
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
