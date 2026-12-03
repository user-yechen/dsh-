import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  analyzeCode,
  dedupeEntries,
  DOC_MARKER,
  identityKey,
  mergeEntries,
  normalizeEntry,
  renderMarkdown,
  similarity,
  tokenize,
} from '../core.mjs'

const PYTHON = `import os
import numpy as np
from math import sqrt

class Calculator:
    """做基础计算。"""
    def add(self, a, b):
        """把两个数相加。"""
        return a + b

def total(values):
    result = sum(values)
    print(len(values), np.mean(values), sqrt(4), os.path.join("a", "b"))
    return result

print(total([1, 2, 3]))
`

const JAVASCRIPT = `import fs from "fs";
import { useState } from "react";

function greet(name) {
  console.log("Hello " + name);
}

const add = (a, b) => a + b;

class Counter {
  increment(step) {
    return step;
  }
}

fs.readFileSync("a.txt");
Math.max(1, 2);
useState(0);
greet("Tom");
`

const CSHARP = `using System;
using UnityEngine;

public class Player : MonoBehaviour
{
    private int hp = 10;

    void Start()
    {
        Debug.Log("start");
        hp = Mathf.Clamp(hp, 0, 100);
        var go = GameObject.Find("Enemy");
        Instantiate(go);
        Console.WriteLine(Math.Max(1, 2));
    }

    // 减少生命值。
    public void TakeDamage(int damage)
    {
        hp -= damage;
        if (hp <= 0) Die();
    }

    private void Die() { hp = 0; }
}
`

test('Python 扫描：自定义、内置、标准库、第三方库都能识别', () => {
  const result = analyzeCode(PYTHON, 'C:/tmp/sample.py', 'python')
  const names = result.entries.map((entry) => `${entry.type}:${entry.name}`)
  assert.ok(names.includes('custom:Calculator.add'))
  assert.ok(names.includes('custom:total'))
  assert.ok(names.includes('builtin:sum'))
  assert.ok(names.includes('builtin:print'))
  assert.ok(names.includes('stdlib:math.sqrt'))
  assert.ok(names.includes('stdlib:os.path.join'))
  assert.ok(names.includes('thirdparty:numpy.mean'))
  const add = result.entries.find((entry) => entry.name === 'Calculator.add')
  assert.equal(add.summary, '把两个数相加。')
  assert.equal(add.needsSummary, false)
})

test('JavaScript 扫描：导入、内置、Node 标准库、React 第三方库', () => {
  const result = analyzeCode(JAVASCRIPT, 'C:/tmp/sample.js', 'javascript')
  const names = result.entries.map((entry) => `${entry.type}:${entry.name}`)
  assert.ok(names.includes('custom:greet'))
  assert.ok(names.includes('custom:add'))
  assert.ok(names.includes('custom:increment'))
  assert.ok(names.includes('builtin:console.log'))
  assert.ok(names.includes('builtin:Math.max'))
  assert.ok(names.includes('stdlib:fs.readFileSync'))
  assert.ok(names.includes('thirdparty:react.useState'))
})

test('C# 扫描：方法、Unity 与 BCL 函数', () => {
  const result = analyzeCode(CSHARP, 'C:/tmp/sample.cs', 'csharp')
  const names = result.entries.map((entry) => `${entry.type}:${entry.name}`)
  assert.ok(names.includes('custom:Start'))
  assert.ok(names.includes('custom:TakeDamage'))
  assert.ok(names.includes('custom:Die'))
  assert.ok(names.includes('thirdparty:Debug.Log'))
  assert.ok(names.includes('thirdparty:Mathf.Clamp'))
  assert.ok(names.includes('thirdparty:GameObject.Find'))
  assert.ok(names.includes('thirdparty:Instantiate'))
  assert.ok(names.includes('builtin:Console.WriteLine'))
  assert.ok(names.includes('builtin:Math.Max'))
})

test('相似度对同义说明敏感，对完全不同的说明不敏感', () => {
  const a = { name: 'sumList', summary: '计算列表的总和。' }
  const b = { name: 'totalList', summary: '计算列表的总和。' }
  const c = { name: 'writeFile', summary: '把文本写入文件。' }
  assert.ok(similarity(a, b) >= 0.8)
  assert.ok(similarity(a, c) < 0.5)
})

test('查重保留最早记录，阈值可调', () => {
  const entries = [
    { name: 'sumList', type: 'custom', summary: '计算列表的总和。', seq: 1 },
    { name: 'totalList', type: 'custom', summary: '计算列表的总和。', seq: 2 },
    { name: 'len', type: 'builtin', summary: '返回长度。', seq: 3 },
    { name: 'length', type: 'builtin', summary: '返回长度。', seq: 4 },
  ]
  const strict = dedupeEntries(entries, 80)
  assert.deepEqual(strict.kept.map((entry) => entry.name), ['sumList', 'len'])
  assert.equal(strict.suppressed.length, 2)

  const loose = dedupeEntries(entries, 0)
  assert.equal(loose.kept.length, 4)
})

