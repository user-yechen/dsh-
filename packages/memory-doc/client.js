/**
 * dsh-memory-doc — Client 半身：输入框下方的「记忆」胶囊与逻辑记忆开关。
 * 数据来自 Host 的 /dsh-memory-doc。
 */

window.__ModuleLoader__.load({
  id: 'dsh-memory-doc',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const POLL_MS = 5000
    const API = '/dsh-memory-doc'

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
        if (next) setMessage('')
        setOpen(next)
      }

      const setLogic = async (enabled) => {
        if (busy) return
        setBusy(true)
        try {
          const body = await call('POST', { action: 'logic', enabled })
          if (body?.ok && body.state) {
            setState(body.state)
            setMessage(body.message || '已保存。')
          } else {
            setMessage(body?.error || '保存失败。')
          }
        } catch (error) {
          setMessage(String(error?.message || error))
        } finally {
          setBusy(false)
        }
      }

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
      const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }
      const hint = { marginTop: 4, fontSize: 11, opacity: 0.6 }
      const button = (primary) => ({
        padding: '4px 12px',
        borderRadius: 7,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.32))',
        background: primary ? 'var(--dsw-alias-brand, #4b7bec)' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: 'pointer',
        font: 'inherit',
      })

      const logicOn = Boolean(state?.logicEnabled)
      const label = state === null
        ? '记忆'
        : `记忆 · 逻辑 ${logicOn ? '开' : '关'}`

      return h('div', { style: shell }, [
        h('div', { key: 'capsule', style: capsule, onClick: toggle, title: '点击展开记忆设置' }, [
          h('span', {
            key: 'dot',
            style: {
              width: 6,
              height: 6,
              borderRadius: 999,
              background: logicOn ? 'var(--dsw-alias-brand, #4b7bec)' : 'var(--dsw-alias-warning, #d9a441)',
            },
          }),
          h('span', { key: 'label' }, label),
          h('span', { key: 'chevron', style: { opacity: 0.5 } }, open ? '▾' : '▸'),
        ]),
        open
          ? h('div', { key: 'card', style: card }, [
            h('div', { key: 'summary', style: row }, [
              h('span', { key: 's' }, `概要 ${state?.summaryCount ?? 0} 条`),
              h('span', { key: 'sep', style: { opacity: 0.4 } }, '·'),
              h('span', { key: 'l' }, `逻辑 ${state?.logicCount ?? 0} 条`),
            ]),
            h('div', { key: 'doc', style: { marginBottom: 6, wordBreak: 'break-all' } }, [
              h('span', { key: 'k', style: { opacity: 0.7 } }, '记忆文档：'),
              h('span', { key: 'v' }, state?.docPath || '未设置'),
            ]),
            h('div', { key: 'logicDoc', style: { marginBottom: 8, wordBreak: 'break-all' } }, [
              h('span', { key: 'k', style: { opacity: 0.7 } }, '逻辑链路：'),
              h('span', { key: 'v' }, state?.logicDocPath || '未设置'),
            ]),
            h('div', { key: 'actions', style: row }, [
              logicOn
                ? h('button', { key: 'off', type: 'button', style: button(false), disabled: busy, onClick: () => setLogic(false) }, '关闭逻辑记忆')
                : h('button', { key: 'on', type: 'button', style: button(true), disabled: busy, onClick: () => setLogic(true) }, '开启逻辑记忆'),
            ]),
            h('div', { key: 'hint', style: hint }, '逻辑记忆默认关闭。开启后按会话和时间戳记录思路，用于对话溯源；已记录的内容在关闭后保留。'),
            message ? h('div', { key: 'msg', style: { marginTop: 8, opacity: 0.85 } }, message) : null,
          ])
          : null,
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-memory-doc',
          order: 8,
        }, Panel))
      },
    }
  },
})
