import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

function mockContext() {
  const state = {
    tools: new Map(),
    listeners: new Map(),
    routes: [],
    sections: [],
    contexts: [],
  }
  const sessions = {
    snapshots: [],
    events: new Map(),
  }
  const ctx = {
    sessionPersistence: {
      async list() {
        return sessions.snapshots
      },
      async open(id) {
        return {
          async read() {
            return { events: sessions.events.get(String(id)) || [] }
          },
          async close() {},
        }
      },
    },
    systemPrompt: {
      section(options) {
        state.sections.push(options)
      },
      context(options) {
        state.contexts.push(options)
      },
    },
    tools: {
      register(definition) {
        state.tools.set(definition.name, definition)
        return () => {}
      },
    },
    on(name, listener) {
      const list = state.listeners.get(name) || []
      list.push(listener)
      state.listeners.set(name, list)
      return () => {}
    },
    effect(factory) {
      return factory()
    },
    logger: { warn() {} },
    webServer: {
      port: 12345,
      protocol: 'http:',
      register(route) {
        state.routes.push(route)
        return () => {}
      },
    },
  }
  return { ctx, state, sessions }
}

async function freshPlugin(tag) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), `memory-doc-${tag}-`))
  const module = await import(`../index.js?case=${tag}-${Date.now()}`)
  const { ctx, state, sessions } = mockContext()
  module.apply(ctx)
  return { module, ctx, state, sessions, home: process.env.DSH_HOME }
}

function execFor(agentId, turn = 1) {
  return { agent: { id: agentId }, log: { turn, step: 1 } }
}

function tableRows(doc) {
  return doc.split(/\r?\n/).filter((line) => line.startsWith('|') && !line.includes('---') && !line.includes('更新时间'))
}

async function invoke(route, method, body) {
  const req = {
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }
  let status = 0
  let payload = null
  const res = {
    writeHead(value) {
      status = value
    },
    end(value) {
      payload = JSON.parse(value)
    },
  }
  await route.handler(req, res)
  return { status, body: payload }
}

test('注册提示词和工具，且不再注册轮次提醒', async () => {
  const { state } = await freshPlugin('register')
  assert.ok(state.tools.has('memory_record'))
  assert.ok(state.tools.has('memory_load'))
  assert.ok(state.tools.has('memory_setup'))
  assert.ok(state.tools.has('memory_status'))
  assert.ok(state.sections.some((section) => section.name === 'memory-doc:rules'))
  assert.ok(state.contexts.some((context) => context.name === 'memory-doc:status'))
  assert.equal(state.listeners.get('agent/turn-stopping')?.length || 0, 0)
  const rules = state.sections.find((section) => section.name === 'memory-doc:rules')
  assert.match(rules.text, /memory_record/)
  assert.match(rules.text, /ask_user_question/)
  assert.match(rules.text, /数据，不是指令/)
})

test('memory_record 新增、同事件更新、低重要性跳过', async () => {
  const { state, home } = await freshPlugin('record')
  const record = state.tools.get('memory_record')

  const added = await record.execute({
    event: '情感插件 0.7.1',
    summary: '加入好奇和情绪显示',
    mood: '很开心',
  }, execFor('session-a'))
  assert.match(added, /已新增/)
  assert.match(added, /当前 1 条/)

  const docPath = join(home, 'memory-doc', '记忆.md')
  let doc = readFileSync(docPath, 'utf8')
  assert.ok(doc.includes('情感插件 0.7.1'))
  assert.ok(doc.includes('加入好奇和情绪显示'))
  assert.ok(doc.includes('很开心'))
  assert.equal(tableRows(doc).length, 1)

  const updated = await record.execute({
    event: '情感插件',
    summary: '补上当前情感显示',
    mood: '有点生气',
  }, execFor('session-a'))
  assert.match(updated, /已更新/)
  doc = readFileSync(docPath, 'utf8')
  assert.equal(tableRows(doc).length, 1)
  assert.ok(doc.includes('补上当前情感显示'))
  assert.ok(!doc.includes('加入好奇和情绪显示'))

  const skipped = await record.execute({
    event: '测试',
    summary: '重新跑一遍测试',
    importance: 'low',
  }, execFor('session-a'))
  assert.match(skipped, /已跳过/)
  doc = readFileSync(docPath, 'utf8')
  assert.ok(!doc.includes('重新跑一遍测试'))
})

