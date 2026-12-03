/**
 * dsh-learning-notes — Host 半身
 *
 * 编程学习辅助：写完代码后把函数整理成一份简单的中文 Markdown 文档。
 * - 分类：自定义 / 语言内置 / 标准库 / 第三方库 / 其他
 * - 去重：同名同类只留一条；同类中功能相似度 ≥ n% 只留最早记录（n 由用户设置）
 * - 首次写代码前先让用户指定文档位置
 */

import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'

import {
  dedupeEntries,
  DOC_MARKER,
  groupCounts,
  isCodeFile,
  mergeEntries,
  normalizeType,
  oneSentence,
  renderMarkdown,
  scanPaths,
} from './core.mjs'

export const name = 'dsh-learning-notes'
export const inject = ['systemPrompt', 'tools', 'webServer']

const STATE_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'code-notes')
const STATE_FILE = join(STATE_DIR, 'state.json')
const DEFAULT_THRESHOLD = 80

const RULES = [
  '【编程学习笔记插件】你正在维护一份给初学者看的学习文档。',
  '1. 第一次写代码前：如果下面的“学习笔记状态”显示文档位置未设置，先用 ask_user_question 问用户想把学习文档保存到哪个路径（文件或目录都可以），拿到答复后调用 study_setup 设置；不要猜路径。',
  '2. 每次完成代码编写或修改后：调用 study_scan 扫描本次改动的文件；如果结果提示某些函数需要补说明，再调用 study_add 补充。',
  '3. 记录范围要覆盖：自定义函数、语言内置函数、标准库函数、第三方库函数。',
  '4. 每个函数只写一句话，按“做什么、怎么做、怎么用”讲清楚：怎么做只说关键一步，怎么用给出参数、返回值或一个简短调用示例；写给初学者看，不展开实现细节。',
  '5. 文档由插件生成，不要手动改写；文档查重阈值 n 由用户在插件面板里直接输入，整理文档时按相似度合并。',
].join('\n')

const CODE_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'multi_edit'])

function clampThreshold(value, fallback = DEFAULT_THRESHOLD) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(0, Math.min(100, Math.round(number)))
}

function emptyState() {
  return { version: 1, docPath: null, threshold: DEFAULT_THRESHOLD, entries: [], nextSeq: 1 }
}

function loadState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return emptyState()
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries.filter((entry) => entry && typeof entry === 'object' && typeof entry.name === 'string')
      : []
    const maxSeq = entries.reduce((max, entry) => Math.max(max, Number(entry.seq) || 0), 0)
    return {
      version: 1,
      docPath: typeof parsed.docPath === 'string' && parsed.docPath ? parsed.docPath : null,
      threshold: clampThreshold(parsed.threshold, DEFAULT_THRESHOLD),
      entries,
      nextSeq: Math.max(Number(parsed.nextSeq) || 1, maxSeq + 1),
    }
  } catch {
    return emptyState()
  }
}

let cache = loadState()
const remindedAt = new Map()

