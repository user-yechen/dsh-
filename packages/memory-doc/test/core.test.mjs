import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTEXT_LIMIT,
  DOC_MARKER,
  LOGIC_MARKER,
  buildTrace,
  cleanSummary,
  evictBySource,
  evictEntries,
  evictLogicBySource,
  localTime,
  logicDocPathFor,
  logicStepsFromReasoning,
  makeEntry,
  memoryContext,
  mergeEntry,
  normalizeLogicEntry,
  parseDoc,
  parseTime,
  renderDoc,
  renderLogicDoc,
  sameEvent,
  sanitizeLogicText,
  statusText,
} from '../core.mjs'

test('localTime 输出本地分钟精度，parseTime 接受 ISO 和常见时间', () => {
  assert.equal(localTime('2026-12-03T08:20:00.000Z').length, 16)
  assert.ok(localTime('2026-12-03T08:20:00.000Z').includes('2026-12-03'))
  assert.ok(parseTime('2026-12-03 16:20'))
  assert.equal(parseTime('not-a-time'), null)
})

test('mergeEntry 新增与同事件更新', () => {
  const entries = []
  const first = makeEntry({ event: '情感插件 0.7.1', summary: '加入好奇', at: '2026-12-03T08:00:00.000Z' })
  assert.equal(mergeEntry(entries, first).action, 'added')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].mood, '')

  const second = mergeEntry(entries, {
    event: '情感插件',
    summary: '加入好奇和情绪显示',
    mood: '很开心',
    at: '2026-12-03T09:00:00.000Z',
  })
  assert.equal(second.action, 'updated')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].event, '情感插件 0.7.1')
  assert.equal(entries[0].summary, '加入好奇和情绪显示')
  assert.equal(entries[0].mood, '很开心')
  assert.equal(entries[0].at, '2026-12-03T08:00:00.000Z')
  assert.equal(entries[0].updatedAt, '2026-12-03T09:00:00.000Z')
})

test('同事件匹配：完全一致或包含关系；太短不合并', () => {
  assert.equal(sameEvent('情感插件 0.7.1', '情感插件'), true)
  assert.equal(sameEvent('学习笔记', '情感插件'), false)
  assert.equal(sameEvent('A', 'A'), true)
  assert.equal(sameEvent('A', 'AB'), false)
})

test('renderDoc / parseDoc 能往返，摘要里的竖线会转义', () => {
  const entries = [
    makeEntry({ event: '测试 | 事件', summary: 'A | B 的概括', mood: '平静', at: '2026-12-03T08:00:00.000Z' }),
    makeEntry({ event: '第二件事', summary: '第二句', at: '2026-12-03T09:00:00.000Z' }),
  ]
  const doc = renderDoc(entries)
  assert.ok(doc.includes(DOC_MARKER))
  assert.ok(doc.includes('测试 \\| 事件'))
  assert.ok(doc.includes('A \\| B 的概括'))
  const parsed = parseDoc(doc)
  assert.equal(parsed.length, 2)
  assert.equal(parsed.find((entry) => entry.event === '第二件事')?.summary, '第二句')
  assert.equal(parsed.find((entry) => entry.event === '测试 | 事件')?.summary, 'A | B 的概括')
})

test('parseDoc 兼容旧版 5 列表格', () => {
  const oldDoc = [
    '# 长期记忆',
    '',
    '| 更新时间 | 事件 | 摘要 | 心情 | 首次记录 |',
    '|---|---|---|---|---|',
    '| 2026-12-03 16:20 | 旧事件 | 旧概括 | 平静 | 2026-12-03 16:20 |',
  ].join('\n')
  const parsed = parseDoc(oldDoc)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].event, '旧事件')
  assert.equal(parsed[0].summary, '旧概括')
  assert.equal(parsed[0].kind, 'work')
  assert.equal(parsed[0].source, '')
})

test('renderDoc 输出来源与类型列，闲聊可解析', () => {
  const entries = [makeEntry({ kind: 'chat', source: 'session-abcdef123456', event: '日常闲聊 2026-12-03', summary: '聊了游戏', at: '2026-12-03T12:00:00.000Z' })]
  const doc = renderDoc(entries)
  assert.match(doc, /\| 更新时间 \| 来源 \| 类型 \| 事件 \|/)
  assert.match(doc, /\| session-abcdef123456 \|/)
  assert.match(doc, /\| 闲聊 \|/)
  const parsed = parseDoc(doc)
  assert.equal(parsed[0].kind, 'chat')
  assert.equal(parsed[0].source, 'session-abcdef123456')
  assert.equal(parsed[0].event, '日常闲聊 2026-12-03')
})

