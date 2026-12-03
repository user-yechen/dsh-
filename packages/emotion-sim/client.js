/**
 * dsh-emotion-sim — Client 半身：输入框下方的状态胶囊（轴 / 链 / 开关）。
 * 数据来自 Host 的 GET /emotion-sim。
 */
window.__ModuleLoader__.load({
  id: 'dsh-emotion-sim',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const POLL_MS = 4000

    const DIMS = [
      { key: 'mood', label: '高兴', max: 1, signed: true },
      { key: 'valence', label: '喜欢', max: 1, signed: true },
      { key: 'satiation', label: '腻', max: 1 },
      { key: 'actionSat', label: '动作腻', max: 1 },
      { key: 'boredom', label: '无聊', max: 1 },
      { key: 'curiosity', label: '好奇', max: 1 },
      { key: 'urge', label: '急', max: 1 },
      { key: 'irritation', label: '烦躁', max: 2 },
      { key: 'rage', label: '怒', max: 2 },
      { key: 'fear', label: '怕', max: 1 },
      { key: 'anxiety', label: '焦虑', max: 1 },
    ]

    const POKES = [
      { action: 'repeat', label: '腻了' },
      { action: 'novel', label: '换材料' },
      { action: 'curious', label: '好奇了' },
      { action: 'understood', label: '明白了' },
      { action: 'blocked', label: '受阻' },
      { action: 'satisfied', label: '达成了' },
      { action: 'sad', label: '失落了' },
      { action: 'praised', label: '被夸了' },
      { action: 'gift', label: '收到东西' },
      { action: 'reframe', label: '想通了' },
      { action: 'forced', label: '被坚持' },
      { action: 'vent', label: '骂完了' },
    ]

    const KIND_LABEL = {
      repeat: '腻', blocked: '受阻', blame: '迁怒', vent: '发泄',
      reframe: '重述', news: '新信息', afraid: '怕', anxious: '焦虑',
      observed: '被看见', satisfied: '达成', sad: '失落', tired: '疲惫',
      praised: '被认可', gift: '受赠', expect: '期待', relief: '安心',
      novel: '换材料', forced: '被坚持', curious: '好奇', understood: '明白了',
    }

    const TENDENCY_LABEL = { continue: '照做', switch: '换做法', rest: '提议休息' }

    async function fetchState() {
      const res = await fetch('/emotion-sim', { headers: { Accept: 'application/json' } })
      const body = await res.json()
      return body && body.state ? body.state : null
    }

    function bar(value, max, signed) {
      const v = Number(value || 0)
      const pct = Math.max(0, Math.min(100, (Math.abs(v) / max) * 100))
      const color = signed && v < 0
        ? 'var(--dsw-alias-danger, #e05561)'
        : 'var(--dsw-alias-brand, #4b7bec)'
      return h('div', {
        style: {
          position: 'relative',
          height: 4,
          borderRadius: 2,
          background: 'var(--dsw-alias-bg-3, rgba(127,127,127,.22))',
          overflow: 'hidden',
          flex: 1,
        },
      }, h('div', {
        style: {
          position: 'absolute',
          inset: '0 auto 0 0',
          width: `${pct}%`,
          borderRadius: 2,
          background: color,
          transition: 'width .3s ease',
        },
      }))
    }

    function Panel() {
      const [open, setOpen] = useState(false)
      const [state, setState] = useState(null)
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const next = await fetchState()
            if (alive && next) setState(next)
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

      const poke = async (action) => {
        if (busy) return
        setBusy(true)
        try {
          const res = await fetch('/emotion-sim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          })
          const body = await res.json()
          if (body && body.state) setState(body.state)
        } catch {
          /* 忽略 */
        } finally {
          setBusy(false)
        }
      }

      const energy = state ? state.energy : null
      const mood = state ? Number(state.mood || 0) : 0
      const irritation = state ? state.irritation : 0
      const boredom = state ? Number(state.boredom || 0) : 0
      const moodLabel = state === null
        ? '内分泌'
        : state.emotion || `${mood > 0.3 ? '喜' : mood < -0.3 ? '丧' : '平'}${boredom > 0.5 ? '·闷' : ''}${irritation > 0.6 ? '·躁' : ''}`

      const shell = {
        margin: '8px auto 0',
        maxWidth: 720,
        font: '12px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif',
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
        padding: '10px 12px',
        borderRadius: 10,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.28))',
        background: 'var(--dsw-alias-bg-2, transparent)',
      }
      const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }
      const name = { width: 52, flex: 'none', opacity: 0.75 }
      const num = { width: 38, flex: 'none', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
      const btn = {
        padding: '2px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsw-alias-border, rgba(127,127,127,.28))',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 11,
      }

      return h('div', { style: shell }, [
        h('div', {
          key: 'cap',
          style: capsule,
          onClick: () => setOpen((v) => !v),
          title: '点击展开内分泌状态',
        }, [
          h('span', { key: 'dot', style: { width: 6, height: 6, borderRadius: 999, background: 'var(--dsw-alias-brand, #4b7bec)' } }),
          h('span', { key: 'mood' }, moodLabel),
          h('span', { key: 'val', style: { opacity: 0.6, fontVariantNumeric: 'tabular-nums' } },
            energy === null ? '—' : `${energy}/100`),
        ]),
        open && state
          ? h('div', { key: 'card', style: card }, [
            ...DIMS.map((d) => h('div', { key: d.key, style: row }, [
              h('span', { key: 'l', style: name }, d.label),
              bar(state[d.key], d.max, d.signed),
              h('span', { key: 'v', style: num }, Number(state[d.key] || 0).toFixed(2)),
            ])),
            h('div', { key: 'emotion', style: { marginTop: 6, opacity: 0.85 } },
              `当前情感：${state.emotion || '—'}（回复结尾写作（${state.emotion || '—'}））`),
            h('div', { key: 'last', style: { marginTop: 2, opacity: 0.7 } }, state.last
              ? `最近：${KIND_LABEL[state.last.kind] || state.last.kind}${state.last.topic ? ` · ${state.last.topic}` : ''}`
              : '最近：无事件'),
            h('div', { key: 'social', style: { marginTop: 2, opacity: 0.7, fontVariantNumeric: 'tabular-nums' } },
              `自豪 ${Number(state.pride || 0).toFixed(2)} · 感激 ${Number(state.gratitude || 0).toFixed(2)} · 期待 ${Number(state.anticipation || 0).toFixed(2)} · 悲 开${state.griefOpen}/闭${state.griefClosed}`),
            h('div', { key: 'ten', style: { marginTop: 2, opacity: 0.7 } },
              `倾向 ${TENDENCY_LABEL[state.tendency] || state.tendency || '—'}${state.actionName ? ` · 最腻的动作 ${state.actionName}（${state.tendencyHits || 0} 次）` : ''}`),
            state.rageTarget
              ? h('div', { key: 'rage', style: { marginTop: 2, opacity: 0.8 } }, `怒指向：${state.rageTarget}`)
              : null,
            state.constraints && state.constraints.length
              ? h('div', { key: 'c', style: { marginTop: 4, opacity: 0.8 } }, `约束：${state.constraints.length} 条生效`)
              : null,
            h('div', { key: 'pokes', style: { display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' } },
              POKES.map((p) => h('button', {
                key: p.action,
                type: 'button',
                style: btn,
                disabled: busy,
                onClick: () => poke(p.action),
              }, p.label))),
          ])
          : null,
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'emotion-sim',
          order: 6,
        }, Panel))
      },
    }
  },
})
