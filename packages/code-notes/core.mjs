/**
 * dsh-learning-notes — 核心逻辑：扫代码、分类型、算相似度、查重合并、生成 Markdown。
 *
 * 这里不依赖 DSH，可单独用 Node.js 测试；index.js 只负责把它接到 Harness 上。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'

import {
  ALIASES,
  CODE_EXTENSIONS,
  FUNCTIONS,
  KEYWORDS,
  LANGUAGE_LABELS,
  MODULES,
  SKIP_DIRS,
  TYPE_LABELS,
  TYPE_MARKS,
  TYPE_ORDER,
} from './knowledge.mjs'

const MAX_FILE_BYTES = 512 * 1024
const MAX_FILES_PER_SCAN = 300
const MAX_ENTRIES = 3000

const EXT_LANGUAGE = {
  '.py': 'python', '.pyw': 'python',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.ts': 'javascript', '.tsx': 'javascript', '.mts': 'javascript', '.cts': 'javascript',
  '.cs': 'csharp',
  '.java': 'java',
  '.c': 'cpp', '.h': 'cpp', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp',
  '.go': 'go',
  '.rs': 'rust',
  '.lua': 'lua',
  '.rb': 'ruby',
  '.php': 'generic', '.swift': 'generic', '.kt': 'generic', '.kts': 'generic',
  '.scala': 'generic', '.dart': 'generic', '.m': 'generic', '.mm': 'generic',
  '.sh': 'generic', '.ps1': 'generic', '.sql': 'generic', '.r': 'generic', '.jl': 'generic',
  '.vue': 'javascript', '.svelte': 'javascript',
}

export function inferLanguage(file) {
  return EXT_LANGUAGE[extname(String(file || '')).toLowerCase()] || 'generic'
}

export function isCodeFile(file) {
  return CODE_EXTENSIONS.has(extname(String(file || '')).toLowerCase())
}

export function normalizeType(raw, fallback = 'other') {
  const text = String(raw || '').trim().toLowerCase()
  if (['custom', '自定义', '自定义函数', '自己写的', 'user'].includes(text)) return 'custom'
  if (['builtin', 'built-in', '内置', '内置函数', '语言内置', '语言自带', 'language'].includes(text)) return 'builtin'
  if (['stdlib', 'standard', '标准库', '标准库函数', '库函数', 'library'].includes(text)) return 'stdlib'
  if (['thirdparty', 'third-party', 'third_party', '第三方', '第三方库', '第三方库函数', 'package', 'pip', 'npm'].includes(text)) return 'thirdparty'
  if (['other', '其他', '未知'].includes(text)) return 'other'
  return fallback
}

export function languageLabel(language) {
  return LANGUAGE_LABELS[language] || LANGUAGE_LABELS.generic
}

// ---------------------------------------------------------------- 文本与相似度

export function oneSentence(text, fallback = '') {
  let raw = String(text || '').replace(/\s+/g, ' ').trim()
  raw = raw.replace(/^[-*•·]\s*/, '')
  if (!raw) raw = String(fallback || '').trim()
  if (!raw) return ''
  const first = raw.split(/[。！？!?\n]/)[0].trim()
  let out = first || raw
  out = out.replace(/[。.!！?？\s]+$/g, '')
  if (out.length > 90) out = `${out.slice(0, 89).trimEnd()}…`
  const last = out.slice(-1)
  if (/[\u4e00-\u9fff]/.test(last)) return `${out}。`
  if (/[A-Za-z0-9)）\]】]/.test(last)) return `${out}.`
  return out
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'for', 'and', 'or', 'is', 'are', 'this', 'that',
  'function', 'returns', 'return', 'with', 'use', 'used', 'by', 'from', 'in', 'on',
  'as', 'at', 'it', 'its', 'be', 'can', 'will', 'not',
  '函数', '一个', '用于', '进行', '通过', '使用', '可以', '以及', '或者', '这个', '该',
  '的', '了', '是', '在', '和', '与', '并', '或', '把', '被', '对', '中', '上', '下',
  '时', '会', '能', '让', '从', '到', '为', '将', '把', '它', '其',
])

function splitCamel(text) {
  return String(text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
}

export function tokenize(text) {
  const raw = splitCamel(text).toLowerCase()
  const tokens = new Set()
  for (const word of raw.split(/[^a-z0-9]+/)) {
    if (word.length >= 2 && !STOPWORDS.has(word)) tokens.add(word)
  }
  for (const run of raw.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) {
      if (!STOPWORDS.has(run)) tokens.add(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const gram = run.slice(i, i + 2)
      if (!STOPWORDS.has(gram)) tokens.add(gram)
    }
  }
  return tokens
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const item of a) if (b.has(item)) shared += 1
  return shared / (a.size + b.size - shared)
}