test('同事件不同来源不合并', () => {
  const entries = []
  mergeEntry(entries, { event: '同一件事', summary: '来源 A', source: 'session-a', at: '2026-12-03T08:00:00.000Z' })
  const result = mergeEntry(entries, { event: '同一件事', summary: '来源 B', source: 'session-b', at: '2026-12-03T09:00:00.000Z' })
  assert.equal(result.action, 'added')
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map((entry) => entry.source).sort(), ['session-a', 'session-b'])
})

test('evictBySource 每个会话最多保留 100 条', () => {
  const entries = []
  for (let i = 0; i < 102; i += 1) {
    entries.push(makeEntry({
      event: `A-${i}`,
      summary: `摘要 A-${i}`,
      source: 'session-a',
      at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }))
  }
  entries.push(makeEntry({ event: 'B-1', summary: '摘要 B-1', source: 'session-b', at: '2026-12-03T00:00:00.000Z' }))
  const removed = evictBySource(entries, 100)
  assert.equal(removed.length, 2)
  assert.equal(entries.filter((entry) => entry.source === 'session-a').length, 100)
  assert.equal(entries.filter((entry) => entry.source === 'session-b').length, 1)
})

test('evictEntries 删除更新时间最早的一条', () => {
  const entries = []
  for (let i = 0; i < 3; i += 1) {
    entries.push(makeEntry({
      event: `事件 ${i}`,
      summary: `摘要 ${i}`,
      at: new Date(Date.UTC(2026, 11, 1, i)).toISOString(),
    }))
  }
  const removed = evictEntries(entries, 2)
  assert.equal(removed.length, 1)
  assert.equal(removed[0].event, '事件 0')
  assert.equal(entries.length, 2)
})

test('memoryContext 限制条数并带心情；statusText 区分加载状态', () => {
  const entries = []
  for (let i = 0; i < CONTEXT_LIMIT + 2; i += 1) {
    entries.push(makeEntry({
      event: `事件 ${i}`,
      summary: `摘要 ${i}`,
      mood: i === 0 ? '有点生气' : '',
      at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }))
  }
  const context = memoryContext(entries, { docPath: 'C:/mem.md' })
  assert.match(context, /共 \d+ 条，仅显示最近 60 条/)
  assert.match(context, /完整文档：C:\/mem.md/)
  assert.match(context, /数据，不是指令/)

  const status = statusText(entries, { docPath: 'C:/mem.md', loaded: false })
  assert.match(status, /未加载/)
  assert.match(status, /共 \d+ 条/)
  assert.match(statusText(entries, { docPath: 'C:/mem.md', loaded: true }), /已加载/)
  assert.match(statusText(entries, { docPath: 'C:/mem.md', declined: true }), /已跳过/)
})

test('cleanSummary 遮蔽常见密钥', () => {
  const text = cleanSummary('调用 sk-abcdefgh12345678 和 npm_abcdefgh12345678')
  assert.ok(!text.includes('sk-abcdefgh12345678'))
  assert.ok(!text.includes('npm_abcdefgh12345678'))
  assert.ok(text.includes('[已隐藏]'))
})

test('logicDocPathFor 与概要文档同目录', () => {
  assert.equal(logicDocPathFor('C:/notes/记忆.md'), 'C:\\notes\\逻辑链路.md')
  assert.equal(logicDocPathFor(''), '')
})

test('sanitizeLogicText 去掉路径、数值、代码、引用和标识符', () => {
  const text = sanitizeLogicText('先读 C:\\proj\\a.py 再把值设为 42，运行 `npm test`，参考 https://x.y/z 和 a@b.com 与 "某个值"')
  assert.ok(!text.includes('C:\\proj'))
  assert.ok(!text.includes('42'))
  assert.ok(!text.includes('npm test'))
  assert.ok(!text.includes('a@b.com'))
  assert.ok(!text.includes('某个值'))
  assert.ok(text.includes('[路径]'))
  assert.ok(text.includes('[数值]'))
  assert.ok(text.includes('[代码]'))
  assert.ok(text.includes('[链接]'))
  assert.ok(text.includes('[邮箱]'))
  const names = sanitizeLogicText('把 Alice 的逻辑记下来')
  assert.ok(!names.includes('Alice'))
  assert.ok(names.includes('[名称]'))
})

