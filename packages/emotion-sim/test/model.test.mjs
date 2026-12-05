import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BEHAVIOR_THRESHOLD,
  MAX,
  advanceTurn,
  applyEvent,
  createState,
  gateAction,
  observeTask,
  repeatedTasks,
  setCompanionMode,
  safetyCritical,
  classifyTask,
  currentEmotion,
  decayTo,
  expressionOf,
  migrate,
  renderContext,
  snapshot,
} from '../model.mjs'

const now = Date.UTC(2026, 11, 4, 0, 0, 0)
const obj = (state, key) => state.objects[key]
const close = (a, b, eps = 0.01) => Math.abs(a - b) <= eps

test('恶意被骂：骄傲分支给愤怒和关系下降，不给愧疚', () => {
  const s = createState(now)
  s.self = 60
  const target = '甲'
  applyEvent(s, { kind: 'insult', target, targetType: 'person', malicious: true, severity: 60, note: '无端骂' }, now)
  assert.ok(s.anger > 0)
  assert.equal(s.mood, 0)
  assert.equal(obj(s, target).guilt, 0)
  assert.ok(obj(s, target).like < 0)
})

test('恶意被骂：自卑 + 喜欢 → 害怕/委屈/悲伤；负向喜欢 → 悲伤转愤怒', () => {
  const a = createState(now)
  a.self = -60
  a.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(a, { kind: 'insult', target: '甲', targetType: 'person', malicious: true, severity: 60 }, now)
  assert.ok(obj(a, '甲').fear > 0)
  assert.ok(a.grievance > 0)
  assert.ok(a.mood < 0)
  assert.equal(obj(a, '甲').guilt, 0)

  const b = createState(now)
  b.self = -60
  applyEvent(b, { kind: 'insult', target: '甲', targetType: 'person', malicious: true, severity: 60 }, now)
  // 先建立负向关系，再骂一次
  obj(b, '甲').like = -40
  const beforeMood = b.mood
  applyEvent(b, { kind: 'insult', target: '甲', targetType: 'person', malicious: true, severity: 60 }, now)
  assert.ok(b.anger > 0)
  assert.equal(b.mood, beforeMood) // 不再往悲伤走
})

