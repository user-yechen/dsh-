import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

function makeCtx() {
  const tools = new Map()
  const sections = []
  const contexts = []
  let handler = null
  let turnEnd = null
  return {
    tools,
    sections,
    contexts,
    get handler() { return handler },
    get turnEnd() { return turnEnd },
    ctx: {
      on(event, fn) {
        if (event === 'turn/end') turnEnd = fn
        return () => { turnEnd = null }
      },
      systemPrompt: {
        section(value) { sections.push(value) },
        context(value) { contexts.push(value) },
      },
      tools: {
        register(tool) { tools.set(tool.name, tool) },
      },
      webServer: {
        register({ handler: next }) {
          handler = next
          return () => { handler = null }
        },
      },
      effect(fn) { return fn() },
      logger: { warn() {} },
    },
  }
}

async function request(handler, method, body) {
  let status = 0
  let payload = ''
  const req = method === 'POST'
    ? {
        method,
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify(body || {}))
        },
      }
    : { method }
  const res = {
    writeHead(code) { status = code },
    end(text) { payload += text },
  }
  await handler(req, res)
  return { status, body: JSON.parse(payload) }
}

test('Host 插件注册 feel、提示词和状态路由', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-emotion-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const mod = await import(`../index.js?test=${Date.now()}`)
    const made = makeCtx()
    mod.apply(made.ctx)
    assert.ok(made.tools.has('feel'))
    assert.ok(made.tools.has('gate'))
    assert.ok(made.sections.some((item) => item.name === 'endocrine:character'))
    assert.ok(made.sections.some((item) => item.name === 'endocrine:frame'))
    assert.ok(made.contexts.some((item) => item.name === 'endocrine:state'))
    assert.match(made.contexts[0].text(), /情感状态/)

    const feel = made.tools.get('feel')
    const bad = await feel.execute({ kind: 'insult', target: '甲' })
    assert.match(bad, /malicious/)

    const noMalice = await feel.execute({
      kind: 'insult',
      target: '甲',
      targetType: 'person',
      malicious: false,
      severity: 40,
      complexity: 30,
      intent: 'negligent',
    })
    assert.match(noMalice, /已记录 insult/)
    assert.match(noMalice, /当前情感/)

    const get = await request(made.handler, 'GET')
    assert.equal(get.status, 200)
    assert.equal(get.body.ok, true)
    assert.ok(get.body.state.guilt >= 0)
    assert.ok(Array.isArray(get.body.state.constraints))

    const reset = await request(made.handler, 'POST', { action: 'reset' })
    assert.equal(reset.status, 200)
    assert.equal(reset.body.state.mood, 0)

    const praise = await request(made.handler, 'POST', { action: 'praise' })
    assert.equal(praise.status, 200)
    assert.ok(praise.body.state.emotion)

    assert.equal(typeof made.turnEnd, 'function')
    const beforeTurn = praise.body.state.turn
    made.turnEnd()
    const afterTurn = await request(made.handler, 'GET')
    assert.equal(afterTurn.body.state.turn, beforeTurn + 1)

    const config = await request(made.handler, 'POST', {
      action: 'config',
      config: { lively: { joyGain: 1.5 } },
    })
    assert.equal(config.status, 200)
    assert.equal(config.body.state.personality.lively.joyGain, 1.5)

    const gateOff = await made.tools.get('gate').execute({ action: 'refuse', target: '甲', task: '总结', reason: '烦' })
    assert.match(gateOff, /未开启/)

    const companion = await request(made.handler, 'POST', { action: 'companion', mode: 'all' })
    assert.equal(companion.status, 200)
    assert.equal(companion.body.state.companion.mode, 'all')

    const badMode = await request(made.handler, 'POST', { action: 'companion', mode: 'nope' })
    assert.equal(badMode.status, 400)

    const unknown = await request(made.handler, 'POST', { action: 'nope' })
    assert.equal(unknown.status, 400)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})
