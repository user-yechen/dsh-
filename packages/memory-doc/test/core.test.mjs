import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTEXT_LIMIT,
  DOC_MARKER,
  cleanSummary,
  evictBySource,
  evictEntries,
  localTime,
  makeEntry,
  memoryContext,
  mergeEntry,
  parseDoc,
  parseTime,
  renderDoc,
  sameEvent,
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