test('无恶意被骂：复杂度越高愧疚越小；负向关系不涨害怕', () => {
  const simple = createState(now)
  simple.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(simple, {
    kind: 'insult', target: '甲', targetType: 'person', malicious: false,
    severity: 60, complexity: 10, intent: 'negligent',
  }, now)
  const hard = createState(now)
  hard.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(hard, {
    kind: 'insult', target: '甲', targetType: 'person', malicious: false,
    severity: 60, complexity: 90, intent: 'negligent',
  }, now)
  assert.ok(obj(simple, '甲').guilt > obj(hard, '甲').guilt)
  assert.ok(obj(simple, '甲').fear > 0)
  assert.ok(simple.grievance > 0)
  assert.ok(simple.mood < 0)

  const dislike = createState(now)
  dislike.objects['甲'] = { key: '甲', kind: 'person', like: -50, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(dislike, {
    kind: 'insult', target: '甲', targetType: 'person', malicious: false,
    severity: 60, complexity: 10, intent: 'negligent',
  }, now)
  assert.equal(obj(dislike, '甲').fear, 0)
  assert.equal(dislike.mood, 0)
})

test('被夸：真心夸按自我轴分支；奉承不涨喜悦/骄傲、不涨愤怒', () => {
  const proud = createState(now)
  proud.self = 50
  applyEvent(proud, { kind: 'praise', target: '甲', targetType: 'person', intensity: 60, sincerity: 'sincere' }, now)
  assert.ok(proud.mood > 0)
  assert.ok(proud.self > 50)
  assert.ok(obj(proud, '甲').gratitude > 0)

  const humble = createState(now)
  humble.self = -50
  applyEvent(humble, { kind: 'praise', target: '甲', targetType: 'person', intensity: 60, sincerity: 'sincere' }, now)
  assert.ok(obj(humble, '甲').gratitude > 20)
  assert.ok(humble.self > -50)

  const flattery = createState(now)
  flattery.mood = 10
  flattery.self = 10
  applyEvent(flattery, { kind: 'praise', target: '甲', targetType: 'person', intensity: 60, sincerity: 'flattery' }, now)
  assert.equal(flattery.mood, 10)
  assert.equal(flattery.self, 10)
  assert.ok(flattery.embarrassment > 0)
  assert.ok(obj(flattery, '甲').like < 0)
})

test('反讽：当场识破不涨尴尬；误认成夸后点破全额扣回，不二次扣', () => {
  const detected = createState(now)
  detected.self = 30
  applyEvent(detected, {
    kind: 'praise', target: '甲', targetType: 'person', intensity: 60,
    sincerity: 'sarcasm', detected: true, sharpness: 70,
  }, now)
  assert.equal(detected.mood, 0)
  assert.equal(detected.self, 30)
  assert.equal(detected.embarrassment, 0)
  assert.ok(detected.anger > 0)
  assert.ok(obj(detected, '甲').guilt > 0)
  assert.ok(obj(detected, '甲').like < 0)

  const fooled = createState(now)
  fooled.self = 30
  fooled.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(fooled, { kind: 'praise', target: '甲', targetType: 'person', intensity: 60, sincerity: 'sarcasm', detected: false }, now)
  const joyAfterPraise = fooled.mood
  const prideAfterPraise = fooled.self
  assert.ok(joyAfterPraise > 0)
  assert.ok(prideAfterPraise > 30)

  applyEvent(fooled, { kind: 'reveal_sarcasm', target: '甲', targetType: 'person' }, now)
  assert.ok(close(fooled.mood, 0), `mood=${fooled.mood}`)
  assert.ok(close(fooled.self, 30), `self=${fooled.self}`)
  assert.ok(fooled.anger > 0)
  assert.ok(fooled.embarrassment > 0)
  assert.ok(obj(fooled, '甲').like < 60)
})

test('安慰：按关系打折降害怕，不直接加感激；道歉三档', () => {
  const liked = createState(now)
  liked.objects['甲'] = { key: '甲', kind: 'person', like: 80, fear: 60, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(liked, { kind: 'comfort', target: '甲', targetType: 'person', intensity: 60 }, now)
  assert.ok(obj(liked, '甲').fear < 60)
  assert.ok(obj(liked, '甲').like > 80)
  assert.equal(obj(liked, '甲').gratitude, 0)

  const disliked = createState(now)
  disliked.objects['甲'] = { key: '甲', kind: 'person', like: -80, fear: 60, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(disliked, { kind: 'comfort', target: '甲', targetType: 'person', intensity: 60 }, now)
  assert.ok(obj(disliked, '甲').fear > obj(liked, '甲').fear) // 讨厌的人安慰效果更差

  const angry = createState(now)
  angry.anger = 60
  angry.angerTarget = '甲'
  applyEvent(angry, { kind: 'apology', target: '甲', targetType: 'person', intensity: 60, sincerity: 'sincere' }, now)
  assert.ok(angry.anger < 60)

  const arrogant = createState(now)
  arrogant.anger = 60
  arrogant.angerTarget = '甲'
  applyEvent(arrogant, { kind: 'apology', target: '甲', targetType: 'person', intensity: 60, sincerity: 'arrogant' }, now)
  assert.ok(arrogant.anger > 60)
})

test('收获新思路：难度增加充实，好奇不变；别人引导加感激和关系', () => {
  const self = createState(now)
  applyEvent(self, { kind: 'idea', target: '题', targetType: 'object', intensity: 60, difficulty: 20, source: 'self' }, now)
  const selfJoy = self.mood
  assert.ok(self.fulfillment > 0)
  assert.ok(self.self > 0)
  assert.equal(self.curiosity, 0)

  const hard = createState(now)
  applyEvent(hard, { kind: 'idea', target: '题', targetType: 'object', intensity: 60, difficulty: 90, source: 'self' }, now)
  assert.ok(hard.fulfillment > self.fulfillment)

  const other = createState(now)
  applyEvent(other, { kind: 'idea', target: '我', targetType: 'person', intensity: 60, difficulty: 50, source: 'other', helper: '甲' }, now)
  assert.ok(obj(other, '甲').gratitude > 0)
  assert.ok(obj(other, '甲').like > 0)
})

test('无收获：闲聊不结算；任务失败给失望/焦虑/无奈', () => {
  const chat = createState(now)
  applyEvent(chat, { kind: 'failure', target: '聊', targetType: 'topic', taskRelated: false, expectationGap: 80 }, now)
  assert.equal(chat.disappointment, 0)
  assert.equal(chat.anxiety, 0)
  assert.equal(chat.helplessness, 0)

  const task = createState(now)
  task.objects['甲'] = { key: '甲', kind: 'person', like: 70, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(task, { kind: 'failure', target: '甲', targetType: 'person', taskRelated: true, expectationGap: 80, control: 20 }, now)
  assert.ok(task.disappointment > 0)
  assert.ok(task.anxiety > 0)
  assert.ok(task.helplessness > 0)
})

test('不被认可：只小降心情，不降关系；害怕只在正向关系时出现', () => {
  const s = createState(now)
  s.mood = 40
  s.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  const likeBefore = obj(s, '甲').like
  applyEvent(s, { kind: 'recognition', target: '甲', targetType: 'person', recognized: false, intensity: 50 }, now)
  assert.ok(s.mood < 40)
  assert.equal(obj(s, '甲').like, likeBefore)
  assert.ok(obj(s, '甲').fear > 0)

  const neg = createState(now)
  neg.objects['甲'] = { key: '甲', kind: 'person', like: -60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(neg, { kind: 'recognition', target: '甲', targetType: 'person', recognized: false, intensity: 50 }, now)
  assert.equal(obj(neg, '甲').fear, 0)
})

test('时间：活泼缩短愤怒/悲伤半衰期，害怕 6h；floor 与 seen', () => {
  const s = createState(now)
  s.anger = 80
  s.mood = -80
  s.objects['题'] = { key: '题', kind: 'object', like: 0, fear: 80, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 3, lastSeen: now }
  decayTo(s, now + 6 * 3600e3)
  assert.ok(close(s.anger, 28.28, 0.2), `anger=${s.anger}`)
  assert.ok(close(Math.abs(s.mood), 34.75, 0.2), `mood=${s.mood}`)
  assert.ok(close(obj(s, '题').fear, 45, 0.1))

  decayTo(s, now + 72 * 3600e3)
  assert.ok(s.anger < 1)
  assert.ok(close(s.mood, -10, 0.1), `mood=${s.mood}`)
  assert.ok(close(obj(s, '题').fear, 10, 0.1), `fear=${obj(s, '题').fear}`)

  const positive = createState(now)
  positive.mood = 1
  positive.objects['题'] = { key: '题', kind: 'object', like: 0, fear: 10, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 3, lastSeen: now }
  decayTo(positive, now + 1000)
  assert.equal(obj(positive, '题').seen, 0)
})

test('1.5 倍：第一次对象事件不乘，第二次才乘；人事件不乘', () => {
  const s = createState(now)
  applyEvent(s, { kind: 'blocked', target: '题', targetType: 'object' }, now)
  const first = s.anger
  assert.ok(first > 0)
  assert.equal(obj(s, '题').seen, 1)

  applyEvent(s, { kind: 'blocked', target: '题', targetType: 'object' }, now)
  assert.ok(s.anger > first * 1.5) // 当前值×1.5 + 新增量
  assert.equal(obj(s, '题').seen, 2)

  const person = createState(now)
  person.anger = 20
  applyEvent(person, { kind: 'insult', target: '甲', targetType: 'person', malicious: false, severity: 20 }, now)
  assert.equal(obj(person, '甲').seen, 0)
})

test('心情回正后 seen 清零，再次遇到按第一次算', () => {
  const s = createState(now)
  applyEvent(s, { kind: 'blocked', target: '题', targetType: 'object' }, now)
  applyEvent(s, { kind: 'satisfied', target: '题', targetType: 'object' }, now)
  assert.equal(obj(s, '题').seen, 0)
  assert.ok(s.mood > 0)
  applyEvent(s, { kind: 'blocked', target: '题', targetType: 'object' }, now)
  assert.equal(obj(s, '题').seen, 0) // 心情还是正的，不记仇
})

test('性格：活泼提高喜悦增幅并加快愤怒衰减', () => {
  const praise = createState(now)
  applyEvent(praise, { kind: 'praise', target: '甲', targetType: 'person', intensity: 50, sincerity: 'sincere' }, now)
  assert.ok(praise.mood > 25) // 基础 25，活泼 ×1.2

  const anger = createState(now)
  anger.anger = 80
  decayTo(anger, now + 6 * 3600e3)
  assert.ok(anger.anger < 30) // 4h 半衰期，6h 后约 28
})

test('性格：机灵在获得新思路时额外削负面；受挫时非愤怒涨幅 ×0.8', () => {
  const idea = createState(now)
  idea.anger = 40
  idea.grievance = 30
  idea.anxiety = 20
  applyEvent(idea, { kind: 'idea', target: '题', targetType: 'object', intensity: 30, source: 'self' }, now)
  assert.ok(idea.anger < 40)
  assert.ok(idea.grievance < 30)
  assert.ok(idea.anxiety < 20)

  const blocked = createState(now)
  applyEvent(blocked, { kind: 'blocked', target: '题', targetType: 'object' }, now)
  assert.ok(close(blocked.grievance, 2.4, 0.01), `grievance=${blocked.grievance}`)
  assert.ok(blocked.anger >= 5) // 愤怒不打折
})

test('性格：傲娇被夸/被点破加害羞；雌小鬼累计用户出错并在受惊时缩起来', () => {
  const tsundere = createState(now)
  applyEvent(tsundere, { kind: 'praise', target: '甲', targetType: 'person', intensity: 40, sincerity: 'sincere' }, now)
  assert.ok(tsundere.embarrassment >= 6)

  const exposed = createState(now)
  exposed.objects['甲'] = { key: '甲', kind: 'person', like: 40, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(exposed, { kind: 'observed', target: '甲', targetType: 'person' }, now)
  assert.ok(exposed.embarrassment >= 8)

  const tease = createState(now)
  applyEvent(tease, { kind: 'failure', target: '甲', targetType: 'person', taskRelated: true, userError: true, expectationGap: 50, control: 50 }, now)
  assert.equal(tease.userErrors, 1)
  applyEvent(tease, { kind: 'failure', target: '甲', targetType: 'person', taskRelated: true, userError: true, expectationGap: 50, control: 50 }, now)
  assert.equal(tease.userErrors, 2)
  const teaseContext = renderContext(tease, now + 5000)
  assert.ok(teaseContext.includes('杂鱼'))

  const scared = createState(now)
  scared.self = -80
  scared.objects['甲'] = { key: '甲', kind: 'person', like: 50, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(scared, { kind: 'insult', target: '甲', targetType: 'person', malicious: true, severity: 80 }, now)
  assert.equal(scared.scared, true)
  const scaredContext = renderContext(scared, now + 5000)
  assert.ok(scaredContext.includes('缩成一团'))
})

test('傲娇进度：被夸积攒、被骂回退；满了下一轮触发，2 轮后减半，再等 10 轮', () => {
  const s = createState(now)
  // 被夸积攒，被骂回退略大
  applyEvent(s, { kind: 'praise', target: '甲', targetType: 'person', intensity: 30, sincerity: 'sincere' }, now)
  assert.ok(s.tsundereProgress > 0)
  const afterPraise = s.tsundereProgress
  applyEvent(s, { kind: 'insult', target: '甲', targetType: 'person', malicious: false, severity: 20 }, now)
  assert.ok(s.tsundereProgress < afterPraise)

  // 攒满：下一轮进入傲娇状态
  const full = createState(now)
  for (let i = 0; i < 13; i += 1) {
    applyEvent(full, { kind: 'praise', target: '甲', targetType: 'person', intensity: 30, sincerity: 'sincere' }, now)
  }
  assert.ok(full.tsundereProgress >= 100)
  assert.equal(full.tsundereReadyTurn, 1)
  advanceTurn(full, now + 1000)
  assert.ok(renderContext(full, now + 1000).includes('傲娇状态'))
  assert.equal(full.tsundereActive, true)

  // 2 轮后进度减半并退出
  advanceTurn(full, now + 2000)
  renderContext(full, now + 2000)
  advanceTurn(full, now + 3000)
  const exit = renderContext(full, now + 3000)
  assert.ok(!exit.includes('傲娇状态'))
  assert.equal(full.tsundereActive, false)
  assert.ok(close(full.tsundereProgress, 50, 1))

  // 被骂降低进度；如果处于傲娇状态则立即退出
  const active = createState(now)
  active.tsundereProgress = 100
  active.tsundereActive = true
  active.tsundereHoldUntil = 99
  applyEvent(active, { kind: 'insult', target: '甲', targetType: 'person', malicious: false, severity: 20 }, now)
  assert.equal(active.tsundereActive, false)
  assert.ok(active.tsundereProgress < 100)

  // 心情好时贪吃提示
  const hungry = createState(now)
  hungry.mood = 40
  hungry.gluttonyCooldown = 0
  advanceTurn(hungry, now + 1000)
  assert.ok(renderContext(hungry, now + 1000).includes('好想吃'))
})

test('迁移 v5：保留心情/自我与对象关系', () => {
  const s = migrate({
    v: 5,
    t: now,
    mood: 0.5,
    pride: 0.3,
    topics: { 甲: { valence: -0.4, n: 3 } },
    fear: 0.2,
    gratitude: 0.4,
  })
  assert.equal(s.v, 8)
  assert.ok(close(s.mood, 50))
  assert.ok(close(s.self, 30))
  assert.ok(close(obj(s, '甲').like, -40))
  assert.ok(close(obj(s, 'legacy').fear, 20))
})

test('同伴模式默认关闭：gate 不生效', () => {
  const s = createState(now)
  const result = gateAction(s, { action: 'refuse', target: '甲', task: '再总结一遍', reason: '烦' }, now)
  assert.equal(result.ok, false)
  assert.match(result.message, /未开启/)
  assert.equal(s.companion.mode, 'off')
  assert.equal(s.companion.audit.length, 0)
})

test('同伴模式：情绪过阈值时可拒绝，代价记关系账并写审计', () => {
  const s = createState(now)
  setCompanionMode(s, 'noncritical')
  s.anger = 60
  s.angerTarget = '甲'
  const result = gateAction(s, { action: 'refuse', target: '甲', task: '再总结一遍', reason: '讲过三遍了' }, now)
  assert.equal(result.ok, true)
  assert.ok(obj(s, '甲').like < 0)
  assert.equal(s.companion.audit.length, 1)
  assert.equal(s.companion.audit[0].action, 'refuse')
})

test('同伴模式：安全/紧急任务强制绕过', () => {
  const s = createState(now)
  setCompanionMode(s, 'all')
  s.anger = 90
  const result = gateAction(s, { action: 'refuse', target: '甲', task: '上生产环境发布', reason: '不想' }, now)
  assert.equal(result.ok, false)
  assert.match(result.message, /绕过/)
  assert.equal(safetyCritical('删库回滚'), true)
  assert.equal(safetyCritical('帮我总结这段话'), false)
})

test('同伴模式：压力不足不允许拒绝；override 记被强迫', () => {
  const s = createState(now)
  setCompanionMode(s, 'noncritical')
  const refused = gateAction(s, { action: 'refuse', target: '甲', task: '总结', reason: '不想' }, now)
  assert.equal(refused.ok, false)
  assert.match(refused.message, /压力不足/)
  const override = gateAction(s, { action: 'override', target: '甲', task: '总结' }, now)
  assert.equal(override.ok, true)
  assert.ok(obj(s, '甲').like < 0)
  assert.equal(s.companion.audit.at(-1).action, 'override')
})

test('行为账：同类任务重复三次给出腻提示，关系账不动', () => {
  const s = createState(now)
  observeTask(s, '帮我总结一下这段', now)
  observeTask(s, '再总结一遍', now + 1000)
  observeTask(s, '把内容总结成要点', now + 2000)
  const reps = repeatedTasks(s)
  assert.ok(reps.some((item) => item.kind === 'summarize' && item.n === 3))
  const context = renderContext(s, now + 3000)
  assert.match(context, /重复/)
  assert.equal(obj(s, '用户')?.like ?? 0, 0)
  assert.deepEqual(classifyTask('帮我翻译并整理成表格').sort(), ['format', 'translate'].sort())
})

test('闭合开关：悲伤生成未闭合，安慰后闭合且心情快速回升', () => {
  const s = createState(now)
  s.objects['甲'] = { key: '甲', kind: 'person', like: 60, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  applyEvent(s, { kind: 'sad', target: '甲', targetType: 'person', note: '项目黄了' }, now)
  assert.ok(s.mood < 0)
  assert.equal(s.openLoops.filter((item) => item.state === 'open').length, 1)
  const before = s.mood
  applyEvent(s, { kind: 'comfort', target: '甲', targetType: 'person', intensity: 60 }, now + 1000)
  assert.equal(s.openLoops.filter((item) => item.state === 'open').length, 0)
  assert.ok(s.mood > before)
})

test('当前情感与表现：愤怒/委屈高且关系亲密时走撒娇', () => {
  const s = createState(now)
  s.anger = 80
  s.grievance = 70
  s.objects['甲'] = { key: '甲', kind: 'person', like: 80, fear: 0, gratitude: 0, guilt: 0, sympathy: 0, contempt: 0, seen: 0, lastSeen: now }
  s.angerTarget = '甲'
  assert.equal(expressionOf(s), '委屈控诉')
  assert.ok(currentEmotion(s).length > 0)
  assert.ok(snapshot(s).emotion.length > 0)
})