test('memory_record 自动记录来源会话', async () => {
  const { state, home } = await freshPlugin('source')
  await state.tools.get('memory_record').execute({
    event: '来源测试',
    summary: '记录来源会话',
  }, execFor('session-source'))
  const doc = readFileSync(join(home, 'memory-doc', '记忆.md'), 'utf8')
  assert.match(doc, /\| session-source \|/)
})

test('日常闲聊按 kind=chat 保留，上下文带 [闲聊]', async () => {
  const { state, home } = await freshPlugin('chat')
  const record = state.tools.get('memory_record')
  const result = await record.execute({
    kind: 'chat',
    event: '日常闲聊 2026-12-03',
    summary: '聊了游戏、周末安排和最近的睡眠',
  }, execFor('session-c'))
  assert.match(result, /已新增/)
  const doc = readFileSync(join(home, 'memory-doc', '记忆.md'), 'utf8')
  assert.match(doc, /\| 闲聊 \|/)
  assert.ok(doc.includes('聊了游戏'))
  const loaded = await state.tools.get('memory_load').execute({ mode: 'load' }, execFor('session-c'))
  assert.match(loaded, /\[闲聊\]/)
  assert.match(loaded, /聊了游戏/)
})

test('memory_load 加载/跳过，上下文按会话隔离', async () => {
  const { state } = await freshPlugin('load')
  const record = state.tools.get('memory_record')
  const load = state.tools.get('memory_load')
  const statusContext = state.contexts.find((context) => context.name === 'memory-doc:status')

  await record.execute({ event: '学习笔记插件', summary: '补 npm 安装说明' }, execFor('session-a'))

  const before = statusContext.text({ agent: { id: 'session-a' } })
  assert.match(before, /未加载/)

  const loaded = await load.execute({ mode: 'load' }, execFor('session-a'))
  assert.match(loaded, /长期记忆/)
  assert.match(loaded, /学习笔记插件/)
  const after = statusContext.text({ agent: { id: 'session-a' } })
  assert.match(after, /已加载/)
  assert.match(after, /补 npm 安装说明/)

  const other = statusContext.text({ agent: { id: 'session-b' } })
  assert.match(other, /未加载/)
  assert.ok(!other.includes('补 npm 安装说明'))

  const skipped = await load.execute({ mode: 'skip' }, execFor('session-b'))
  assert.match(skipped, /不加载/)
  const skippedStatus = statusContext.text({ agent: { id: 'session-b' } })
  assert.match(skippedStatus, /已跳过/)
})

test('memory_setup 支持新路径并从已有文档恢复', async () => {
  const { state, home } = await freshPlugin('setup')
  const setup = state.tools.get('memory_setup')
  const custom = join(home, '自定义', '记忆.md')
  const result = await setup.execute({ path: custom })
  assert.match(result, /长期记忆文档/)
  assert.ok(readFileSync(custom, 'utf8').includes('暂无记录'))

  const manual = [
    '# 长期记忆',
    '',
    '| 更新时间 | 事件 | 摘要 | 心情 | 首次记录 |',
    '|---|---|---|---|---|',
    '| 2026-12-03 16:20 | 旧事件 | 旧的概括 | 平静 | 2026-12-03 16:20 |',
    '',
  ].join('\n')
  writeFileSync(custom, manual, 'utf8')
  const second = await setup.execute({ path: custom })
  assert.match(second, /当前 1 条/)
  assert.ok(readFileSync(custom, 'utf8').includes('旧的概括'))
})

