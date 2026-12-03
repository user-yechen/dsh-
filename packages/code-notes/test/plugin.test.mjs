import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  const ctx = {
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
      factory()
      return () => {}
    },
    webServer: {
      register(route) {
        state.routes.push(route)
        return () => {}
      },
    },
    get(name) {
      return name === 'webServer' ? ctx.webServer : undefined
    },
    logger: { warn() {} },
  }
  return { ctx, state }
}

async function freshPlugin(tag) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), `code-notes-home-${tag}-`))
  const module = await import(`../index.js?case=${tag}-${Date.now()}`)
  const { ctx, state } = mockContext()
  module.apply(ctx)
  return { module, ctx, state }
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

test('插件注册提示词、工具、门禁与 Web 路由', async () => {
  const { state } = await freshPlugin('register')
  assert.ok(state.tools.has('study_setup'))
  assert.ok(state.tools.has('study_add'))
  assert.ok(state.tools.has('study_scan'))
  assert.ok(state.sections.some((section) => section.name === 'code-notes:rules'))
  assert.ok(state.contexts.some((context) => context.name === 'code-notes:status'))
  const rules = state.sections.find((section) => section.name === 'code-notes:rules')
  assert.match(rules.text, /做什么、怎么做、怎么用/)
  assert.match(state.tools.get('study_add').description, /做什么、怎么做、怎么用/)
  assert.match(state.tools.get('study_add').parameters.properties.entries.items.properties.summary.description, /怎么用/)
  assert.equal(state.listeners.get('tools/pre-execute')?.length, 1)
  assert.equal(state.listeners.get('tools/result')?.length, 1)
  assert.equal(state.routes.find((route) => route.path === '/dsh-learning-notes')?.kind, 'exact')
})

test('未设置文档位置时拦截代码写入，设置后放行', async () => {
  const { state } = await freshPlugin('gate')
  const gate = state.listeners.get('tools/pre-execute')[0]
  const allow = () => ({ kind: 'allow' })

  const denied = gate({ name: 'write', arguments: { file_path: 'C:/proj/a.py' } }, allow)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /ask_user_question/)
  assert.match(denied.reason, /study_setup/)

  const setup = state.tools.get('study_setup')
  const home = process.env.DSH_HOME
  const docFile = join(home, '学习笔记.md')
  const output = await setup.execute({ path: docFile, threshold: 75 })
  assert.match(output, /已设置学习文档/)
  assert.ok(readFileSync(docFile, 'utf8').includes('编程学习笔记'))

  const allowed = gate({ name: 'write', arguments: { file_path: 'C:/proj/a.py' } }, allow)
  assert.equal(allowed.kind, 'allow')

  // 非代码文件不受影响
  const nonCode = gate({ name: 'write', arguments: { file_path: 'C:/proj/readme.md' } }, allow)
  assert.equal(nonCode.kind, 'allow')
})

test('写代码后的提醒消息是完整的 user 消息（带 id 和 role）', async () => {
  const { state } = await freshPlugin('remind')
  const home = process.env.DSH_HOME
  await state.tools.get('study_setup').execute({ path: join(home, 'notes.md') })

  const injected = []
  const listener = state.listeners.get('tools/result')[0]
  listener({
    name: 'write',
    arguments: { file_path: join(home, 'a.py') },
    agent: {
      session: { id: 'session-remind' },
      inject: (message) => injected.push(message),
    },
  }, { isError: false })

  assert.equal(injected.length, 1)
  const message = injected[0]
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length > 0, '提醒消息必须有 id')
  assert.equal(message.role, 'user', '提醒消息必须是 user 角色')
  assert.ok(Array.isArray(message.content))
  assert.equal(typeof message.source.kind, 'string')
})

test('study_scan 扫描代码并写入分类文档，study_add 可补说明', async () => {
  const { state } = await freshPlugin('scan')
  const home = process.env.DSH_HOME
  const docFile = join(home, 'notes.md')
  const codeFile = join(home, 'sample.py')
  writeFileSync(codeFile, `import numpy as np

def total(values):
    print(sum(values), np.mean(values))
`, 'utf8')

  await state.tools.get('study_setup').execute({ path: docFile, threshold: 80 })
  const result = await state.tools.get('study_scan').execute({ paths: [codeFile] })
  assert.match(result, /已扫描 1 个文件/)
  assert.match(result, /还需要一句更具体的说明/)

  const doc = readFileSync(docFile, 'utf8')
  assert.ok(doc.includes('## [自定义] 自定义函数'))
  assert.ok(doc.includes('`total(values)`'))
  assert.ok(doc.includes('## [内置] 语言内置函数'))
  assert.ok(doc.includes('`sum`'))
  assert.ok(doc.includes('`print`'))
  assert.ok(doc.includes('## [第三方库] 第三方库函数'))
  assert.ok(doc.includes('`numpy.mean`'))

  const added = await state.tools.get('study_add').execute({
    entries: [{ name: 'total', type: 'custom', summary: '把一组数加起来。', file: codeFile }],
  })
  assert.match(added, /已记录 0 个新函数，更新 1 个/)
  assert.ok(readFileSync(docFile, 'utf8').includes('把一组数加起来。'))
})

test('阈值改动后重建文档：相似函数先合并，调 0 后出现', async () => {
  const { state } = await freshPlugin('threshold')
  const home = process.env.DSH_HOME
  const docFile = join(home, 'notes.md')
  await state.tools.get('study_setup').execute({ path: docFile, threshold: 80 })

  const add = state.tools.get('study_add')
  await add.execute({
    entries: [
      { name: 'sumList', type: 'custom', summary: '计算列表的总和。', file: join(home, 'a.py') },
      { name: 'totalList', type: 'custom', summary: '计算列表的总和。', file: join(home, 'b.py') },
    ],
  })
  let doc = readFileSync(docFile, 'utf8')
  assert.ok(doc.includes('sumList'))
  assert.ok(!doc.includes('totalList'))

  const route = state.routes.find((item) => item.path === '/dsh-learning-notes')
  const configured = await invoke(route, 'POST', { action: 'configure', docPath: docFile, threshold: 0 })
  assert.equal(configured.body.ok, true)
  assert.equal(configured.body.state.threshold, 0)
  doc = readFileSync(docFile, 'utf8')
  assert.ok(doc.includes('sumList'))
  assert.ok(doc.includes('totalList'))

  const rebuilt = await invoke(route, 'POST', { action: 'rebuild' })
  assert.equal(rebuilt.body.ok, true)
})

test('Web 路由 GET 返回状态，未设置时也可读取', async () => {
  const { state } = await freshPlugin('route')
  const route = state.routes.find((item) => item.path === '/dsh-learning-notes')
  const got = await invoke(route, 'GET')
  assert.equal(got.status, 200)
  assert.equal(got.body.ok, true)
  assert.equal(got.body.state.docPath, null)
  assert.equal(got.body.state.threshold, 80)
})