function compact(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

function dice(a, b) {
  if (!a && !b) return 1
  if (!a || !b) return 0
  const grams = (s) => {
    const out = new Map()
    if (s.length === 1) out.set(s, 1)
    for (let i = 0; i < s.length - 1; i += 1) {
      const gram = s.slice(i, i + 2)
      out.set(gram, (out.get(gram) || 0) + 1)
    }
    return out
  }
  const ga = grams(a)
  const gb = grams(b)
  let shared = 0
  for (const [gram, count] of ga) shared += Math.min(count, gb.get(gram) || 0)
  let total = 0
  for (const count of ga.values()) total += count
  for (const count of gb.values()) total += count
  return total === 0 ? 0 : (2 * shared) / total
}

export function nameSimilarity(a, b) {
  const na = compact(a)
  const nb = compact(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  return 0.5 * dice(na, nb) + 0.5 * jaccard(tokenize(a), tokenize(b))
}

export function summarySimilarity(a, b) {
  const ta = tokenize(a)
  const tb = tokenize(b)
  const words = jaccard(ta, tb)
  const chars = dice(compact(a), compact(b))
  return 0.65 * words + 0.35 * chars
}

/** 0–1 的相似度；n% 阈值直接乘 100 比较。 */
export function similarity(a, b) {
  const nameScore = nameSimilarity(a.name, b.name)
  const summaryScore = summarySimilarity(a.summary, b.summary)
  let score = 0.35 * nameScore + 0.65 * summaryScore
  const summaryA = compact(a.summary)
  const summaryB = compact(b.summary)
  if (summaryA && summaryA === summaryB) score = Math.max(score, 0.94)
  if (nameScore >= 0.92 && summaryScore >= 0.45) score = Math.max(score, 0.8)
  return Math.min(1, score)
}

export function identityKey(entry) {
  const type = normalizeType(entry.type)
  const name = String(entry.name || '').toLowerCase().replace(/\s+/g, '')
  if (type === 'custom') {
    const file = String(entry.file || '').replace(/\\/g, '/').toLowerCase()
    return `custom:${name}${file ? `@${file}` : ''}`
  }
  return `${type}:${name}`
}

/**
 * 去重：先按“同类同函数只留一个”，再按相似度阈值保留最早记录。
 * 返回保留项、被隐藏项；不修改输入。
 */
export function dedupeEntries(entries, threshold) {
  const sorted = [...(entries || [])].sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
  const kept = []
  const suppressed = []
  const seen = new Map()
  const byType = new Map()
  const n = Number(threshold)
  const limit = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 80

  for (const entry of sorted) {
    const type = normalizeType(entry.type)
    const key = identityKey({ ...entry, type })
    if (seen.has(key)) {
      suppressed.push({ ...entry, type, reason: 'duplicate', similarTo: seen.get(key).name })
      continue
    }
    const list = byType.get(type) || []
    if (limit > 0) {
      const hit = list.find((keptEntry) => similarity(keptEntry, entry) * 100 >= limit)
      if (hit) {
        suppressed.push({ ...entry, type, reason: 'similar', similarTo: hit.name })
        continue
      }
    }
    const stored = { ...entry, type }
    kept.push(stored)
    list.push(stored)
    byType.set(type, list)
    seen.set(key, stored)
  }
  return { kept, suppressed, threshold: limit }
}

// ---------------------------------------------------------------- 路径与文档

function displayPath(file, docPath) {
  if (!file) return ''
  if (!docPath) return String(file)
  const rel = relative(dirname(String(docPath)), String(file))
  if (!rel || rel.startsWith('..')) return String(file)
  return rel
}

function escapeCell(text) {
  return String(text || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

function formatNow(now) {
  const date = now instanceof Date ? now : new Date(now || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export const DOC_MARKER = '<!-- dsh-code-notes:generated -->'

export function renderMarkdown(entries, options = {}) {
  const threshold = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 80
  const docPath = options.docPath || ''
  const now = options.now || new Date()
  const { kept, suppressed } = dedupeEntries(entries, threshold)
  const lines = [
    '# 编程学习笔记',
    '',
    DOC_MARKER,
    '',
    '> 由 DSH 编程学习辅助插件自动整理。每个函数只写一句话（做什么、怎么做、怎么用）；整理文档时同类中按查重阈值合并相似内容，只保留最早的一条。',
    `> 查重阈值：${threshold}%；更新时间：${formatNow(now)}。`,
    '',
  ]

  for (const type of TYPE_ORDER) {
    const list = kept.filter((entry) => entry.type === type)
    if (list.length === 0) continue
    lines.push(`## ${TYPE_MARKS[type]} ${TYPE_LABELS[type]}（${list.length}）`, '')
    lines.push('| 函数 | 一句话说明（做什么·怎么做·怎么用） | 位置 |')
    lines.push('| --- | --- | --- |')
    for (const entry of list) {
      const name = escapeCell(entry.signature || entry.name)
      const summary = escapeCell(oneSentence(entry.summary) || '（待补充：做什么、怎么做、怎么用）')
      const where = type === 'custom'
        ? `${escapeCell(displayPath(entry.file, docPath))}${entry.line ? `:${entry.line}` : ''}`
        : type === 'builtin'
          ? '语言内置'
          : escapeCell(entry.library || '库')
      lines.push(`| \`${name.replace(/`/g, '')}\` | ${summary} | ${where || '—'} |`)
    }
    lines.push('')
  }

  if (kept.length === 0) {
    lines.push('还没有函数记录。写完一段代码后，让助手扫描一下就会出现在这里。', '')
  }

  lines.push('---', '')
  lines.push(`> 已保留 ${kept.length} 条，按查重阈值 ${threshold}% 合并 ${suppressed.length} 条近似或重复记录。`)
  lines.push('')
  return lines.join('\n')
}

export function mergeEntries(existing, incoming, options = {}) {
  const list = Array.isArray(existing) ? existing.map((entry) => ({ ...entry })) : []
  let nextSeq = Number(options.nextSeq) || (list.reduce((max, entry) => Math.max(max, Number(entry.seq) || 0), 0) + 1)
  let added = 0
  let updated = 0
  const byKey = new Map()
  for (const entry of list) byKey.set(identityKey(entry), entry)

  for (const raw of incoming || []) {
    const entry = normalizeEntry(raw, options)
    if (!entry) continue
    const key = identityKey(entry)
    const current = byKey.get(key)
    if (current) {
      let changed = false
      // 只允许“更好”的说明覆盖占位说明：真实说明 > 待补充说明。
      if (entry.summary && (!entry.needsSummary || current.needsSummary)) {
        if (current.summary !== entry.summary) {
          current.summary = entry.summary
          changed = true
        }
        current.needsSummary = Boolean(entry.needsSummary)
      }
      for (const field of ['signature', 'library', 'file', 'line', 'language']) {
        if (entry[field] !== undefined && entry[field] !== '' && current[field] !== entry[field]) {
          current[field] = entry[field]
          changed = true
        }
      }
      if (changed) updated += 1
      continue
    }
    const stored = { ...entry, seq: nextSeq }
    nextSeq += 1
    list.push(stored)
    byKey.set(key, stored)
    added += 1
  }

  if (list.length > MAX_ENTRIES) {
    list.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
    list.splice(0, list.length - MAX_ENTRIES)
  }
  return { entries: list, added, updated, nextSeq }
}

export function normalizeEntry(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null
  const name = String(raw.name || raw.function || raw.functionName || '').trim()
  if (!name) return null
  const file = String(raw.file || raw.path || '').trim()
  const language = raw.language || options.language || inferLanguage(file)
  let type = raw.type ? normalizeType(raw.type, '') : ''
  const library = String(raw.library || raw.package || raw.module || '').trim()

  if (!type && library) {
    const byLibrary = moduleType(language, library)
    if (byLibrary) type = byLibrary
  }
  if (!type) {
    if (file) type = 'custom'
    else type = inferTypeFromName(name, language)
  }
  if (!TYPE_ORDER.includes(type)) type = 'other'

  const summary = oneSentence(raw.summary || raw.description || raw.note || '')
  const suggestion = summary || oneSentence(
    type === 'custom'
      ? `（待补充）${shortName(name)}：做什么、怎么做、怎么用`
      : `（待补充）${library || moduleOf(name, language) || '库'} 提供的 ${shortName(name)}：做什么、怎么做、怎么用`,
  )
  // 扫描结果会带着“这句是占位说明”的标记一路传进来；只看 summary 是否为空会
  // 把占位文本当成真实说明，重新扫描时反而覆盖掉已经补好的那一句。
  const needsSummary = typeof raw.needsSummary === 'boolean' ? raw.needsSummary : !summary

  return {
    name,
    type,
    summary: suggestion,
    needsSummary,
    file,
    line: Number(raw.line) > 0 ? Number(raw.line) : undefined,
    signature: raw.signature ? String(raw.signature).trim() : undefined,
    library: library || undefined,
    language,
  }
}

function inferTypeFromName(name, language) {
  const table = FUNCTIONS[language] || {}
  if (table.builtin?.[name]) return 'builtin'
  if (table.stdlib?.[name]) return 'stdlib'
  if (table.thirdparty?.[name]) return 'thirdparty'
  if (name.includes('.')) {
    const module = moduleOf(name, language)
    if (module) {
      const found = moduleType(language, module)
      if (found) return found
    }
  }
  return 'other'
}

// ---------------------------------------------------------------- 代码扫描

function shortName(name) {
  const text = String(name || '')
  const parts = text.split('.')
  return parts[parts.length - 1] || text
}

function moduleOf(qualified, language) {
  const parts = String(qualified || '').split('.')
  const root = parts[0]
  if (!root) return ''
  const aliases = ALIASES[language] || {}
  if (aliases[root]) return aliases[root]
  return root
}

function moduleType(language, module) {
  const sets = MODULES[language]
  if (!sets) return ''
  const full = String(module || '')
  let best = ''
  let bestLength = -1
  for (const [type, list] of Object.entries(sets)) {
    for (const candidate of list) {
      if (full === candidate || full.startsWith(`${candidate}.`) || candidate.startsWith(`${full}.`)) {
        if (candidate.length > bestLength) {
          best = type
          bestLength = candidate.length
        }
      }
    }
  }
  return best
}

/** 取限定名对应的最长模块前缀，用来在文档里标明“来自哪个库”。 */
function longestModule(language, qualified) {
  const sets = MODULES[language]
  if (!sets) return ''
  const full = String(qualified || '')
  let best = ''
  for (const list of Object.values(sets)) {
    for (const candidate of list) {
      if ((full === candidate || full.startsWith(`${candidate}.`)) && candidate.length > best.length) {
        best = candidate
      }
    }
  }
  return best
}

function libraryLabel(language, type, qualified, module) {
  if (type === 'thirdparty' && language === 'csharp') return 'UnityEngine'
  return longestModule(language, qualified) || module || ''
}

function lookupSummary(language, type, qualified, library) {
  const table = FUNCTIONS[language]?.[type] || {}
  if (table[qualified]) return { summary: table[qualified], needsSummary: false }
  const parts = String(qualified).split('.')
  const last = parts[parts.length - 1]
  if (library && table[`${library}.${last}`]) return { summary: table[`${library}.${last}`], needsSummary: false }
  if (parts.length > 1 && table[parts.slice(-2).join('.')]) {
    return { summary: table[parts.slice(-2).join('.')], needsSummary: false }
  }
  if (table[last]) return { summary: table[last], needsSummary: false }
  const label = languageLabel(language)
  if (type === 'builtin') return { summary: `${label} 的内置函数 ${last}`, needsSummary: true }
  if (type === 'stdlib') return { summary: `${library || '标准库'} 提供的 ${last} 函数`, needsSummary: true }
  if (type === 'thirdparty') return { summary: `${library || '第三方库'} 提供的 ${last} 函数`, needsSummary: true }
  return { summary: `${qualified} 函数`, needsSummary: true }
}

function findBareSummary(language, name) {
  const table = FUNCTIONS[language]
  if (!table) return null
  for (const type of ['builtin', 'stdlib', 'thirdparty']) {
    if (table[type]?.[name]) return { type, summary: table[type][name], needsSummary: false }
  }
  return null
}

function normalizeDots(text) {
  return String(text || '').replace(/\s*\.\s*/g, '.').replace(/^\.+|\.+$/g, '')
}

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1
  return line
}

// ---------------------------------------------------------------- 注释/字符串剥离

function stripPython(code) {
  let out = ''
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (ch === '#') {
      while (i < code.length && code[i] !== '\n') {
        out += ' '
        i += 1
      }
      continue
    }
    if (code.startsWith('"""', i) || code.startsWith("'''", i)) {
      const quote = code.slice(i, i + 3)
      out += '   '
      i += 3
      while (i < code.length && !code.startsWith(quote, i)) {
        out += code[i] === '\n' ? '\n' : ' '
        i += 1
      }
      if (i < code.length) {
        out += '   '
        i += 3
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      out += ' '
      i += 1
      while (i < code.length) {
        if (code[i] === '\\') {
          out += '  '
          i += 2
          continue
        }
        if (code[i] === quote) {
          out += ' '
          i += 1
          break
        }
        out += code[i] === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function stripCLike(code) {
  let out = ''
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (ch === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') {
        out += ' '
        i += 1
      }
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      out += '  '
      i += 2
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' '
        i += 1
      }
      if (i < code.length) {
        out += '  '
        i += 2
      }
      continue
    }
    if (ch === '@' && code[i + 1] === '"') {
      out += '  '
      i += 2
      while (i < code.length) {
        if (code[i] === '"' && code[i + 1] === '"') {
          out += '  '
          i += 2
          continue
        }
        if (code[i] === '"') {
          out += ' '
          i += 1
          break
        }
        out += code[i] === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      out += ' '
      i += 1
      while (i < code.length) {
        if (code[i] === '\\') {
          out += '  '
          i += 2
          continue
        }
        if (code[i] === quote) {
          out += ' '
          i += 1
          break
        }
        out += code[i] === '\n' ? '\n' : ' '
        i += 1
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

// ---------------------------------------------------------------- 导入解析

function pythonImports(code) {
  const map = new Map()
  for (const line of code.split(/\r?\n/)) {
    const m = line.match(/^\s*from\s+([A-Za-z_][\w.]*)\s+import\s+(.+)$/)
    if (m) {
      const module = m[1]
      for (const rawPart of m[2].split(',')) {
        const part = rawPart.trim().replace(/[()]/g, '')
        if (!part || part === '*') continue
        const aliasMatch = part.match(/^([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?$/)
        if (!aliasMatch) continue
        const symbol = aliasMatch[1]
        map.set(aliasMatch[2] || symbol, { module, symbol })
      }
      continue
    }
    const m2 = line.match(/^\s*import\s+(.+)$/)
    if (m2) {
      for (const rawPart of m2[1].split(',')) {
        const part = rawPart.trim()
        const aliasMatch = part.match(/^([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?$/)
        if (!aliasMatch) continue
        const module = aliasMatch[1]
        map.set(aliasMatch[2] || module.split('.')[0], { module })
      }
    }
  }
  return map
}

function jsImports(code) {
  const map = new Map()
  const addNamed = (module, list) => {
    for (const rawPart of list.split(',')) {
      const part = rawPart.trim()
      if (!part) continue
      const m = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (!m) continue
      map.set(m[2] || m[1], { module, symbol: m[1] })
    }
  }
  const importRe = /import\s+([^;]+?)\s+from\s+['"]([^'"]+)['"]/g
  for (const m of code.matchAll(importRe)) {
    const clause = m[1].trim()
    const module = m[2]
    if (clause.startsWith('*')) {
      const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
      if (ns) map.set(ns[1], { module })
    } else if (clause.startsWith('{')) {
      addNamed(module, clause.slice(1, -1))
    } else {
      const named = clause.match(/^([A-Za-z_$][\w$]*)\s*,\s*\{([^}]*)\}/)
      if (named) {
        map.set(named[1], { module })
        addNamed(module, named[2])
      } else if (/^[A-Za-z_$][\w$]*$/.test(clause)) {
        map.set(clause, { module })
      }
    }
  }
  const requireRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const m of code.matchAll(requireRe)) map.set(m[1], { module: m[2] })
  const destructureRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const m of code.matchAll(destructureRe)) addNamed(m[2], m[1])
  return map
}

function csharpImports(code) {
  const map = new Map()
  const namespaces = []
  for (const line of code.split(/\r?\n/)) {
    const alias = line.match(/^\s*using\s+([A-Za-z_]\w*)\s*=\s*([\w.]+)\s*;/)
    if (alias) {
      map.set(alias[1], { module: alias[2], symbol: null })
      continue
    }
    const m = line.match(/^\s*using\s+([\w.]+)\s*;/)
    if (m) namespaces.push(m[1])
  }
  return { map, namespaces }
}

function javaImports(code) {
  const map = new Map()
  for (const line of code.split(/\r?\n/)) {
    const m = line.match(/^\s*import\s+(?:static\s+)?([\w.]+)\s*;/)
    if (!m) continue
    const full = m[1]
    const parts = full.split('.')
    map.set(parts[parts.length - 1], { module: parts.slice(0, -1).join('.'), symbol: parts[parts.length - 1] })
  }
  return map
}

function goImports(code) {
  const map = new Map()
  const block = code.match(/import\s*\(([\s\S]*?)\)/)
  const lines = block ? block[1].split(/\r?\n/) : code.split(/\r?\n/).filter((line) => /^\s*import\s+/.test(line))
  for (const line of lines) {
    const m = line.match(/(?:[\w.]+\s+)?"([^"]+)"/)
    if (!m) continue
    const module = m[1]
    const alias = line.match(/^\s*([A-Za-z_]\w*)\s+"([^"]+)"/)
    map.set(alias ? alias[1] : module.split('/').pop(), { module })
  }
  return map
}

// ---------------------------------------------------------------- 函数定义解析

function cleanLineComment(text) {
  return String(text || '').replace(/^[\s/*#-]+/, '').replace(/\*\/\s*$/, '').trim()
}

function precedingComment(lines, index) {
  for (let i = index - 1; i >= 0 && i > index - 8; i -= 1) {
    const line = lines[i].trim()
    if (!line) continue
    if (/^(\/\/|#|\/\*|\*|--|;;)/.test(line)) {
      const text = cleanLineComment(line)
      if (text && !/^<summary>$/.test(text)) return text
      continue
    }
    if (/^(\*\/|\*\/)$/.test(line)) continue
    break
  }
  return ''
}

function jsDocText(lines, index) {
  const block = []
  for (let i = index - 1; i >= 0 && i > index - 12; i -= 1) {
    const line = lines[i].trim()
    if (line.startsWith('//')) {
      block.unshift(cleanLineComment(line))
      continue
    }
    if (line.endsWith('*/')) {
      const inner = []
      let j = i
      while (j >= 0) {
        const current = lines[j].trim()
        if (current.startsWith('/*') || current.startsWith('/**')) {
          inner.unshift(cleanLineComment(current.replace(/^\/\*\*?/, '')))
          break
        }
        inner.unshift(cleanLineComment(current))
        j -= 1
      }
      block.unshift(...inner)
      break
    }
    if (!line) continue
    break
  }
  const text = block.join(' ').replace(/@\w+[^\s]*\s*/g, '').trim()
  return text
}

function pythonDocText(lines, index, defLine) {
  const rest = defLine.replace(/^.*?:\s*/, '')
  const candidates = [rest, ...lines.slice(index + 1, index + 8)]
  let delim = ''
  let collecting = false
  const collected = []
  for (const candidate of candidates) {
    let line = candidate
    if (!collecting) {
      const m = line.match(/^\s*[rRuUbBfF]*("""|''')/)
      if (!m) {
        if (line.trim() === '') continue
        break
      }
      delim = m[1]
      collecting = true
      line = line.slice(m.index + m[0].length)
    }
    const end = line.indexOf(delim)
    if (end >= 0) {
      collected.push(line.slice(0, end))
      break
    }
    collected.push(line)
    if (line.trim() !== '') break
  }
  return cleanLineComment(collected.join(' '))
}

function pythonDefinitions(code) {
  const lines = code.split(/\r?\n/)
  const defs = []
  const classes = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    const indent = line.match(/^\s*/)[0].length
    while (classes.length > 0 && indent <= classes[classes.length - 1].indent) classes.pop()
    const classMatch = line.match(/^\s*class\s+([A-Za-z_]\w*)/)
    if (classMatch) {
      classes.push({ name: classMatch[1], indent })
      continue
    }
    const defMatch = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/)
    if (!defMatch) continue
    const owner = classes.length > 0 ? `${classes[classes.length - 1].name}.` : ''
    const name = `${owner}${defMatch[1]}`
    const doc = pythonDocText(lines, i, line) || precedingComment(lines, i)
    defs.push({
      name,
      signature: `${name}(${defMatch[2].trim()})`,
      summary: oneSentence(doc),
      line: i + 1,
    })
  }
  return defs
}

function jsDefinitions(code) {
  const lines = code.split(/\r?\n/)
  const defs = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim() || /^\s*\/\//.test(line)) continue
    let name = ''
    let params = ''
    let m = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/)
    if (m) {
      name = m[1]
      params = m[2]
    }
    if (!name) {
      m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\s*\(([^)]*)\)/)
      if (m) {
        name = m[1]
        params = m[2]
      }
    }
    if (!name) {
      m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/)
      if (m) {
        name = m[1]
        params = m[2] || m[3] || ''
      }
    }
    if (!name) {
      m = line.match(/^\s*(?:async\s+|static\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/)
      if (m && !KEYWORDS.javascript.has(m[1]) && !['function', 'constructor'].includes(m[1])) {
        name = m[1]
        params = m[2]
      }
    }
    if (!name) continue
    const doc = jsDocText(lines, i) || precedingComment(lines, i)
    defs.push({ name, signature: `${name}(${String(params).trim()})`, summary: oneSentence(doc), line: i + 1 })
  }
  return defs
}

function csharpDefinitions(code) {
  const lines = code.split(/\r?\n/)
  const defs = []
  let currentClass = ''
  const modifiers = 'public|private|protected|internal|static|async|virtual|override|abstract|sealed|partial|extern|unsafe|readonly'
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    const classMatch = line.match(/^\s*(?:(?:public|private|protected|internal|static|sealed|abstract|partial)\s+)*(?:class|struct|interface)\s+([A-Za-z_]\w*)/)
    if (classMatch) {
      currentClass = classMatch[1]
      continue
    }
    let name = ''
    let params = ''
    let m = line.match(new RegExp(`^\\s*(?:(?:${modifiers})\\s+)+([A-Za-z_][\\w<>\\[\\],.?]*)\\s+([A-Za-z_]\\w*)\\s*\\(([^)]*)\\)`))
    if (m && !KEYWORDS.csharp.has(m[2])) {
      name = m[2]
      params = m[3]
    }
    if (!name) {
      m = line.match(/^\s*(void|bool|int|float|double|string|long|short|byte|object|decimal|char|Task(?:<[^>]+>)?|IEnumerator|IEnumerable(?:<[^>]+>)?|List(?:<[^>]+>)?|Dictionary(?:<[^>]+>)?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/)
      if (m && !KEYWORDS.csharp.has(m[2])) {
        name = m[2]
        params = m[3]
      }
    }
    if (!name && currentClass) {
      m = line.match(/^\s*(?:public|private|protected|internal)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/)
      if (m && m[1] === currentClass) {
        name = m[1]
        params = m[2]
      }
    }
    if (!name) continue
    const doc = jsDocText(lines, i) || precedingComment(lines, i)
    defs.push({ name, signature: `${name}(${String(params).trim()})`, summary: oneSentence(doc), line: i + 1 })
  }
  return defs
}

function genericDefinitions(code, language) {
  const lines = code.split(/\r?\n/)
  const defs = []
  const patterns = {
    java: /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default)\s+)+([\w<>\[\],.?]+)\s+(\w+)\s*\(([^)]*)\)/,
    cpp: /^\s*(?:[\w:<>,*&\[\]]+\s+)+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:const)?\s*(?:\{|;)/,
    go: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)/,
    rust: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/,
    lua: /^\s*(?:local\s+)?function\s+([\w.:]+)\s*\(([^)]*)\)/,
    ruby: /^\s*def\s+([\w.?!]+)(?:\s*\(([^)]*)\))?/,
  }
  const pattern = patterns[language]
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    let name = ''
    let params = ''
    if (pattern) {
      const m = line.match(pattern)
      if (m) {
        if (language === 'java') {
          if (KEYWORDS.java.has(m[2])) continue
          name = m[2]
          params = m[3]
        } else if (language === 'cpp') {
          if (KEYWORDS.cpp.has(m[1])) continue
          name = m[1]
          params = m[2]
        } else {
          name = m[1]
          params = m[2] || ''
        }
      }
    }
    if (!name) {
      const m = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/)
      if (m) {
        name = m[1]
        params = m[2]
      }
    }
    if (!name || KEYWORDS[language]?.has(name)) continue
    const doc = jsDocText(lines, i) || precedingComment(lines, i)
    defs.push({ name, signature: `${name}(${String(params).trim()})`, summary: oneSentence(doc), line: i + 1 })
  }
  return defs
}

// ---------------------------------------------------------------- 调用解析

const CALL_RE = /(?<![.\w$])([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g
const MAX_USAGE_LENGTH = 80

/** 从调用处截一段真实写法（保留括号和参数），例如 `sum(values)`、`np.mean(values)`。 */
function callUsageAt(code, cleaned, start) {
  const open = cleaned.indexOf('(', start)
  if (open < 0) return ''
  let depth = 0
  let index = open
  const limit = Math.min(cleaned.length, start + 240)
  while (index < limit) {
    const ch = cleaned[index]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) break
    }
    index += 1
  }
  if (depth !== 0) return ''
  let text = String(code.slice(start, index + 1)).replace(/\s+/g, ' ').trim()
  if (text.length > MAX_USAGE_LENGTH) text = `${text.slice(0, MAX_USAGE_LENGTH - 1).trimEnd()}…`
  return text
}

function extractCalls(cleaned, code = '') {
  const calls = []
  for (const match of cleaned.matchAll(CALL_RE)) {
    const raw = normalizeDots(match[1])
    if (!raw) continue
    const start = match.index || 0
    calls.push({ raw, line: lineAt(cleaned, start), usage: callUsageAt(code || cleaned, cleaned, start) })
  }
  return calls
}

function makeCallEntry({ raw, line }, language, imports, defs, file) {
  const parts = raw.split('.')
  const root = parts[0]
  const rest = parts.slice(1)

  if (KEYWORDS[language]?.has(root)) return null
  if (['self', 'cls', 'this', 'super'].includes(root) && rest.length > 0) return null

  const defined = new Set()
  for (const def of defs) {
    defined.add(def.name)
    defined.add(def.name.split('.').pop())
  }
  if (defined.has(raw) || defined.has(root)) return null

  let qualified = raw
  let module = ''
  const importInfo = imports.get(root)

  if (importInfo) {
    const base = importInfo.symbol
      ? `${importInfo.module}.${importInfo.symbol}`
      : importInfo.module
    qualified = [base, ...rest].filter(Boolean).join('.')
    module = importInfo.module
  } else if (rest.length > 0) {
    const exact = findBareSummary(language, raw)
    if (exact) {
      return {
        name: raw,
        type: exact.type,
        library: moduleOf(raw, language) || undefined,
        summary: exact.summary,
        needsSummary: false,
        line,
        language,
        file,
      }
    }
    const aliases = ALIASES[language] || {}
    if (aliases[root]) {
      module = aliases[root]
      qualified = [module, ...rest].join('.')
    } else if (moduleType(language, root)) {
      module = root
    } else {
      return null
    }
  } else {
    const known = findBareSummary(language, raw)
    if (known) {
      return {
        name: raw,
        type: known.type,
        library: moduleOf(raw, language) || undefined,
        summary: known.summary,
        needsSummary: false,
        line,
        language,
        file,
      }
    }
    return null
  }

  let type = module ? moduleType(language, module) : ''
  if (!type) {
    const known = findBareSummary(language, qualified)
    if (known) {
      type = known.type
    } else if (importInfo) {
      type = 'thirdparty'
    } else {
      return null
    }
  }

  const library = module || moduleOf(qualified, language)
  const found = lookupSummary(language, type, qualified, library)
  return {
    name: qualified,
    type,
    library: library || undefined,
    summary: found.summary,
    needsSummary: found.needsSummary,
    line,
    language,
    file,
  }
}

function analyzePython(code, file) {
  const imports = pythonImports(code)
  const defs = pythonDefinitions(code)
  const cleaned = stripPython(code)
  const calls = []
  for (const call of extractCalls(cleaned)) {
    if (call.raw.startsWith('self.') || call.raw.startsWith('cls.')) continue
    const entry = makeCallEntry(call, 'python', imports, defs, file)
    if (entry) calls.push(entry)
  }
  return { definitions: defs, calls }
}

function analyzeJavascript(code, file) {
  const imports = jsImports(code)
  const defs = jsDefinitions(code)
  const cleaned = stripCLike(code)
  const calls = []
  for (const call of extractCalls(cleaned)) {
    const entry = makeCallEntry(call, 'javascript', imports, defs, file)
    if (entry) calls.push(entry)
  }
  return { definitions: defs, calls }
}

function analyzeCsharp(code, file) {
  const { map } = csharpImports(code)
  const defs = csharpDefinitions(code)
  const cleaned = stripCLike(code)
  const calls = []
  for (const call of extractCalls(cleaned)) {
    const entry = makeCallEntry(call, 'csharp', map, defs, file)
    if (entry) calls.push(entry)
  }
  return { definitions: defs, calls }
}

function analyzeGenericLanguage(code, file, language) {
  const imports = language === 'java' ? javaImports(code) : language === 'go' ? goImports(code) : new Map()
  const defs = genericDefinitions(code, language)
  const cleaned = stripCLike(code)
  const calls = []
  for (const call of extractCalls(cleaned)) {
    const entry = makeCallEntry(call, language, imports, defs, file)
    if (entry) calls.push(entry)
  }
  return { definitions: defs, calls }
}

function analyzeAny(code, file, language) {
  if (language === 'python') return analyzePython(code, file)
  if (language === 'javascript') return analyzeJavascript(code, file)
  if (language === 'csharp') return analyzeCsharp(code, file)
  if (['java', 'cpp', 'go', 'rust', 'lua', 'ruby'].includes(language)) {
    return analyzeGenericLanguage(code, file, language)
  }
  const merged = {
    definitions: [...pythonDefinitions(code), ...jsDefinitions(code)],
    calls: [],
  }
  const seen = new Set()
  merged.definitions = merged.definitions.filter((definition) => {
    if (seen.has(definition.name)) return false
    seen.add(definition.name)
    return true
  })
  const cleaned = stripCLike(code)
  for (const call of extractCalls(cleaned)) {
    const entry = makeCallEntry(call, 'generic', new Map(), merged.definitions, file)
    if (entry) merged.calls.push(entry)
  }
  return merged
}

export function analyzeCode(code, file = '', language = inferLanguage(file)) {
  const result = analyzeAny(String(code || ''), file, language)
  const entries = []
  const seen = new Set()
  const add = (entry) => {
    if (!entry || !entry.name) return
    const key = identityKey(entry)
    if (seen.has(key)) return
    seen.add(key)
    entries.push(entry)
  }
  for (const definition of result.definitions) {
    add(normalizeEntry({
      name: definition.name,
      type: 'custom',
      summary: definition.summary,
      signature: definition.signature,
      file,
      line: definition.line,
      language,
    }, { language }))
  }
  for (const call of result.calls) add(call)
  return { language, entries, definitions: result.definitions, calls: result.calls }
}

export function analyzeFile(file, languageOverride) {
  const path = resolve(String(file))
  const info = statSync(path)
  if (!info.isFile()) throw new Error(`不是文件：${file}`)
  if (info.size > MAX_FILE_BYTES) throw new Error(`文件太大（>512KB）：${file}`)
  const code = readFileSync(path, 'utf8')
  const language = languageOverride || inferLanguage(path)
  return { file: path, ...analyzeCode(code, path, language) }
}

function walkDirectory(root, files, state) {
  if (files.size >= MAX_FILES_PER_SCAN || state.depth > 12) return
  let items
  try {
    items = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const item of items) {
    if (files.size >= MAX_FILES_PER_SCAN) return
    if (item.isSymbolicLink()) continue
    const full = resolve(root, item.name)
    if (item.isDirectory()) {
      if (SKIP_DIRS.has(item.name)) continue
      state.depth += 1
      walkDirectory(full, files, state)
      state.depth -= 1
    } else if (item.isFile() && isCodeFile(full)) {
      files.add(full)
    }
  }
}

export function collectCodeFiles(paths, options = {}) {
  const files = new Set()
  const errors = []
  for (const raw of paths || []) {
    const path = resolve(String(raw))
    let info
    try {
      info = statSync(path)
    } catch (error) {
      errors.push(`${raw}：${error.code || '无法读取'}`)
      continue
    }
    if (info.isFile()) {
      if (isCodeFile(path) || options.force) files.add(path)
      else errors.push(`${raw}：不是代码文件`)
    } else if (info.isDirectory()) {
      walkDirectory(path, files, { depth: 0 })
    }
  }
  return { files: [...files], errors }
}

export function scanPaths(paths, options = {}) {
  const { files, errors } = collectCodeFiles(paths, options)
  const entries = []
  const fileErrors = []
  for (const file of files) {
    try {
      const result = analyzeFile(file, options.language)
      entries.push(...result.entries)
    } catch (error) {
      fileErrors.push(`${file}：${error.message || error}`)
    }
  }
  return { files, entries, errors: [...errors, ...fileErrors] }
}

export function groupCounts(entries) {
  const counts = { custom: 0, builtin: 0, stdlib: 0, thirdparty: 0, other: 0 }
  for (const entry of entries || []) {
    const type = normalizeType(entry.type)
    if (counts[type] === undefined) counts.other += 1
    else counts[type] += 1
  }
  return counts
}