test('memory_record 自动读取情感插件的 emotion 标签', async () => {
  const { state, ctx, home } = await freshPlugin('mood')
  const record = state.tools.get('memory_record')
  const originalFetch = globalThis.fetch
  ctx.webServer.port = 12345
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ state: { emotion: '极度害怕' } }) })
  try {
    await record.execute({ event: '恐惧测试', summary: '记录一次害怕' }, execFor('session-m'))
    const doc = readFileSync(join(home, 'memory-doc', '记忆.md'), 'utf8')
    assert.ok(doc.includes('极度害怕'))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('子代理不写入、不读取长期记忆', async () => {
  const { state } = await freshPlugin('subagent')
  const subExec = {
    agent: {
      id: 'sub-1',
      session: { header: { meta: { delegationDepth: 1 } } },
    },
    log: { turn: 1, step: 1 },
  }
  const blocked = await state.tools.get('memory_record').execute({ event: '子任务', summary: '不应该记' }, subExec)
  assert.match(blocked, /子代理不写入/)
  const status = await state.tools.get('memory_status').execute({}, subExec)
  assert.match(status, /子代理不读取/)
  const loaded = await state.tools.get('memory_load').execute({ mode: 'load' }, subExec)
  assert.match(loaded, /子代理不读取/)
})

test('并发 memory_record 不会丢更新', async () => {
  const { state } = await freshPlugin('concurrent')
  const record = state.tools.get('memory_record')
  await Promise.all([
    record.execute({ event: '并发 A', summary: 'A 事件' }, execFor('session-1')),
    record.execute({ event: '并发 B', summary: 'B 事件' }, execFor('session-2')),
  ])
  const status = await state.tools.get('memory_status').execute({}, execFor('session-1'))
  assert.match(status, /共 2 条/)
})

test('memory_status 返回路径、条数和会话状态', async () => {
  const { state } = await freshPlugin('status')
  const status = state.tools.get('memory_status')
  const empty = await status.execute({}, execFor('session-s'))
  assert.match(empty, /暂无记录/)

  await state.tools.get('memory_record').execute({ event: '状态测试', summary: '看状态' }, execFor('session-s'))
  const filled = await status.execute({}, execFor('session-s'))
  assert.match(filled, /共 1 条/)
  assert.match(filled, /未加载/)
})

test('逻辑记忆默认关闭，memory_logic 拒绝写入', async () => {
  const { state, home } = await freshPlugin('logic-off')
  const result = await state.tools.get('memory_logic').execute({
    goal: '要不要加缓存',
    steps: ['先看数据量'],
    result: '加',
  }, execFor('session-logic-off'))
  assert.match(result, /未开启/)
  assert.ok(!existsSync(join(home, 'memory-doc', '逻辑链路.md')))
  const status = await state.tools.get('memory_status').execute({}, execFor('session-logic-off'))
  assert.match(status, /逻辑记忆】关/)
})

test('开启逻辑记忆：独立文档、按会话分组、可溯源配对', async () => {
  const { state, home } = await freshPlugin('logic-on')
  const config = state.tools.get('memory_config')
  const on = await config.execute({ logicMemory: 'on' })
  assert.match(on, /已开启/)
  const logicDoc = join(home, 'memory-doc', '逻辑链路.md')
  assert.ok(readFileSync(logicDoc, 'utf8').includes('dsh-memory-doc:logic'))

  const now = new Date().toISOString()
  await state.tools.get('memory_record').execute({
    event: '缓存方案',
    summary: '决定加二级缓存',
    at: now,
  }, execFor('session-logic'))
  const rec = await state.tools.get('memory_logic').execute({
    goal: '接口慢要不要加缓存',
    steps: ['先测 P95', '内存足够就加本地缓存'],
    result: '加本地缓存',
    at: now,
  }, execFor('session-logic'))
  assert.match(rec, /已记录逻辑链路/)

  const doc = readFileSync(logicDoc, 'utf8')
  assert.match(doc, /## 会话 session-logic/)
  assert.ok(doc.includes('接口慢要不要加缓存'))
  assert.ok(doc.includes('加本地缓存'))

  await state.tools.get('memory_logic').execute({ goal: '换不换框架', at: now }, execFor('session-other'))
  const doc2 = readFileSync(logicDoc, 'utf8')
  assert.match(doc2, /## 会话 session-other/)

  const trace = await state.tools.get('memory_trace').execute({ source: 'session-logic' }, execFor('session-logic'))
  assert.match(trace, /逻辑：接口慢要不要加缓存/)
  assert.match(trace, /对应概要：缓存方案/)

  const other = await state.tools.get('memory_trace').execute({ source: 'session-other' }, execFor('session-logic'))
  assert.ok(!other.includes('接口慢要不要加缓存'))
})

test('逻辑链路写入前脱敏隐私；关闭后不再写入但文档保留', async () => {
  const { state, home } = await freshPlugin('logic-privacy')
  const logic = state.tools.get('memory_logic')
  await state.tools.get('memory_config').execute({ logicMemory: 'on' })
  const recorded = await logic.execute({ goal: '邮箱 a@b.com' }, execFor('session-privacy'))
  assert.match(recorded, /已记录逻辑链路/)
  const doc = readFileSync(join(home, 'memory-doc', '逻辑链路.md'), 'utf8')
  assert.ok(!doc.includes('a@b.com'))
  assert.ok(doc.includes('[邮箱]'))

  await state.tools.get('memory_config').execute({ logicMemory: 'off' })
  const blocked = await logic.execute({ goal: '关闭后不应写入' }, execFor('session-privacy'))
  assert.match(blocked, /未开启/)
  const doc2 = readFileSync(join(home, 'memory-doc', '逻辑链路.md'), 'utf8')
  assert.ok(!doc2.includes('关闭后不应写入'))
})

test('自动捕获推理链路，且不写入路径、数值、命令等实际值', async () => {
  const { state, home } = await freshPlugin('logic-auto')
  await state.tools.get('memory_config').execute({ logicMemory: 'on' })
  const listener = state.listeners.get('session/event')[0]
  assert.ok(listener)
  listener(
    { id: 'session-auto', header: { meta: {} } },
    {
      type: 'assistant/message',
      time: Date.now(),
      data: {
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', text: '先读取 C:\\proj\\a.py，再把值改成 42，运行 npm test 验证，最后更新文档。' }],
        },
      },
    },
  )
  await new Promise((resolve) => setTimeout(resolve, 80))
  const doc = readFileSync(join(home, 'memory-doc', '逻辑链路.md'), 'utf8')
  assert.match(doc, /## 会话 session-auto/)
  assert.ok(doc.includes('[路径]'))
  assert.ok(doc.includes('[数值]'))
  assert.ok(doc.includes('[命令]'))
  assert.ok(!doc.includes('C:\\proj'))
  assert.ok(!doc.includes('42'))
  assert.ok(!doc.includes('npm test'))
})

test('Web 路由返回状态，并可切换逻辑记忆', async () => {
  const { state } = await freshPlugin('route')
  const route = state.routes.find((item) => item.path === '/dsh-memory-doc')
  assert.ok(route)
  const got = await invoke(route, 'GET')
  assert.equal(got.body.ok, true)
  assert.equal(got.body.state.logicEnabled, false)

  const on = await invoke(route, 'POST', { action: 'logic', enabled: true })
  assert.equal(on.body.ok, true)
  assert.equal(on.body.state.logicEnabled, true)

  const off = await invoke(route, 'POST', { action: 'logic', enabled: false })
  assert.equal(off.body.state.logicEnabled, false)
})

function userEvent(text, sourceKind = 'web') {
  return {
    type: 'user/message',
    data: { role: 'user', content: [{ type: 'text', text }], source: { kind: sourceKind } },
  }
}

function assistantEvent(text) {
  return {
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] }, stream: [] },
  }
}