function saveState() {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    const temp = `${STATE_FILE}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(cache, null, 2), 'utf8')
    renameSync(temp, STATE_FILE)
  } catch {
    /* 状态落盘失败不影响当前会话里的文档 */
  }
}

function resolveDocTarget(raw) {
  let text = String(raw || '').trim()
  if (!text) return null
  text = text.replace(/^["']+|["']+$/g, '')
  if (text === '~') text = homedir()
  else if (text.startsWith('~/') || text.startsWith('~\\')) text = join(homedir(), text.slice(2))
  const absolute = resolve(text)
  let info = null
  try {
    info = statSync(absolute)
  } catch {
    info = null
  }
  if (info?.isFile()) return absolute
  if (info?.isDirectory() || /[\\/]$/.test(text)) {
    mkdirSync(absolute, { recursive: true })
    return join(absolute, '编程学习笔记.md')
  }
  if (!extname(absolute)) {
    mkdirSync(absolute, { recursive: true })
    return join(absolute, '编程学习笔记.md')
  }
  mkdirSync(dirname(absolute), { recursive: true })
  return absolute
}

function writeDoc() {
  if (!cache.docPath) return { ok: false, error: '还没有设置学习文档位置' }
  const { kept, suppressed } = dedupeEntries(cache.entries, cache.threshold)
  const content = renderMarkdown(cache.entries, {
    threshold: cache.threshold,
    docPath: cache.docPath,
  })
  try {
    mkdirSync(dirname(cache.docPath), { recursive: true })
    if (existsSync(cache.docPath)) {
      const previous = readFileSync(cache.docPath, 'utf8')
      if (previous.trim() && !previous.includes(DOC_MARKER)) {
        copyFileSync(cache.docPath, `${cache.docPath}.bak`)
      }
    }
    writeFileSync(cache.docPath, content, 'utf8')
    return { ok: true, kept: kept.length, hidden: suppressed.length }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  }
}

function statusSnapshot() {
  const { kept, suppressed } = dedupeEntries(cache.entries, cache.threshold)
  return {
    docPath: cache.docPath,
    threshold: cache.threshold,
    entryCount: cache.entries.length,
    keptCount: kept.length,
    hiddenCount: suppressed.length,
    counts: groupCounts(kept),
    docExists: Boolean(cache.docPath && existsSync(cache.docPath)),
  }
}

function statusText() {
  const snapshot = statusSnapshot()
  if (!snapshot.docPath) {
    return `【学习笔记状态】文档位置：未设置（第一次写代码前必须先问用户，再调用 study_setup）。查重阈值：${snapshot.threshold}%。`
  }
  return [
    `【学习笔记状态】文档位置：${snapshot.docPath}`,
    `查重阈值：${snapshot.threshold}%`,
    `已记录 ${snapshot.entryCount} 个函数，保留 ${snapshot.keptCount} 个`,
    `（自定义 ${snapshot.counts.custom} / 内置 ${snapshot.counts.builtin} / 标准库 ${snapshot.counts.stdlib} / 第三方库 ${snapshot.counts.thirdparty} / 其他 ${snapshot.counts.other}）。`,
  ].join(' ')
}

function defineTool(definition) {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: definition.execute,
  }
}

function codeWriteFile(exec) {
  const args = exec?.arguments || {}
  const file = args.file_path || args.path || args.filePath || args.file || args.target_file
  return typeof file === 'string' ? file : ''
}

function shouldGate(exec) {
  if (!exec || !CODE_WRITE_TOOLS.has(exec.name)) return false
  const file = codeWriteFile(exec)
  return Boolean(file) && isCodeFile(file)
}

function previewText(scan) {
  const lines = []
  for (const file of scan.files) {
    const entries = scan.entries.filter((entry) => entry.file === file)
    if (entries.length === 0) continue
    lines.push(`## ${file}`)
    for (const entry of entries) {
      const mark = entry.type === 'custom' ? '自定义' : entry.type === 'builtin' ? '内置' : entry.type === 'stdlib' ? '标准库' : entry.type === 'thirdparty' ? '第三方库' : '其他'
      lines.push(`- [${mark}] ${entry.name}：${oneSentence(entry.summary) || '（待补充）'}`)
    }
    lines.push('')
  }
  if (scan.errors.length > 0) lines.push(`跳过的路径：${scan.errors.join('；')}`)
  return lines.join('\n').trim() || '没有检测到函数。'
}

