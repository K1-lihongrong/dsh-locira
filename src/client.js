/**
 * dsh-locira 客户端半片：composer 状态行右侧一格 `locira · 12 文件`。
 *
 * 风格与宿主原生统计格同源——同一个 `conversation.composer.dock` 行
 * （ui-chat StatsPills / ui-conversation ContextMeter）：
 * - chip 用同一套读数格样式：12px 三级文字、20px 行高、radius-sm、悬停底色；
 * - 点击展开的面板是**锚定在 chip 上方的菜单面板**（--dsw-specific-menu +
 *   elevation-prominent，CSS 锚点定位，视口不足时翻到下方），不再是 composer
 *   上方一条通栏白条；
 * - 图标/提示走宿主 primitives（`Tooltip`、`IconFlatListOutlineRegular`），
 *   缺哪个就降级渲染，不把宿主整崩。
 *
 * 数据来自宿主 `locira` 投影（known/root/indexed/files）。投影尚未上报时
 * chip 只说「locira」——不再永久显示「检测中」，也不会凭空让人初始化。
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
    const STATUS_ID = 'locira.status'

    /** 宿主模块表里的可选依赖：拿不到就降级，不抛给宿主。 */
    const optionalRequire = (name) => {
      try { return require(name) } catch { return null }
    }
    const ReactDOM = optionalRequire('react-dom')
    const primitives = optionalRequire('@deepseek-ai/dsh-client-ui-primitives') || {}
    /** Tooltip 缺失时退化为「什么都不加」的容器组件。 */
    const Tooltip = typeof primitives.Tooltip === 'function' ? primitives.Tooltip : (props) => props.children
    /** 索引/清单图标；宿主换图标集时降级为无图标。 */
    const IconIndex = primitives.IconFlatListOutlineRegular || null
    const useDismissOnOutsidePointer = typeof primitives.useDismissOnOutsidePointer === 'function'
      ? primitives.useDismissOnOutsidePointer
      : null

    /** 注入一次的样式表（用宿主的设计令牌，跟随主题明暗）。 */
    const CSS = [
      /* 与 ui-conversation 的 composer dock 同尺寸：字体比正文小 1px、20px 行高 */
      '.dsh-locira-anchor{display:inline-flex;min-width:0;max-width:100%;flex:0 1 auto;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}',
      '.dsh-locira-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;min-width:0;max-width:100%;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;cursor:pointer;overflow:hidden}',
      '.dsh-locira-pill svg{width:14px;height:14px;flex:none;display:block}',
      ".dsh-locira-pill[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
      '@media (hover:hover){.dsh-locira-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}',
      '.dsh-locira-label{flex:0 0 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.dsh-locira-target{flex:0 0 auto}',
      /* 读数先截断，「locira」标识不缩：窄窗口下宁可少一个数字，也不能只剩图标。 */
      '.dsh-locira-reading{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      ".dsh-locira-pill[data-stale]::before{content:'';width:6px;height:6px;border-radius:50%;background:#d98300;flex:none}",
      '.dsh-locira-detail-toggle{margin-top:12px;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;padding:0;cursor:pointer}',
      '.dsh-locira-detail-toggle:hover{color:var(--dsw-alias-label-primary)}',
      '.dsh-locira-target{color:var(--dsw-alias-label-tertiary);margin:0 6px}',
      /* 面板：与 stat-dialog / ContextMeter 同一张菜单表面与同一套锚点回退 */
      '.dsh-locira-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(300px,calc(100vw - 24px));max-width:min(440px,calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 12px - max(12px,var(--dsh-frame-overlay-top,12px)));overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:max(12px,anchor(left));right:12px;position-try-fallbacks:--dsh-locira-window,--dsh-locira-opposite,--dsh-locira-wide-opposite,--dsh-locira-tall,--dsh-locira-viewport;align-self:end;justify-self:start;height:fit-content;min-height:0;margin:0}',
      '.dsh-locira-title{display:flex;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}',
      '.dsh-locira-titleLabel{display:inline-flex;align-items:center;gap:6px;min-width:0}',
      '.dsh-locira-titleLabel svg{width:14px;height:14px;flex:none}',
      '.dsh-locira-titleValue{font-variant-numeric:tabular-nums}',
      '.dsh-locira-rule{margin-bottom:10px;border-top:.5px solid var(--dsw-alias-border-l2)}',
      '.dsh-locira-details{display:grid;grid-template-columns:minmax(56px,auto) minmax(0,1fr);gap:6px 16px;margin:0;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-locira-details dt,.dsh-locira-details dd{min-width:0;margin:0}',
      '.dsh-locira-details dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right}',
      '.dsh-locira-path{overflow-wrap:anywhere}',
      '.dsh-locira-hint{margin-top:12px;color:var(--dsw-alias-label-tertiary)}',
      '.dsh-locira-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}',
      '.dsh-locira-action{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:3px 10px;cursor:pointer}',
      '.dsh-locira-action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      ".dsh-locira-action[data-tone='primary']{border-color:transparent;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      '@position-try --dsh-locira-window{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:12px;right:12px;margin:0;align-self:safe end;justify-self:safe end}',
      '@position-try --dsh-locira-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;align-self:start}',
      '@position-try --dsh-locira-wide-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;left:12px;right:12px;align-self:start;justify-self:safe end}',
      '@position-try --dsh-locira-tall{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:12px;left:max(12px,anchor(left));right:12px;margin:0;align-self:safe start;justify-self:start}',
      '@position-try --dsh-locira-viewport{position-area:none;inset:max(12px,var(--dsh-frame-overlay-top,12px)) 12px 12px;margin:0;align-self:safe start;justify-self:safe end}',
    ].join('\n')

    // 测试环境可能没有 hooks 实现：给出与真实语义一致的兜底，保证组件不会崩。
    const useState = typeof React.useState === 'function' ? React.useState : (initial) => [initial, () => {}]
    const useEffect = typeof React.useEffect === 'function' ? React.useEffect : () => {}
    const useRef = typeof React.useRef === 'function' ? React.useRef : () => ({ current: null })
    const Fragment = React.Fragment || 'span'

    let clientCtx = null

    /** 读宿主 `locira` 投影；没有投影能力时返回 null。 */
    function viewOf(props) {
      try {
        return props && typeof props.useProjection === 'function' ? props.useProjection('locira') : null
      } catch {
        return null
      }
    }

    /** 千分位（文件数读起来比裸数字稳）。 */
    function groupDigits(value) {
      return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /** chip 里的文件数用紧凑写法（21.1k），精确值留给 tooltip 与面板标题。 */
    function formatFileCount(value) {
      const n = Math.round(Number(value) || 0)
      if (n < 1000) return groupDigits(n) + ' 文件'
      if (n < 1000000) return (Math.round(n / 100) / 10) + 'k 文件'
      return (Math.round(n / 100000) / 10) + 'M 文件'
    }

    /** chip 四态：indexed（已索引）/ empty（确认未初始化）/ disabled（插件被禁用）/ pending（本会话还没上报）。 */
    function stateOf(view) {
      if (!view || view.known !== true) return 'pending'
      if (view.enabled === false) return 'disabled'
      return view.indexed ? 'indexed' : 'empty'
    }

    /** 读数文本：与相邻统计格一样只放「值 + 单位」，不放句子；文件数用紧凑写法。 */
    function readingOf(view, state) {
      if (state === 'indexed') {
        const files = Number(view && view.files)
        return Number.isFinite(files) && files > 0 ? formatFileCount(files) : '已索引'
      }
      if (state === 'empty') return '未初始化'
      if (state === 'disabled') return '已禁用'
      return ''
    }

    /** 精确读数：tooltip 与面板标题用，不缩写。 */
    function exactReadingOf(view, state) {
      if (state === 'indexed') {
        const files = Number(view && view.files)
        return Number.isFinite(files) && files > 0 ? groupDigits(files) + ' 文件' : '已索引'
      }
      return readingOf(view, state)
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

    /**
     * 客户端→宿主：直接执行一条宿主斜杠命令（零模型调用，结果按命令节点渲染）。
     * @returns {Promise<'sent'|'unavailable'|'failed'>}
     */
    async function requestCommand(ctx, sessionId, line) {
      try {
        const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null
        const binding = sessions && typeof sessions.binding === 'function' && sessionId ? sessions.binding(sessionId) : null
        const face = binding && binding.session
        if (!face || typeof face.command !== 'function') return 'unavailable'
        const result = await face.command(line)
        return result && result.ok ? 'sent' : 'failed'
      } catch {
        return 'failed'
      }
    }

    /** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前（纯客户端计算，无时区）。 */
    function formatAgo(timestamp) {
      if (!timestamp) return ''
      const ms = Date.now() - Number(timestamp)
      if (!Number.isFinite(ms) || ms < 0) return ''
      const minutes = Math.floor(ms / 60000)
      if (minutes < 1) return '刚刚'
      if (minutes < 60) return minutes + ' 分钟前'
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return hours + ' 小时前'
      return Math.floor(hours / 24) + ' 天前'
    }

    /** token 读数的紧凑形式：<1000 原样，否则 1.2k。 */
    function formatTokenCount(value) {
      const n = Math.round(Number(value) || 0)
      if (n < 1000) return String(n)
      return (Math.round(n / 100) / 10) + 'k'
    }

    /** 字节读数：B/KB/MB。 */
    function formatBytes(value) {
      const n = Number(value) || 0
      if (n < 1024) return n + 'B'
      if (n < 1024 * 1024) return Math.round(n / 1024) + 'KB'
      return (Math.round((n / (1024 * 1024)) * 10) / 10) + 'MB'
    }

    /** 本会话读数（只报可测事实；完全没有用量时返回空串）。 */
    function sessionReading(view) {
      const counters = (view && view.session) || {}
      const finds = Number(counters.finds) || 0
      const tokens = Number(counters.tokens) || 0
      const guards = Number(counters.guards) || 0
      if (finds <= 0 && tokens <= 0) return ''
      const parts = []
      if (finds > 0) parts.push(finds + ' 次检索')
      else parts.push('还没检索过')
      if (tokens > 0) parts.push('注入 ' + formatTokenCount(tokens) + ' token')
      if (guards > 0) parts.push('拦截 ' + guards + ' 次')
      return parts.join(' · ')
    }

    /**
     * 「详情」里的静态指标行：[标签, 值, 悬浮说明]。
     * 这些都是宿主侧成本/约束指标，不是每次对话都会读进上下文的数据——tooltip 负责把口径说清。
     */
    function detailRowsOf(view, readonly) {
      const stats = view && view.stats
      const rows = []
      if (stats) {
        const perFile = Number(stats.perFileBytes) || 0
        const skeleton = Number(stats.skeletonPerFileBytes) || 0
        const targets = stats.targets || {}
        const perFileTarget = Math.round(((Number(targets.filesJsonlPerFileBytes) || 1536) / 1024) * 10) / 10
        const skeletonTarget = Number(targets.schemaFloorPerFileBytes) || 400
        rows.push(['规模', (Number(stats.modules) || 0) + ' 模块 · ' + groupDigits(Number(stats.symbols) || 0) + ' 符号'])
        rows.push(['索引', formatBytes(stats.indexBytes) + ' · ≈' + formatTokenCount(stats.estIndexTokens) + ' token',
          '全部索引产物（files + symbols + modules + meta）。这是磁盘成本，不是对话成本——单次检索仍只注入约 1KB。'])
        if (perFile > 0) {
          rows.push(['清单', perFile + 'B/文件 · 骨架 ' + skeleton + 'B',
            'files.jsonl 的每文件成本；骨架＝清空 doc/imports/声明后的行结构开销。目标 ≤' + perFileTarget + 'KB/文件、骨架 ≤' + skeletonTarget + 'B/文件。'])
        } else {
          rows.push(['清单', '旧索引未提供每文件口径', '重新跑一次 locira refresh（或 /locira 刷新）即可得到 per-file 指标。'])
        }
        rows.push(['语言', (stats.langs || []).join(' · ') || '—'])
        const rules = stats.rules || {}
        const rulesTotal = Number(rules.total) || 0
        const enforceable = Number(rules.enforceable) || 0
        const drafts = Number(rules.draft) || 0
        const guard = (view && view.guard) || { enabled: false, mode: 'warn' }
        const rulesValue = !guard.enabled
          ? (rulesTotal > 0 ? '未启用 · ' + rulesTotal + ' 条待用' : '未启用（可选）')
          : rulesTotal + ' 条 · 生效 ' + enforceable + (drafts > 0 ? ' · 待批准 ' + drafts : '') + ' · 模式 ' + guard.mode
        rows.push(['规则', rulesValue,
          '规则守护默认关闭（opt-in）：开启后只拦 approved+E 的规则，草稿不拦。查看：/locira 规则；批准（只能由人）：/locira 批准 <id>；开关：面板按钮或 /locira 开启规则｜关闭规则｜硬拦规则。'])
        if (Number(stats.generated) > 0) {
          rows.push(['生成物', Number(stats.generated) + ' 个文件（编辑前提醒）',
            '索引识别出的构建产物（dist/generated/vendor 目录，或带 @generated / DO NOT EDIT 头）。编辑它们时会提醒你改源头；只提醒，不拦编辑。'])
        }
        rows.push(['版本', stats.descriptorVersion || '—'])
      }
      rows.push(['仓库', view && view.root ? String(view.root) : '—'])
      rows.push(['模式', readonly ? '只读' : '可写'])
      return rows
    }

    /** chip 是否落后：本会话改过文件而索引还没重建。 */
    function staleOf(view, state) {
      return state === 'indexed' && Number((view && view.session && view.session.edits) || 0) > 0
    }

    /** 把样式表挂到 head：能走 ctx.effect 就交给插件生命周期回收。 */
    function installStyles(ctx) {
      if (typeof document === 'undefined') return
      const attach = () => {
        const el = document.createElement('style')
        el.setAttribute('data-plugin', NS)
        el.textContent = CSS
        document.head.append(el)
        return () => { el.remove() }
      }
      if (ctx && typeof ctx.effect === 'function') {
        try {
          ctx.effect(attach, NS + ': styles')
          return
        } catch {
          /* effect 不可用 → 直接挂，页面卸载时自然消失 */
        }
      }
      attach()
    }

    function Chip(props) {
      const view = viewOf(props)
      // 开合是本组件自己的视图状态：切会话时 dock 会重挂载 chip，面板跟着归零。
      const [isOpen, setOpen] = useState(false)
      const state = stateOf(view)
      const reading = readingOf(view, state)
      const stale = staleOf(view, state)
      const rootRef = useRef(null)
      const panelRef = useRef(null)
      const generatedId = typeof React.useId === 'function' ? React.useId() : 'chip'
      const anchorName = '--dsh-locira-' + String(generatedId).replace(/[^a-zA-Z0-9_-]/g, '')
      const exact = exactReadingOf(view, state)
      const base = state === 'pending' ? 'Locira：尚未同步' : 'Locira：' + exact
      const summary = stale ? base + '（本会话改过文件，索引落后）' : base

      // Esc 关闭（与宿主面板一致）；关闭后焦点留在 chip 上。
      useEffect(() => {
        if (!isOpen || typeof document === 'undefined') return undefined
        const onKeyDown = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('keydown', onKeyDown)
        return () => { document.removeEventListener('keydown', onKeyDown) }
      }, [isOpen])
      // 布局一变（窗口缩放、会话宽度调整、输入框长高）就收起：弹出面板是 absolute/fixed 覆盖层，
      // 继续开着会压到相邻的 composer 控件上。和原生菜单一样，宁可收起也不遮挡。
      useEffect(() => {
        if (!isOpen || typeof window === 'undefined') return undefined
        const close = () => setOpen(false)
        window.addEventListener('resize', close)
        window.addEventListener('orientationchange', close)
        return () => {
          window.removeEventListener('resize', close)
          window.removeEventListener('orientationchange', close)
        }
      }, [isOpen])
      // 有些布局变化不触发 window.resize（分栏拖动、dock 重排、chip 自己换行）：
      // 面板开着时低频比对锚点位置，锚点一移动就收起。
      useEffect(() => {
        if (!isOpen || typeof window === 'undefined' || typeof document === 'undefined') return undefined
        const anchor = rootRef.current
        if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return undefined
        const start = anchor.getBoundingClientRect()
        const timer = window.setInterval(() => {
          const now = anchor.getBoundingClientRect()
          if (Math.abs(now.left - start.left) > 1 || Math.abs(now.top - start.top) > 1 || Math.abs(now.width - start.width) > 1) {
            setOpen(false)
          }
        }, 150)
        return () => { window.clearInterval(timer) }
      }, [isOpen])
      if (useDismissOnOutsidePointer) useDismissOnOutsidePointer(rootRef, isOpen, setOpen, panelRef)

      return h('span', { ref: rootRef, className: 'dsh-locira-anchor', style: { anchorName } },
        h(Tooltip, { label: summary + '，点击查看', side: 'top', delayMs: 300, disabled: isOpen, portal: true },
          h('button', {
            type: 'button',
            className: 'dsh-locira-pill',
            'data-locira-state': state,
            'data-stale': stale ? 'true' : undefined,
            'aria-label': summary + '，点击查看',
            'aria-haspopup': 'dialog',
            'aria-expanded': isOpen ? 'true' : 'false',
            onClick: () => setOpen(!isOpen),
          },
            IconIndex ? h(IconIndex, { size: 14, 'aria-hidden': true }) : null,
            h('span', { className: 'dsh-locira-label' }, 'locira'),
            reading
              ? h(Fragment, null,
                  h('span', { className: 'dsh-locira-target', 'aria-hidden': 'true' }, '·'),
                  h('span', { className: 'dsh-locira-reading', title: exact }, reading))
              : null,
          ),
        ),
        isOpen ? h(Panel, { view, state, reading, anchorName, sessionId: props.sessionId, panelRef }) : null,
      )
    }

    function Panel(props) {
      const { view, state, reading, anchorName, sessionId, panelRef } = props
      const [feedback, setFeedback] = useState('')
      const [busy, setBusy] = useState('')
      const [detailsOpen, setDetailsOpen] = useState(false)
      const counters = (view && view.session) || {}
      const edits = Number(counters.edits) || 0
      const stale = staleOf(view, state)
      const readonly = !!(view && view.mode === 'read-only')
      const guard = (view && view.guard) || { enabled: false, mode: 'warn' }
      const ruleStats = (view && view.stats && view.stats.rules) || {}
      const enforceableRules = Number(ruleStats.enforceable) || 0
      const copy = (command, done) => {
        try {
          const p = typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText
            ? navigator.clipboard.writeText(command)
            : Promise.reject(new Error('no clipboard'))
          p.then(() => setFeedback(done)).catch(() => setFeedback('复制失败，请手动发送 ' + command))
        } catch {
          setFeedback('复制失败，请手动发送 ' + command)
        }
      }
      /** 面板动作：先走宿主命令（零模型调用）；旧宿主降级为 prompt / 复制命令。 */
      const run = async (line, label, fallbackToPrompt) => {
        if (busy) return
        setBusy(label)
        setFeedback('')
        let result = await requestCommand(clientCtx, sessionId, line)
        if (result === 'unavailable' && fallbackToPrompt) result = requestInit(clientCtx, sessionId)
        setBusy('')
        if (result === 'sent') {
          setFeedback('已执行，完成后面板自动更新')
          return
        }
        copy(line, '已复制命令（发到输入框即可执行）')
      }
      const init = () => run('/locira 初始化', '初始化中…', true)
      const refresh = () => run('/locira 刷新', '刷新中…', false)
      // 启动时客户端可能先拿到旧的投影基线（插件晚一步注册）：跑一次只读命令就能
      // 提交会话事件，投影随之把数据推过来。只在「尚未同步」时提供。
      const sync = () => run('/locira 状态', '同步中…', false)

      const statusText = state === 'indexed'
        ? '已索引' + (view && view.builtAt ? ' · 构建于 ' + formatAgo(view.builtAt) : '')
        : state === 'empty' ? '未初始化'
          : state === 'disabled' ? '已禁用'
            : '尚未同步'
      const sessionText = state === 'disabled'
        ? ''
        : (sessionReading(view) || ((state === 'indexed' || state === 'empty') ? '本会话还没用上' : ''))
      const rows = [['状态', statusText]]
      if (sessionText) rows.push(['本会话', sessionText])

      const actions = []
      if (state === 'pending') actions.push(h('button', { key: 'sync', type: 'button', className: 'dsh-locira-action', disabled: !!busy, onClick: sync }, busy || '同步'))
      // 规则守护是 opt-in：一键开启/升级为硬拦（写入仓库 locira/config.json，团队共享、可审计）。
      const enableRules = () => run('/locira 开启规则', '启用中…', false)
      const hardenRules = () => run('/locira 硬拦规则', '切换中…', false)
      if (state === 'indexed' && !readonly) {
        if (!guard.enabled) {
          actions.push(h('button', { key: 'rules-on', type: 'button', className: 'dsh-locira-action', disabled: !!busy, onClick: enableRules }, busy || '启用规则守护'))
        } else if (guard.mode !== 'deny' && enforceableRules > 0) {
          actions.push(h('button', { key: 'rules-hard', type: 'button', className: 'dsh-locira-action', disabled: !!busy, onClick: hardenRules }, busy || '改为硬拦'))
        }
      }
      if (!readonly) {
        if (state === 'empty') {
          actions.push(h('button', { key: 'init', type: 'button', className: 'dsh-locira-action', 'data-tone': 'primary', disabled: !!busy, onClick: init }, busy || '初始化'))
          actions.push(h('button', { key: 'copy', type: 'button', className: 'dsh-locira-action', disabled: !!busy, onClick: () => copy('/locira 初始化', '已复制命令') }, '复制命令'))
        } else if (stale) {
          actions.push(h('button', { key: 'refresh', type: 'button', className: 'dsh-locira-action', 'data-tone': 'primary', disabled: !!busy, onClick: refresh }, busy || '立即刷新'))
        }
      }

      const hint = feedback || (readonly
        ? '仓库为只读模式：不会写盘；刷新请用终端 locira refresh'
        : state === 'empty' ? '初始化只写 .locira/ 与 .dsh/skills/'
          : stale ? '本会话改过 ' + edits + ' 个文件，索引未刷新'
            : state === 'disabled' ? '在设置页重新打开「启用」后重启 DSH 生效'
              : state === 'pending' ? '插件已加载，等待首次会话数据同步'
                : '')

      const detailRows = detailRowsOf(view, readonly)

      const titleValue = state === 'indexed' ? exactReadingOf(view, state) : state === 'empty' ? '未初始化' : state === 'disabled' ? '已禁用' : '—'
      const panel = h('div', {
        ref: panelRef,
        className: 'dsh-locira-panel',
        role: 'dialog',
        'aria-label': 'Locira 仓库记忆',
        style: { positionAnchor: anchorName },
      },
        h('div', { className: 'dsh-locira-title' },
          h('span', { className: 'dsh-locira-titleLabel' },
            IconIndex ? h(IconIndex, { size: 14, 'aria-hidden': true }) : null,
            'Locira 仓库记忆'),
          h('span', { className: 'dsh-locira-titleValue' }, titleValue),
        ),
        h('div', { className: 'dsh-locira-rule' }),
        h('dl', { className: 'dsh-locira-details' },
          rows.flatMap(([label, value]) => [
            h('dt', { key: 'dt-' + label }, label),
            h('dd', { key: 'dd-' + label }, value),
          ]),
        ),
        hint ? h('div', { className: 'dsh-locira-hint' }, hint) : null,
        actions.length ? h('div', { className: 'dsh-locira-actions' }, actions) : null,
        h('button', {
          type: 'button',
          className: 'dsh-locira-detail-toggle',
          'aria-expanded': detailsOpen ? 'true' : 'false',
          onClick: () => setDetailsOpen(!detailsOpen),
        }, detailsOpen ? '收起详情' : '详情'),
        detailsOpen ? h('dl', { className: 'dsh-locira-details' },
          detailRows.flatMap(([label, value, note]) => [
            h('dt', { key: 'dt-' + label, title: note }, label),
            h('dd', { key: 'dd-' + label, title: note, className: label === '仓库' ? 'dsh-locira-path' : undefined }, value),
          ]),
        ) : null,
      )
      // 面板 portal 到 body：composer 卡片会裁剪 fixed 子元素（宿主注释同一原因）。
      return ReactDOM && typeof document !== 'undefined' ? ReactDOM.createPortal(panel, document.body) : panel
    }

    function apply(ctx) {
      clientCtx = ctx
      const slots = (ctx && ctx.slots) || (ctx && typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
      if (!slots || typeof slots.register !== 'function') return
      installStyles(ctx)
      const register = () => slots.register({ name: SLOT, id: STATUS_ID, order: 10 }, Chip)
      try {
        // 宿主 slot 可能晚于本插件声明：inject 会在声明生命周期内回调。
        if (typeof slots.inject === 'function') slots.inject(SLOT, register)
        else register()
      } catch (error) {
        console.error('[' + NS + '] chip 注册失败：' + (error && error.message ? error.message : String(error)))
      }
    }

    exports.name = NS
    exports.inject = ['slots']
    exports.apply = apply
    exports.__test = { requestInit, requestCommand, stateOf, readingOf, exactReadingOf, staleOf, sessionReading, detailRowsOf, formatAgo, formatFileCount, Chip, Panel }
    return module.exports
  },
})
