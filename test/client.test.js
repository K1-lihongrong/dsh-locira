import test from 'node:test'
import assert from 'node:assert/strict'

let captured = null
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } } }
await import('../src/client.js')

const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useId: () => ':r7:',
  Fragment: 'fragment',
}

const mod = captured.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected ' + name)
})

/** 深度收集一棵假 React 树里的字符串（用于断言可见文案）。 */
function texts(node) {
  if (node === null || node === undefined || node === false) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(texts)
  return (node.children || []).flatMap(texts)
}

/** 深度查找满足条件的元素。 */
function find(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate)
      if (hit) return hit
    }
    return null
  }
  if (predicate(node)) return node
  return find(node.children || [], predicate)
}

function buttons(node) {
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (n.type === 'button') out.push(n)
    walk(n.children || [])
  }
  walk(node)
  return out
}

function makeCtx(calls = []) {
  const ctx = {
    slots: { register() { return () => {} } },
    get(name) {
      if (name !== 'sessions') return undefined
      return {
        binding(id) {
          return {
            session: {
              sessionId: id,
              command(line) { calls.push({ line }); return Promise.resolve({ ok: true }) },
              prompt(parts, mode) { calls.push({ prompt: parts[0].text, mode }); return Promise.resolve({ ok: true }) },
            },
          }
        },
      }
    },
  }
  return ctx
}

const VIEW_BASE = {
  known: true,
  enabled: true,
  root: 'E:/repo',
  indexed: true,
  files: 21085,
  builtAt: Date.now() - 3 * 3600 * 1000,
  mode: 'write',
  stats: {
    modules: 490, symbols: 86361, indexBytes: 47379176, estIndexTokens: 13536907, generated: 2,
    perFileBytes: 593, skeletonPerFileBytes: 393, targets: { filesJsonlPerFileBytes: 1536, schemaFloorPerFileBytes: 400 },
    langs: ['ts 7557', 'md 5765', 'json 4453'],
    rules: { total: 1, draft: 1, approved: 0, enforceable: 0 }, descriptorVersion: '5.0.0+abc',
  },
  session: { finds: 3, tokens: 412, guards: 0, edits: 0, refreshedAt: 0 },
  guard: { enabled: false, mode: 'warn' },
}

test('client 半片：只在 composer dock 注册一格（面板为锚定弹出）', () => {
  assert.ok(captured && captured.id === 'dsh-locira')
  assert.equal(mod.name, 'dsh-locira')
  assert.deepEqual(mod.inject, ['slots'])
  const entries = []
  mod.apply({ slots: { register(o) { entries.push(o); return () => {} } } })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, 'conversation.composer.dock')
  assert.equal(entries[0].id, 'locira.status')
  assert.ok(entries[0].order > 1)
})

test('client 有 slots.inject 时走宿主生命周期的注册通道', () => {
  const seen = []
  mod.apply({
    slots: {
      inject(name, callback) { seen.push(name); callback() },
      register(o) { seen.push(o.id); return () => {} },
    },
  })
  assert.deepEqual(seen, ['conversation.composer.dock', 'locira.status'])
})

test('client chip：四态读数 + 落后黄点', () => {
  const chipOf = (view) => mod.__test.Chip({ useProjection: () => view, sessionId: 's-1' })
  const pillOf = (node) => find(node, (n) => n.props && n.props.className === 'dsh-locira-pill')

  const indexed = chipOf(VIEW_BASE)
  assert.equal(pillOf(indexed).props['data-locira-state'], 'indexed')
  // chip 用紧凑写法，精确值在 tooltip；面板标题仍是精确值。
  assert.ok(texts(indexed).includes('21.1k 文件'), texts(indexed).join('|'))
  const pill = pillOf(indexed)
  assert.match(pill.props['aria-label'], /21,085 文件/)

  const empty = chipOf({ ...VIEW_BASE, indexed: false, files: 0, stats: null })
  assert.equal(pillOf(empty).props['data-locira-state'], 'empty')
  assert.ok(texts(empty).includes('未初始化'))

  const pending = chipOf(null)
  assert.equal(pillOf(pending).props['data-locira-state'], 'pending')
  assert.equal(texts(pending).join(''), 'locira')

  const disabled = chipOf({ ...VIEW_BASE, enabled: false, indexed: false, files: 0, stats: null })
  assert.equal(pillOf(disabled).props['data-locira-state'], 'disabled')
  assert.ok(texts(disabled).includes('已禁用'), texts(disabled).join('|'))

  // 本会话改过文件而索引没重建：chip 挂黄点，但读数不变。
  const stale = chipOf({ ...VIEW_BASE, session: { ...VIEW_BASE.session, edits: 5 } })
  assert.equal(pillOf(stale).props['data-stale'], 'true')
  assert.equal(pillOf(indexed).props['data-stale'], undefined)
})