test('同名同类即使说明不同也只保留一条', () => {
  const entries = [
    { name: 'len', type: 'builtin', summary: '返回长度。', seq: 1 },
    { name: 'len', type: 'builtin', summary: '另一种说法。', seq: 2 },
  ]
  const { kept, suppressed } = dedupeEntries(entries, 0)
  assert.equal(kept.length, 1)
  assert.equal(suppressed[0].reason, 'duplicate')
})

test('mergeEntries 更新已有记录时保留 seq，且不让占位说明覆盖真实说明', () => {
  const merged = mergeEntries([], [{ name: 'foo', type: 'custom', summary: '做一件事。', file: 'a.py' }])
  assert.equal(merged.added, 1)
  const first = merged.entries[0]

  const updated = mergeEntries(merged.entries, [
    { name: 'foo', type: 'custom', file: 'a.py' },
    { name: 'foo', type: 'custom', summary: '把输入整理成结果。', file: 'a.py' },
  ])
  assert.equal(updated.updated, 1)
  assert.equal(updated.entries[0].summary, '把输入整理成结果。')
  assert.equal(updated.entries[0].seq, first.seq)
})

test('重新扫描不会把占位说明写成真实说明，也不会覆盖已补好的那一句', () => {
  const file = 'C:/tmp/total.py'
  const scan = analyzeCode('def total(values):\n    return sum(values)\n', file, 'python')
  const scanEntry = scan.entries.find((entry) => entry.name === 'total')
  assert.equal(scanEntry.needsSummary, true)

  const merged = mergeEntries(
    [{ name: 'total', type: 'custom', summary: '把一组数加起来并返回结果。', needsSummary: false, file, seq: 1 }],
    scan.entries,
  )
  const total = merged.entries.find((entry) => entry.name === 'total')
  assert.equal(total.summary, '把一组数加起来并返回结果。')
  assert.equal(total.needsSummary, false)
})

test('一句话说明允许用分号串联“做什么、怎么做、怎么用”，不会截断', () => {
  const entry = normalizeEntry({
    name: 'total',
    type: 'custom',
    summary: '遍历累加求和，返回数值；调用 total([1, 2, 3])',
    file: 'a.py',
  })
  assert.equal(entry.needsSummary, false)
  assert.match(entry.summary, /遍历累加求和/)
  assert.match(entry.summary, /调用 total\(\[1, 2, 3\]\)/)
})

test('Markdown 分类标记、查重与位置', () => {
  const entries = [
    { name: 'foo', type: 'custom', summary: '做一件事。', file: 'C:/proj/a.py', line: 3, seq: 1 },
    { name: 'foo', type: 'custom', summary: '做一件事。', file: 'C:/proj/b.py', line: 9, seq: 2 },
    { name: 'foo2', type: 'custom', summary: '做一件事。', file: 'C:/proj/a.py', line: 8, seq: 3 },
    { name: 'print', type: 'builtin', summary: '输出内容。', seq: 4 },
    { name: 'numpy.mean', type: 'thirdparty', library: 'numpy', summary: '计算平均值。', seq: 5 },
  ]
  const doc = renderMarkdown(entries, { threshold: 80, docPath: 'C:/proj/notes.md' })
  assert.ok(doc.includes(DOC_MARKER))
  assert.ok(doc.includes('一句话说明（做什么·怎么做·怎么用）'))
  assert.ok(doc.includes('按查重阈值 80% 合并'))
  assert.ok(doc.includes('## [自定义] 自定义函数'))
  assert.ok(doc.includes('## [内置] 语言内置函数'))
  assert.ok(doc.includes('## [第三方库] 第三方库函数'))
  assert.ok(doc.includes('`foo`'))
  assert.ok(!doc.includes('`foo2`'))
  assert.ok(doc.includes('a.py:3'))
  assert.ok(doc.includes('语言内置'))
  assert.ok(doc.includes('numpy'))
})

test('normalizeEntry 处理中文类型与占位说明', () => {
  const entry = normalizeEntry({ name: 'f', type: '第三方库', summary: '调用库。', library: 'numpy' })
  assert.equal(entry.type, 'thirdparty')
  assert.equal(entry.needsSummary, false)
  assert.equal(identityKey(entry), 'thirdparty:f')

  const placeholder = normalizeEntry({ name: 'g', type: '自定义函数', file: 'a.py' })
  assert.equal(placeholder.type, 'custom')
  assert.equal(placeholder.needsSummary, true)
  assert.match(placeholder.summary, /待补充/)
})

test('tokenize 对中文和驼峰命名都给出可比较的词', () => {
  const tokens = tokenize('parseJSON 解析 JSON 字符串')
  assert.ok(tokens.has('parse') || tokens.has('json'))
  assert.ok(tokens.has('解析'))
})