function registerWebRoute(ctx) {
  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-learning-notes',
      handler: async (req, res) => {
        const reply = (status, body) => {
          try {
            res.writeHead(status, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            })
            res.end(JSON.stringify(body))
          } catch {
            /* 连接可能已经关闭 */
          }
        }
        try {
          if (req.method === 'POST') {
            let raw = ''
            for await (const chunk of req) raw += chunk
            const payload = raw ? JSON.parse(raw) : {}
            const action = payload?.action

            if (action === 'configure') {
              const target = resolveDocTarget(payload.docPath)
              if (!target) return reply(200, { ok: false, error: '请填写文档文件或目录路径。' })
              cache.docPath = target
              cache.threshold = clampThreshold(payload.threshold, cache.threshold)
              saveState()
              const written = writeDoc()
              if (!written.ok) return reply(200, { ok: false, error: written.error })
              return reply(200, { ok: true, state: statusSnapshot(), message: '设置已保存。' })
            }

            if (action === 'rebuild') {
              if (!cache.docPath) return reply(200, { ok: false, error: '请先设置文档位置。' })
              const written = writeDoc()
              if (!written.ok) return reply(200, { ok: false, error: written.error })
              return reply(200, { ok: true, state: statusSnapshot(), message: '文档已重新生成。' })
            }

            return reply(400, { ok: false, error: '未知操作。' })
          }
          return reply(200, { ok: true, state: statusSnapshot() })
        } catch (error) {
          return reply(200, { ok: false, error: String(error?.message || error) })
        }
      },
    })
    return () => dispose()
  }, 'code-notes: web route')
}

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'code-notes:rules',
    order: 330,
    text: RULES,
    interpolate: false,
  })

  ctx.systemPrompt.context({
    name: 'code-notes:status',
    order: 165,
    text: () => {
      try {
        return statusText()
      } catch {
        return ''
      }
    },
    interpolate: false,
  })

  ctx.tools.register(defineTool({
    name: 'study_setup',
    description: '设置学习文档的保存位置（文件或目录），并可选调整文档查重阈值 n。第一次写代码前，先询问用户路径，再调用它。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '学习文档的文件路径或目录，建议用绝对路径；目录会自动生成“编程学习笔记.md”。' },
        threshold: { type: 'number', description: '查重阈值 n：0–100，整理文档时同类中相似度 ≥ n% 的函数合并为最早一条。省略则保持不变。' },
      },
      required: ['path'],
    },
    async execute(args) {
      const target = resolveDocTarget(args.path)
      if (!target) return '没有给出有效路径，请重新询问用户。'
      cache.docPath = target
      cache.threshold = clampThreshold(args.threshold, cache.threshold)
      saveState()
      const written = writeDoc()
      if (!written.ok) return `文档位置已设为 ${target}，但写入失败：${written.error}`
      return `已设置学习文档：${target}\n查重阈值：${cache.threshold}%\n${statusText()}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_add',
    description: '把函数和学习笔记写入文档。每项用一句话写清“做什么、怎么做、怎么用”，适合初学者；类型用 custom（自定义）/ builtin（语言内置）/ stdlib（标准库）/ thirdparty（第三方库）/ other。插件会自动查重合并并重建文档。',
    parameters: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          description: '要记录的函数列表。',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '函数名；库函数带上模块，例如 numpy.mean。' },
              type: { type: 'string', enum: ['custom', 'builtin', 'stdlib', 'thirdparty', 'other'], description: '函数类型。' },
              summary: { type: 'string', description: '一句话说明：做什么、怎么做、怎么用（参数、返回或一个简短调用示例），例如“遍历列表累加出总和，返回数值；调用 sum([1, 2])”。' },
              file: { type: 'string', description: '自定义函数所在的代码文件路径。' },
              library: { type: 'string', description: '库函数所属的库或模块名，例如 numpy。' },
              signature: { type: 'string', description: '可选，函数签名，例如 add(a, b)。' },
            },
            required: ['name', 'summary'],
          },
        },
      },
      required: ['entries'],
    },
    async execute(args) {
      if (!cache.docPath) return '学习文档位置还没设置。请先询问用户保存路径，再调用 study_setup。'
      const list = Array.isArray(args.entries) ? args.entries : []
      if (list.length === 0) return 'entries 为空，没有可记录的函数。'
      const merged = mergeEntries(cache.entries, list, { nextSeq: cache.nextSeq })
      cache.entries = merged.entries
      cache.nextSeq = merged.nextSeq
      saveState()
      const written = writeDoc()
      const snapshot = statusSnapshot()
      const head = `已记录 ${merged.added} 个新函数，更新 ${merged.updated} 个；当前保留 ${snapshot.keptCount}/${snapshot.entryCount}（阈值 ${snapshot.threshold}%）。`
      if (!written.ok) return `${head} 但文档写入失败：${written.error}`
      return `${head} 文档：${cache.docPath}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_scan',
    description: '扫描代码文件或目录，自动识别自定义函数、语言内置函数、标准库函数和第三方库函数，并按知识库补上简短说明。默认会把结果写入学习文档；preview 模式只返回预览。',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '要扫描的代码文件或目录列表，建议用绝对路径。',
        },
        path: { type: 'string', description: '单个代码文件或目录；等价于 paths 里只有一项。' },
        mode: { type: 'string', enum: ['add', 'preview'], description: 'add（默认）写入文档；preview 只预览。' },
        language: { type: 'string', description: '可选，强制按 python / javascript / csharp / java / cpp / go / rust / lua / ruby 解析。' },
      },
    },
    async execute(args) {
      const paths = [...(Array.isArray(args.paths) ? args.paths : []), args.path].filter((item) => typeof item === 'string' && item.trim())
      if (paths.length === 0) return '请提供 path 或 paths，指向要扫描的代码文件或目录。'
      const scan = scanPaths(paths, { language: args.language || undefined })
      if (scan.files.length === 0) {
        return `没有找到可扫描的代码文件。${scan.errors.length > 0 ? `\n${scan.errors.join('\n')}` : ''}`.trim()
      }
      if (args.mode === 'preview') return previewText(scan)
      if (!cache.docPath) return '学习文档位置还没设置。请先询问用户保存路径，再调用 study_setup。'

      const merged = mergeEntries(cache.entries, scan.entries, { nextSeq: cache.nextSeq })
      cache.entries = merged.entries
      cache.nextSeq = merged.nextSeq
      saveState()
      const written = writeDoc()
      const snapshot = statusSnapshot()
      const needs = scan.entries
        .filter((entry) => entry.needsSummary)
        .slice(0, 20)
        .map((entry) => `${entry.name}${entry.type === 'custom' && entry.file ? `（${entry.file}）` : ''}`)

      const lines = [
        `已扫描 ${scan.files.length} 个文件，识别 ${scan.entries.length} 个函数（新增 ${merged.added}，更新 ${merged.updated}）。`,
        `当前保留 ${snapshot.keptCount}/${snapshot.entryCount} 个（阈值 ${snapshot.threshold}%）。`,
        `文档：${cache.docPath}`,
      ]
      if (!written.ok) lines.push(`文档写入失败：${written.error}`)
      if (needs.length > 0) {
        lines.push('', '下面这些函数还需要一句更具体的说明（做什么、怎么做、怎么用），请用 study_add 补充：')
        lines.push(...needs.map((name) => `- ${name}`))
        if (scan.entries.filter((entry) => entry.needsSummary).length > needs.length) lines.push('- ……还有更多')
      }
      if (scan.errors.length > 0) lines.push('', `跳过的路径：${scan.errors.join('；')}`)
      return lines.join('\n')
    },
  }))

  ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => {
    if (!shouldGate(exec) || cache.docPath) return next()
    return {
      kind: 'deny',
      reason: [
        '【学习笔记】第一次写代码前，需要先确定学习文档保存在哪里。',
        '请先用 ask_user_question 询问用户希望保存到哪个路径（文件或目录都可以），',
        '拿到答复后调用 study_setup 设置，再继续写代码。不要自己猜路径。',
      ].join(''),
    }
  }), 'code-notes: setup gate')

  ctx.effect(() => ctx.on('tools/result', (exec, result) => {
    try {
      if (!shouldGate(exec) || !cache.docPath || result?.isError) return
      const file = codeWriteFile(exec)
      const agent = exec?.agent
      const sessionId = agent?.session?.id
      if (!sessionId || typeof agent?.inject !== 'function') return
      const now = Date.now()
      if (now - (remindedAt.get(sessionId) || 0) < 120000) return
      remindedAt.set(sessionId, now)
      agent.inject({
        id: randomUUID(),
        role: 'user',
        content: [{
          type: 'text',
          text: `【学习笔记】代码文件 ${file} 已保存。完成这段编码后，请调用 study_scan 扫描它，再用 study_add 为新增或修改的函数补一句说明（做什么、怎么做、怎么用）。`,
        }],
        source: { kind: 'dsh-learning-notes' },
      })
    } catch {
      /* 提醒失败不影响编码 */
    }
  }), 'code-notes: reminder')

  registerWebRoute(ctx)
}
