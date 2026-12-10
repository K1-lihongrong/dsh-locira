/**
 * dsh-locira 客户端半片：composer 底部状态行右侧一格 `locira · 未启用/已索引`。
 * 点击后在 composer 上方展开窄面板：未启用时「一键初始化」（经 client sessions 服务向当前会话发
 * 确定性指令，由 Agent 调宿主工具 locira_init），无法发消息时退化为复制命令。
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
    const panelStyle = {
      borderTop: '1px solid rgba(127,127,127,.25)',
      padding: '6px 10px',
      fontSize: '12px',
      display: 'flex',
      gap: '8px',
      alignItems: 'center',
      justifyContent: 'center',
    }

    let clientCtx = null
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

    /**
     * 客户端→宿主：通过 client sessions 服务向当前会话发确定性指令。
     * @returns 'sent' | 'unavailable' | 'failed'
     */
    function requestInit(ctx, sessionId) {
      try {
        const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
        const binding = sessions && typeof sessions.binding === 'function' && sessionId ? sessions.binding(sessionId) : null
        const face = binding && binding.session
        if (!face || typeof face.prompt !== 'function') return 'unavailable'
        const p = face.prompt([{ type: 'text', text: '请调用 locira_init 工具初始化本仓库的 Locira 索引，然后简要报告结果。' }], 'queue')
        if (p && typeof p.catch === 'function') p.catch(() => {})
        return 'sent'
      } catch {
        return 'failed'
      }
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
      const [state, setState] = React.useState('idle')
      if (!isOpen) return null
      const indexed = !!(view && view.indexed)
      const sessionId = props && props.sessionId
      const copy = () => {
        try {
          const p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText('/locira 初始化') : Promise.reject(new Error('no clipboard'))
          p.then(() => setState('copied')).catch(() => setState('copy-failed'))
        } catch { setState('copy-failed') }
      }
      const init = () => {
        const r = requestInit(clientCtx, sessionId)
        if (r === 'sent') { setState('sent'); return }
        copy()
      }
      const text = indexed
        ? 'Locira 已启用：' + (view.root || '') + '（' + (view.files || 0) + ' 文件）。命令：/locira 状态｜检查｜刷新'
        : state === 'sent' ? '已发起初始化，Agent 正在执行…'
        : 'Locira 未启用：一键初始化会调用 locira_init（只写 .locira/ 与 .dsh/skills/）'
      const btn = indexed ? null : state === 'sent'
        ? h('button', { key: 'b', type: 'button', disabled: true }, '初始化中…')
        : h('button', { key: 'b', type: 'button', onClick: init }, state === 'copied' ? '已复制命令' : state === 'copy-failed' ? '复制失败，请手动发送 /locira 初始化' : '一键初始化')
      return h('div', { style: panelStyle }, [h('span', { key: 't' }, text), btn])
    }

    function apply(ctx) {
      clientCtx = ctx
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
    exports.__test = { requestInit }
    return module.exports
  },
})