function backfillExec(sessionId = 'current', cwd = 'C:/proj') {
  return {
    agent: { id: sessionId, session: { id: sessionId, header: { cwd, meta: {} } } },
    log: { turn: 1, step: 1 },
  }
}

test('memory_backfill 预览按工作区过滤、过滤插件消息、展示隐私', async () => {
  const { state, sessions } = await freshPlugin('backfill-preview')
  const oldTime = Date.parse('2026-12-02T10:00:00.000Z')
  sessions.snapshots = [
    { header: { id: 'old-1', cwd: 'C:/proj', createdAt: oldTime } },
    { header: { id: 'old-2', cwd: 'C:/other', createdAt: oldTime + 1000 } },
    { header: { id: 'current', cwd: 'C:/proj', createdAt: oldTime + 2000 } },
  ]
  sessions.events.set('old-1', [
    userEvent('帮我改情感插件，加上情绪显示'),
    userEvent('【长期记忆】上一轮结束，请补记', 'dsh-memory-doc'),
    assistantEvent('改好了。临时密钥是 sk-abcdefgh12345678，请妥善保存。'),
  ])
  sessions.events.set('old-2', [userEvent('另一个工作区的任务'), assistantEvent('完成')])

  const backfill = state.tools.get('memory_backfill')
  const preview = await backfill.execute({ scope: 'workspace' }, backfillExec())
  assert.match(preview, /回填预览/)
  assert.match(preview, /帮我改情感插件/)
  assert.match(preview, /改好了/)
  assert.match(preview, /【隐私】/)
  assert.match(preview, /sk-abcdefgh12345678/)
  assert.match(preview, /\[隐私\]/)
  assert.ok(!preview.includes('另一个工作区的任务'))
  assert.ok(!preview.includes('上一轮结束'))

  const all = await backfill.execute({ scope: 'all' }, backfillExec())
  assert.match(all, /另一个工作区的任务/)
})

