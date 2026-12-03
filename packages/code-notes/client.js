/**
 * dsh-learning-notes — Client 半身：输入框下方的“学习笔记”胶囊与设置面板。
 * 数据来自 Host 的 /dsh-learning-notes。
 */

window.__ModuleLoader__.load({
  id: 'dsh-learning-notes',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const POLL_MS = 5000
    const API = '/dsh-learning-notes'

    async function call(method, payload) {
      const response = await fetch(API, {
        method,
        headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
        body: method === 'POST' ? JSON.stringify(payload) : undefined,
      })
      return response.json()
    }

    function Panel() {
      const [open, setOpen] = useState(false)
      const [state, setState] = useState(null)
      const [path, setPath] = useState('')
      const [threshold, setThreshold] = useState(80)
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState('')

      useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const body = await call('GET')
            if (alive && body?.ok && body.state) setState(body.state)
          } catch {
            /* 接口暂不可用：保留上次读数 */
          }
        }
        tick()
        const timer = setInterval(tick, POLL_MS)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [])

      const toggle = () => {
        const next = !open
        if (next && state) {
          setPath(state.docPath || '')
          setThreshold(Number(state.threshold ?? 80))
          setMessage('')
        }
        setOpen(next)
      }

      const save = async () => {
        if (busy) return
        if (!path.trim()) {
          setMessage('请先填写文档文件或目录路径。')
          return
        }
        setBusy(true)
        try {
          const body = await call('POST', { action: 'configure', docPath: path.trim(), threshold: Number(threshold) })
          if (body?.ok && body.state) {
            setState(body.state)
            setMessage(body.message || '设置已保存。')
          } else {
            setMessage(body?.error || '保存失败。')
          }
        } catch (error) {
          setMessage(String(error?.message || error))
        } finally {
          setBusy(false)
        }
      }

      const rebuild = async () => {
        if (busy) return
        setBusy(true)
        try {
          const body = await call('POST', { action: 'rebuild' })
          if (body?.ok && body.state) {
            setState(body.state)
            setMessage(body.message || '文档已重新生成。')
          } else {
            setMessage(body?.error || '重新生成失败。')
          }
        } catch (error) {
          setMessage(String(error?.message || error))
        } finally {
          setBusy(false)
        }
      }

      const configured = Boolean(state?.docPath)
      const counts = state?.counts || { custom: 0, builtin: 0, stdlib: 0, thirdparty: 0, other: 0 }
      const label = state === null
        ? '学习笔记'
        : configured
          ? `学习笔记 · ${state.keptCount} 个函数 · 查重 ${state.threshold}%`
          : '学习笔记 · 未设置位置'

      const shell = {
        margin: '8px auto 0',
        maxWidth: 720,
        font: '12px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif',
        color: 'var(--dsw-alias-text-2, #555)',
      }
      const capsule = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '3px 10px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.28))',
        background: 'var(--dsw-alias-bg-2, transparent)',
        cursor: 'pointer',
        userSelect: 'none',
      }
      const card = {
        marginTop: 6,
        padding: '12px 14px',
        borderRadius: 10,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.28))',
        background: 'var(--dsw-alias-bg-2, transparent)',
      }
      const labelStyle = { display: 'block', marginBottom: 4, opacity: 0.8 }
      const input = {
        width: '100%',
        boxSizing: 'border-box',
        padding: '5px 8px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.32))',
        background: 'var(--dsw-alias-bg-1, transparent)',
        color: 'inherit',
        font: 'inherit',
      }
      const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }
      const button = {
        padding: '4px 12px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.32))',
        background: 'var(--dsw-alias-brand, #4b7bec)',
        color: '#fff',
        cursor: 'pointer',
        font: 'inherit',
      }
      const ghost = {
        ...button,
        background: 'transparent',
        color: 'inherit',
      }
      const hint = { marginTop: 4, fontSize: 11, opacity: 0.6 }
      const stats = { display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8, fontSize: 11, opacity: 0.78 }
      const messageStyle = {
        marginTop: 8,
        color: message && /失败|请先|错误/.test(message)
          ? 'var(--dsw-alias-danger, #e05561)'
          : 'inherit',
        opacity: 0.85,
      }

      return h('div', { style: shell }, [
        h('div', {
          key: 'capsule',
          style: capsule,
          onClick: toggle,
          title: '点击展开学习笔记设置',
        }, [
          h('span', {
            key: 'dot',
            style: {
              width: 6,
              height: 6,
              borderRadius: 999,
              background: configured
                ? 'var(--dsw-alias-brand, #4b7bec)'
                : 'var(--dsw-alias-warning, #d9a441)',
            },
          }),
          h('span', { key: 'label' }, label),
          h('span', { key: 'chevron', style: { opacity: 0.5 } }, open ? '▾' : '▸'),
        ]),
        open
          ? h('div', { key: 'card', style: card }, [
            h('div', { key: 'status', style: { marginBottom: 8 } }, [
              h('span', { key: 'k', style: { opacity: 0.7 } }, '当前文档：'),
              h('span', { key: 'v' }, configured ? state.docPath : '未设置'),
            ]),
            h('label', { key: 'pathLabel', style: labelStyle }, '文档位置（文件或目录）'),
            h('input', {
              key: 'path',
              type: 'text',
              value: path,
              placeholder: '例如 C:\\Users\\你\\学习笔记.md 或 C:\\Users\\你\\notes',
              style: input,
              onChange: (event) => setPath(event.target.value),
            }),
            h('div', { key: 'pathHint', style: hint }, '填目录会自动生成“编程学习笔记.md”。第一次写代码前需要先设置这里。'),
            h('div', { key: 'thresholdRow', style: { ...row, marginTop: 12 } }, [
              h('span', { key: 't', style: { flex: 'none', opacity: 0.8 } }, '查重阈值 n:'),
              h('input', {
                key: 'range',
                type: 'range',
                min: 0,
                max: 100,
                step: 1,
                value: threshold,
                style: { flex: 1, accentColor: 'var(--dsw-alias-brand, #4b7bec)' },
                onChange: (event) => setThreshold(Number(event.target.value)),
              }),
              h('input', {
                key: 'num',
                type: 'number',
                min: 0,
                max: 100,
                step: 1,
                value: threshold,
                style: { ...input, width: 56, padding: '3px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
                onChange: (event) => {
                  const raw = Number(event.target.value)
                  if (!Number.isFinite(raw)) return
                  setThreshold(Math.max(0, Math.min(100, Math.round(raw))))
                },
              }),
              h('span', { key: 'pct', style: { flex: 'none' } }, '%'),
            ]),
            h('div', { key: 'thresholdHint', style: hint }, '整理文档时，同类中内容相似度达到 n% 的函数会合并，只保留最早记录的那一条；n 可直接输入，保存后生效。'),
            h('div', { key: 'actions', style: { display: 'flex', gap: 8, marginTop: 12 } }, [
              h('button', { key: 'save', type: 'button', style: button, disabled: busy, onClick: save }, '保存设置'),
              h('button', { key: 'rebuild', type: 'button', style: ghost, disabled: busy, onClick: rebuild }, '重新生成'),
            ]),
            message ? h('div', { key: 'msg', style: messageStyle }, message) : null,
            h('div', { key: 'stats', style: stats }, [
              h('span', { key: 'custom' }, `自定义 ${counts.custom}`),
              h('span', { key: 'builtin' }, `内置 ${counts.builtin}`),
              h('span', { key: 'stdlib' }, `标准库 ${counts.stdlib}`),
              h('span', { key: 'thirdparty' }, `第三方库 ${counts.thirdparty}`),
              h('span', { key: 'other' }, `其他 ${counts.other}`),
              h('span', { key: 'hidden' }, `合并 ${state?.hiddenCount ?? 0}`),
            ]),
          ])
          : null,
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-code-notes',
          order: 7,
        }, Panel))
      },
    }
  },
})