test('client 详情：预算与规则用可读口径，tooltip 说清含义', () => {
  const rows = mod.__test.detailRowsOf(VIEW_BASE, false)
  const byLabel = new Map(rows.map(([label, value, note]) => [label, { value, note }]))
  assert.equal(byLabel.get('清单').value, '593B/文件 · 骨架 393B')
  assert.match(byLabel.get('清单').note, /目标 ≤1\.5KB\/文件/)
  assert.ok(!rows.some(([label]) => label === '预算'), '面板不显示比例型预算行')
  // 默认 opt-in 关闭：规则存在但守护未启用
  assert.equal(byLabel.get('规则').value, '未启用 · 1 条待用')
  assert.match(byLabel.get('规则').note, /opt-in/)
  // 启用后显示生效/待批准与模式
  const onRows = mod.__test.detailRowsOf({ ...VIEW_BASE, guard: { enabled: true, mode: 'warn' } }, false)
  const onByLabel = new Map(onRows.map(([label, value]) => [label, value]))
  assert.match(onByLabel.get('规则'), /1 条 · 生效 0 · 待批准 1 · 模式 warn/)
  assert.equal(byLabel.get('生成物').value, '2 个文件（编辑前提醒）')
  assert.match(byLabel.get('生成物').note, /只提醒，不拦编辑/)
  assert.equal(byLabel.get('仓库').value, 'E:/repo')
  assert.equal(byLabel.get('模式').value, '可写')

  const readonlyRows = mod.__test.detailRowsOf({ ...VIEW_BASE, mode: 'read-only' }, true)
  assert.equal(readonlyRows.find(([label]) => label === '模式')[1], '只读')
  // 没有 stats 时只留仓库/模式，不造假数据。
  const bare = mod.__test.detailRowsOf({ ...VIEW_BASE, stats: null }, false)
  assert.deepEqual(bare.map(([label]) => label), ['仓库', '模式'])
})

test('client chip：锚点名字挂在 chip 上，样式类名带前缀', () => {
  const chip = mod.__test.Chip({ useProjection: () => null, sessionId: 's-1' })
  assert.equal(chip.props.className, 'dsh-locira-anchor')
  assert.match(chip.props.style.anchorName, /^--dsh-locira-[A-Za-z0-9_-]+$/)
})