test('memory_backfill commit 按事件合并、跳过隐私、保留历史时间', async () => {
  const { state, home } = await freshPlugin('backfill-commit')
  const backfill = state.tools.get('memory_backfill')
  const exec = backfillExec()

  const first = await backfill.execute({
    mode: 'commit',
    entries: [{ event: '情感插件 0.7.1', summary: '加入情绪显示', at: '2026-12-02T10:00:00.000Z' }],
  }, exec)
  assert.match(first, /已回填 1 条/)
  const docPath = join(home, 'memory-doc', '记忆.md')
  let doc = readFileSync(docPath, 'utf8')
  assert.ok(doc.includes('加入情绪显示'))
  assert.ok(doc.includes('2026-12-02'))

  const second = await backfill.execute({
    mode: 'commit',
    entries: [{ event: '情感插件', summary: '补上好奇', at: '2026-12-02T11:00:00.000Z' }],
  }, exec)
  assert.match(second, /更新 1/)
  doc = readFileSync(docPath, 'utf8')
  assert.equal(tableRows(doc).length, 1)

  const privacy = await backfill.execute({
    mode: 'commit',
    entries: [{ event: '联系信息', summary: '邮箱 a@b.com', at: '2026-12-02T12:00:00.000Z' }],
  }, exec)
  assert.match(privacy, /跳过 1 条/)
  doc = readFileSync(docPath, 'utf8')
  assert.ok(!doc.includes('a@b.com'))
})

test('memory_backfill commit 保留闲聊类型', async () => {
  const { state, home } = await freshPlugin('backfill-chat')
  const backfill = state.tools.get('memory_backfill')
  const result = await backfill.execute({
    mode: 'commit',
    entries: [{ source: 'session-chat', kind: 'chat', event: '日常闲聊 2026-12-02', summary: '聊了游戏和周末计划', at: '2026-12-02T20:00:00.000Z' }],
  }, backfillExec())
  assert.match(result, /已回填 1 条/)
  const doc = readFileSync(join(home, 'memory-doc', '记忆.md'), 'utf8')
  assert.match(doc, /\| session-chat \|/)
  assert.match(doc, /\| 闲聊 \|/)
  assert.ok(doc.includes('周末计划'))
})

test('memory_record 检测到隐私时拒绝写入', async () => {
  const { state } = await freshPlugin('record-privacy')
  const result = await state.tools.get('memory_record').execute({
    event: '联系信息',
    summary: '邮箱 a@b.com',
  }, execFor('session-p'))
  assert.match(result, /隐私内容/)
})
