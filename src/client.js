/**
 * dsh-locira 客户端半片：composer 底部状态行右侧一格 `locira · 未启用/已索引`。
 * 点击后在 composer 上方展开一条极窄面板（未启用时提供「复制 /locira 初始化」）。
 * 依赖 DSH 客户端槽位：conversation.composer.dock（stats 同排）、conversation.input.dock。
 */
window.__ModuleLoader__.load({
  id: 'dsh-locira',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-locira'
    const SLOT = 'conversation.composer.dock'
    const DETAIL_SLOT = 'conversation.input.dock'
    const STATUS_ID = 'locira.status'
    const DETAIL_ID = 'locira.detail'

    let open = false
    const subs = new Set()
    const setOpen = (v) => { open = v; for (const f of subs) f(v) }
    function useOpen() {
      const [v, setV] = React.useState(open)
      React.useEffect(() => { const f = (x) => setV(x); subs.add(f); return () => subs.delete(f) }, [])
      return v
    }

    function viewOf(props) {
      try { return props && typeof props.useProjection === 'function' ? props.useProjection('locira') : null } catch { return null }
    }

    function Chip(props) {
      const view = viewOf(props)
      const indexed = !!(view && view.indexed)
      const label = view && view.known === false ? '检测中' : indexed ? '已索引' + (view.files ? ' · ' + view.files + ' 文件' : '') : '未启用'
      return h('button', {
        type: 'button',
        title: 'Locira：点击查看' + (indexed ? '' : '（未启用）'),
        onClick: () => setOpen(!open),
        style: { background: 'transparent', border: 0, padding: '0 6px', cursor: 'pointer', font: 'inherit', color: 'inherit', opacity: 0.72 },
      }, 'locira · ' + label)
    }

    function Panel(props) {
      const view = viewOf(props)
      const isOpen = useOpen()
      const [copied, setCopied] = React.useState(false)
      if (!isOpen) return null
      const indexed = !!(view && view.indexed)
      const cmd = '/locira 初始化'
      const copy = () => {
        try {
          const p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(cmd) : Promise.reject(new Error('no clipboard'))
          p.then(() => setCopied(true)).catch(() => setCopied(false))
        } catch { setCopied(false) }
      }
      const text = indexed
        ? 'Locira 已启用：' + (view.root || '') + '（' + (view.files || 0) + ' 文件）。命令：/locira 状态｜检查｜刷新'
        : 'Locira 未启用：复制命令并在对话里发送，即可建立索引（只写 .locira/ 与 .dsh/skills/）'
      return h('div', {
        style: { borderTop: '1px solid rgba(127,127,127,.25)', padding: '6px 10px', fontSize: '12px', display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'center' },
      }, [
        h('span', { key: 't' }, text),
        indexed ? null : h('button', { key: 'b', type: 'button', onClick: copy }, copied ? '已复制' : '复制 /locira 初始化'),
      ])
    }

    function apply(ctx) {
      const slots = (ctx && ctx.slots) || (ctx && typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
      if (!slots || typeof slots.register !== 'function') return
      try {
        slots.register({ name: SLOT, id: STATUS_ID, order: 1, locale: NS }, Chip)
        slots.register({ name: DETAIL_SLOT, id: DETAIL_ID, order: 1, locale: NS }, Panel)
      } catch (error) {
        console.error('[' + NS + '] chip 注册失败：' + (error && error.message ? error.message : String(error)))
      }
    }

    exports.name = NS
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