test('client 面板：三问布局 + 详情折叠（正常状态不给动作）', () => {
  const panel = mod.__test.Panel({
    view: VIEW_BASE, state: 'indexed', reading: '21,085 文件',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  assert.equal(panel.props.className, 'dsh-locira-panel')
  assert.deepEqual(panel.props.style, { positionAnchor: '--dsh-locira-r7' })
  const all = texts(panel).join('|')
  assert.ok(all.includes('已索引'), all)
  assert.ok(all.includes('构建于'), all) // 相对时间
  assert.ok(all.includes('本会话'), all)
  assert.ok(all.includes('3 次检索'), all)
  assert.ok(all.includes('21,085 文件'), all)
  // 正常状态：opt-in 规则守护的开启按钮 + 详情开关（没有写索引动作）。
  assert.deepEqual(buttons(panel).map((b) => texts(b).join('')), ['启用规则守护', '详情'])
  // 详情默认收起：静态指标不占版面。
  assert.ok(!all.includes('规模'), all)
})

test('client 面板：规则守护一键开启/升级硬拦，都走零模型命令', async () => {
  const calls = []
  mod.apply(makeCtx(calls))
  const off = mod.__test.Panel({
    view: VIEW_BASE, state: 'indexed', reading: '21,085 文件',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  const enable = buttons(off).find((b) => texts(b).join('') === '启用规则守护')
  assert.ok(enable)
  await enable.props.onClick()
  assert.deepEqual(calls.map((c) => c.line), ['/locira 开启规则'])

  const on = mod.__test.Panel({
    view: { ...VIEW_BASE, guard: { enabled: true, mode: 'warn' }, stats: { ...VIEW_BASE.stats, rules: { total: 1, draft: 0, approved: 1, enforceable: 1 } } },
    state: 'indexed', reading: '21,085 文件',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  const harden = buttons(on).find((b) => texts(b).join('') === '改为硬拦')
  assert.ok(harden)
  await harden.props.onClick()
  assert.deepEqual(calls.map((c) => c.line), ['/locira 开启规则', '/locira 硬拦规则'])
})

test('client 面板：落后时给「立即刷新」，点击走宿主命令（零模型调用）', async () => {
  const calls = []
  mod.apply(makeCtx(calls))
  const panel = mod.__test.Panel({
    view: { ...VIEW_BASE, session: { ...VIEW_BASE.session, edits: 5 } },
    state: 'indexed', reading: '21,085 文件',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  const all = texts(panel).join('|')
  assert.ok(all.includes('改过 5 个文件'), all)
  const refresh = buttons(panel).find((b) => texts(b).join('') === '立即刷新')
  assert.ok(refresh, '缺少立即刷新按钮')
  await refresh.props.onClick()
  assert.deepEqual(calls.map((c) => c.line), ['/locira 刷新'])
})

test('client 面板：未初始化给「初始化」+复制，点击走宿主命令', async () => {
  const calls = []
  mod.apply(makeCtx(calls))
  const panel = mod.__test.Panel({
    view: { ...VIEW_BASE, indexed: false, files: 0, stats: null, session: { finds: 0, tokens: 0, guards: 0, edits: 0, refreshedAt: 0 } },
    state: 'empty', reading: '未初始化',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  assert.deepEqual(buttons(panel).map((b) => texts(b).join('')), ['初始化', '复制命令', '详情'])
  await buttons(panel)[0].props.onClick()
  assert.deepEqual(calls.map((c) => c.line), ['/locira 初始化'])
})

test('client 面板：尚未同步时给「同步」，点击走只读命令（零模型调用）', async () => {
  const calls = []
  mod.apply(makeCtx(calls))
  const panel = mod.__test.Panel({
    view: null, state: 'pending', reading: '',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  const all = texts(panel).join('|')
  assert.ok(all.includes('尚未同步'), all)
  assert.ok(all.includes('等待首次会话数据同步'), all)
  const sync = buttons(panel).find((b) => texts(b).join('') === '同步')
  assert.ok(sync, '缺少同步按钮')
  await sync.props.onClick()
  assert.deepEqual(calls.map((c) => c.line), ['/locira 状态'])
})

test('client 面板：只读仓库不给写动作，并说明原因', () => {
  const panel = mod.__test.Panel({
    view: { ...VIEW_BASE, mode: 'read-only', session: { ...VIEW_BASE.session, edits: 5 } },
    state: 'indexed', reading: '21,085 文件',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  assert.deepEqual(buttons(panel).map((b) => texts(b).join('')), ['详情'])
  assert.ok(texts(panel).join('|').includes('只读'), texts(panel).join('|'))
})

test('client 面板：禁用时无动作，只说明去哪里重新打开', () => {
  const panel = mod.__test.Panel({
    view: { ...VIEW_BASE, enabled: false, indexed: false, files: 0, stats: null },
    state: 'disabled', reading: '已禁用',
    anchorName: '--dsh-locira-r7', sessionId: 's-1', panelRef: { current: null },
  })
  assert.deepEqual(buttons(panel).map((b) => texts(b).join('')), ['详情'])
  assert.ok(texts(panel).join('|').includes('重新打开「启用」'), texts(panel).join('|'))
})

test('client 命令通道：有 command 走 command，没有则 unavailable', async () => {
  const calls = []
  const ctx = makeCtx(calls)
  assert.equal(await mod.__test.requestCommand(ctx, 's-1', '/locira 刷新'), 'sent')
  assert.deepEqual(calls.map((c) => c.line), ['/locira 刷新'])
  assert.equal(await mod.__test.requestCommand({ get() { return undefined } }, 's', '/locira 刷新'), 'unavailable')
})

test('client 读数助手：相对时间 / 会话读数 / 落后判定', () => {
  const now = Date.now()
  assert.equal(mod.__test.formatAgo(now - 30 * 1000), '刚刚')
  assert.equal(mod.__test.formatAgo(now - 5 * 60 * 1000), '5 分钟前')
  assert.equal(mod.__test.formatAgo(now - 3 * 3600 * 1000), '3 小时前')
  assert.equal(mod.__test.formatAgo(0), '')
  assert.equal(mod.__test.sessionReading({ session: { finds: 0 } }), '')
  assert.equal(mod.__test.sessionReading({ session: { finds: 0, tokens: 63 } }), '还没检索过 · 注入 63 token')
  assert.equal(mod.__test.sessionReading({ session: { finds: 3, tokens: 412 } }), '3 次检索 · 注入 412 token')
  assert.equal(mod.__test.sessionReading({ session: { finds: 1, tokens: 1200, guards: 2 } }), '1 次检索 · 注入 1.2k token · 拦截 2 次')
  assert.equal(mod.__test.staleOf({ session: { edits: 2 } }, 'indexed'), true)
  assert.equal(mod.__test.staleOf({ session: { edits: 0 } }, 'indexed'), false)
})

test('client 旧宿主兜底：一键初始化仍可经 session.prompt 发出', async () => {
  const calls = []
  const ctx = {
    slots: { register() { return () => {} } },
    get(name) {
      if (name !== 'sessions') return undefined
      return { binding(id) { return { session: { sessionId: id, prompt(parts, mode) { calls.push({ text: parts[0].text, mode }); return Promise.resolve({ ok: true }) } } } } }
    },
  }
  mod.apply(ctx)
  assert.equal(mod.__test.requestInit(ctx, 'sess-1'), 'sent')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'queue')
  assert.match(calls[0].text, /locira_init/)
  assert.equal(mod.__test.requestInit({ get() { return undefined } }, 's'), 'unavailable')
})