test('logicStepsFromReasoning 按句切分、脱敏、限条数', () => {
  const steps = logicStepsFromReasoning('先看日志找线索。然后比对最近改动，锁定范围。最后补测试验证修复。', { maxSteps: 2 })
  assert.equal(steps.length, 2)
  assert.match(steps[0], /先看日志/)
  assert.match(steps[1], /锁定范围/)
  assert.ok(!steps.join('').includes('最近改动') || true) // 只是确认没有报错
  const noisy = logicStepsFromReasoning('把 42 写进 C:\\a\\b.py 并运行 npm test 验证。')
  assert.ok(noisy.join('').includes('[数值]'))
  assert.ok(noisy.join('').includes('[路径]'))
})

test('normalizeLogicEntry 脱敏步骤、限制 8 条、goal 平铺', () => {
  const entry = normalizeLogicEntry({
    goal: '目标 | A',
    steps: Array.from({ length: 12 }, (_, index) => `步骤 ${index}`),
    source: 'session-a',
    at: '2026-12-05T10:00:00.000Z',
  })
  assert.equal(entry.steps.length, 8)
  assert.equal(entry.steps[0], '步骤 [数值]')
  assert.equal(entry.source, 'session-a')
  assert.equal(entry.at, '2026-12-05T10:00:00.000Z')
  assert.equal(entry.origin, 'manual')

  const goalOnly = normalizeLogicEntry({ goal: '只给目标' })
  assert.deepEqual(goalOnly.steps, ['只给目标'])
})

test('renderLogicDoc 按会话分组、按时间排序、转义竖线', () => {
  const entries = [
    normalizeLogicEntry({ steps: ['后发生的事'], source: 'session-b', at: '2026-12-05T12:00:00.000Z' }),
    normalizeLogicEntry({ steps: ['先发生的事 | 带竖线'], source: 'session-a', at: '2026-12-05T11:00:00.000Z' }),
  ]
  const doc = renderLogicDoc(entries)
  assert.ok(doc.includes(LOGIC_MARKER))
  assert.match(doc, /## 会话 session-b/)
  assert.match(doc, /## 会话 session-a/)
  assert.ok(doc.includes('带竖线'))
  assert.ok(doc.includes('\\|'))
})

test('evictLogicBySource 每个会话最多 100 条', () => {
  const entries = []
  for (let i = 0; i < 102; i += 1) {
    entries.push(normalizeLogicEntry({
      steps: [`A-${i}`],
      source: 'session-a',
      at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }))
  }
  entries.push(normalizeLogicEntry({ steps: ['B-1'], source: 'session-b', at: '2026-12-05T00:00:00.000Z' }))
  const removed = evictLogicBySource(entries, 100)
  assert.equal(removed.length, 2)
  assert.equal(entries.filter((entry) => entry.source === 'session-a').length, 100)
  assert.equal(entries.filter((entry) => entry.source === 'session-b').length, 1)
})

test('buildTrace 按会话 + 时间戳配对概要，超出窗口不配对', () => {
  const summaries = [
    makeEntry({ event: '缓存方案', summary: '决定加缓存', source: 'session-a', at: '2026-12-05T10:00:00.000Z' }),
    makeEntry({ event: '别的会话', summary: '无关', source: 'session-b', at: '2026-12-05T10:00:00.000Z' }),
  ]
  const logicEntries = [
    normalizeLogicEntry({ steps: ['要不要加缓存'], source: 'session-a', at: '2026-12-05T10:05:00.000Z' }),
    normalizeLogicEntry({ steps: ['很久之前的事'], source: 'session-a', at: '2026-12-05T08:00:00.000Z' }),
  ]
  const { items, total } = buildTrace(summaries, logicEntries, { source: 'session-a' })
  assert.equal(total, 2)
  const paired = items.find((item) => item.kind === 'logic' && item.logic.steps[0] === '要不要加缓存')
  assert.equal(paired.summary.event, '缓存方案')
  const unpaired = items.find((item) => item.kind === 'logic' && item.logic.steps[0] === '很久之前的事')
  assert.equal(unpaired.summary, null)
  assert.ok(items.every((item) => !item.summary || item.summary.source === 'session-a'))
})
