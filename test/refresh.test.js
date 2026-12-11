import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../src/runtime/create.js'
import { initializeRepo, probeIndexSync } from '../src/runtime/init.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')

const runtime = createRuntime({
  defineTool: (o) => o,
  createUserMessage: (o) => ({ ...o, id: 'm-' + Math.random().toString(16).slice(2, 8) }),
})

function makeCtx(root, { inject } = {}) {
  const sections = []
  const tools = []
  const commands = []
  const listeners = {}
  const ctx = {
    systemPrompt: { section(o) { sections.push(o); return () => {} } },
    tools: { register(d) { tools.push(d); return () => {} } },
    commands: { register(d) { commands.push(d); return () => {} } },
    on(ev, fn) { (listeners[ev] ||= []).push(fn); return () => {} },
    get(name) {
      if (name === 'workingDirectory') return { get: () => root }
      return null
    },
  }
  if (inject) ctx.inject = inject
  return { ctx, sections, tools, commands, listeners }
}

async function indexedRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-refresh-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'export function alphaOne() { return 1 }\n')
  await initializeRepo({ root, indexDir: path.join(root, '.locira') })
  return root
}

const agentOf = (id = 's1') => ({ session: { id } })

async function preStep(r, id = 's1') {
  const payload = { step: 1, agent: agentOf(id) }
  for (const fn of r.listeners['agent/pre-step'] || []) await fn(payload, async () => ({ kind: 'accept' }))
}

/** 捕获投影定义，便于断言面板视图。 */
function captureProjection(r) {
  let def = null
  r.ctx.inject = (_names, cb) => cb({ sessionProjections: { register(d) { def = d; return Promise.resolve({}) } } })
  return () => def
}

test('/locira 刷新：真增量刷新，随后 find 能看到新文件', async () => {
  const root = await indexedRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const find = r.tools.find((t) => t.name === 'locira_find')
  const missing = await find.execute({ query: 'zzzNewSymbol' }, { agent: agentOf() })
  assert.ok(!missing.text.includes('src/zzz.js'), missing.text)

  fs.writeFileSync(path.join(root, 'src', 'zzz.js'), 'export function zzzNewSymbol() { return 1 }\n')
  const before = fs.statSync(path.join(root, '.locira', 'meta.json')).mtimeMs
  await new Promise((resolve) => setTimeout(resolve, 20))
  const out = await r.commands[0].handler({ rawInput: '刷新', agent: agentOf() })
  assert.equal(out.kind, 'success')
  assert.ok(out.text.includes('刷新完成'), out.text)
  assert.ok(fs.statSync(path.join(root, '.locira', 'meta.json')).mtimeMs > before, 'meta.json 应被重写')

  const hit = await find.execute({ query: 'zzzNewSymbol' }, { agent: agentOf() })
  assert.ok(hit.text.includes('src/zzz.js'), hit.text)
  fs.rmSync(root, { recursive: true, force: true })
})

test('/locira 刷新：未初始化给出可操作提示，且不写盘', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-uninit-'))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const out = await r.commands[0].handler({ rawInput: '刷新', agent: agentOf() })
  assert.ok(out.text.includes('未初始化'), out.text)
  assert.equal(fs.existsSync(path.join(root, '.locira')), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test('/locira 刷新：只读仓库拒绝写盘', async () => {
  const root = await indexedRepo()
  fs.mkdirSync(path.join(root, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(root, 'locira', 'config.json'), JSON.stringify({ mode: 'read-only' }))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const before = fs.statSync(path.join(root, '.locira', 'meta.json')).mtimeMs
  const out = await r.commands[0].handler({ rawInput: '刷新', agent: agentOf() })
  assert.ok(out.text.includes('只读'), out.text)
  assert.equal(fs.statSync(path.join(root, '.locira', 'meta.json')).mtimeMs, before)
  fs.rmSync(root, { recursive: true, force: true })
})

test('locira_refresh 工具：与命令同一条路径', async () => {
  const root = await indexedRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const tool = r.tools.find((t) => t.name === 'locira_refresh')
  assert.ok(tool, '缺少 locira_refresh 工具')
  const out = await tool.execute({}, { agent: agentOf() })
  assert.ok(out.text.includes('刷新完成'), out.text)
  fs.rmSync(root, { recursive: true, force: true })
})

test('只读仓库：/locira 初始化 与 locira_init 工具都拒绝写盘', async () => {
  const root = await indexedRepo()
  fs.mkdirSync(path.join(root, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(root, 'locira', 'config.json'), JSON.stringify({ mode: 'read-only' }))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const before = fs.statSync(path.join(root, '.locira', 'files.jsonl')).mtimeMs
  const out = await r.commands[0].handler({ rawInput: '初始化', agent: agentOf() })
  assert.ok(out.text.includes('只读'), out.text)
  const tool = r.tools.find((t) => t.name === 'locira_init')
  const toolOut = await tool.execute({}, { agent: agentOf() })
  assert.ok(toolOut.text.includes('只读'), toolOut.text)
  assert.equal(fs.statSync(path.join(root, '.locira', 'files.jsonl')).mtimeMs, before)
  fs.rmSync(root, { recursive: true, force: true })
})

test('变更即时生效：会话中批准规则后，下一次编辑立刻被拦（mtime 失效）', async () => {
  const root = await indexedRepo()
  const idx = path.join(root, '.locira')
  const rule = {
    id: 'inv_a_no_pay', kind: 'forbidden_dependency',
    from: ['src/a.js'], to: ['src/pay.js'],
    severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', exempt: [],
  }
  // 初始：只有一条 draft，守卫放行
  fs.writeFileSync(path.join(idx, 'invariants.json'), JSON.stringify({ version: 1, rules: [{ ...rule, status: 'draft', conf: 'I' }] }, null, 2))
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: idx, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = r.listeners['fs/edit-intent'][0]
  const target = { displayPath: path.join(root, 'src', 'a.js') }
  const exec = { agent: agentOf(), arguments: { file_path: 'src/a.js', new_string: "import './pay.js'" } }
  const allow = async () => undefined
  assert.equal(await handler(target, exec, allow), undefined, 'draft 规则不应拦')

  // 会话进行中：人类批准同一条规则（写盘）
  await new Promise((resolve) => setTimeout(resolve, 20))
  fs.writeFileSync(path.join(idx, 'invariants.json'), JSON.stringify({ version: 1, rules: [rule] }, null, 2))
  await assert.rejects(() => handler(target, exec, allow), /违反约束/)
  fs.rmSync(root, { recursive: true, force: true })
})

test('面板视图：首帧有 builtAt/stats；本会话计数从会话事件折叠（重启可重建）', async () => {
  const root = await indexedRepo()
  const r = makeCtx(root)
  const defOf = captureProjection(r)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const def = defOf()
  assert.ok(def, '缺少投影')

  for (const fn of r.listeners['session/created'] || []) fn({ id: 's1', header: { cwd: root } })
  let state = def.init({ id: 's1', cwd: root })
  const first = def.wire.view(state)
  assert.equal(first.known, true)
  assert.equal(first.indexed, true)
  assert.ok(first.files >= 1, String(first.files))
  assert.ok(first.builtAt > 0, 'builtAt 应有值')
  assert.equal(first.mode, 'write')
  assert.ok(first.stats && first.stats.modules >= 1, JSON.stringify(first.stats))
  assert.equal(typeof first.stats.rules.total, 'number')
  assert.equal(first.session.finds, 0)

  const events = [
    { type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'locira_find', arguments: '{"query":"a"}' } },
    { type: 'tool/result', time: 1001, data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'locira find: a\n- src/a.js:1-2  [function alphaOne]' }] } } },
  ]
  for (const event of events) state = def.apply(state, event)
  const afterFind = def.wire.view(state)
  assert.equal(afterFind.session.finds, 1)
  assert.ok(afterFind.session.tokens > 0, String(afterFind.session.tokens))

  const beforeInject = afterFind.session.tokens
  state = def.apply(state, {
    type: 'user/message', time: 1002,
    data: { content: [{ type: 'text', text: 'x'.repeat(350) }], source: { kind: 'locira', form: 'notice', summary: '本仓有仓库记忆' } },
  })
  assert.ok(def.wire.view(state).session.tokens > beforeInject, '注入消息要计入 token')

  state = def.apply(state, { type: 'tool/call', time: 1003, data: { callId: 'c2', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } })
  assert.equal(def.wire.view(state).session.edits, 1)
  state = def.apply(state, { type: 'command/run', time: 1004, data: { name: 'locira', args: ' 刷新' } })
  assert.equal(def.wire.view(state).session.edits, 0, '刷新后编辑计数归零')

  // 同一串事件从零重放，得到同一份计数（重启/恢复不丢数据）。
  let replay = def.init({ id: 's1', cwd: root })
  for (const event of [...events,
    { type: 'user/message', time: 1002, data: { content: [{ type: 'text', text: 'x'.repeat(350) }], source: { kind: 'locira', form: 'notice', summary: '本仓有仓库记忆' } } },
    { type: 'tool/call', time: 1003, data: { callId: 'c2', name: 'edit', arguments: JSON.stringify({ file_path: 'src/a.js' }) } },
    { type: 'command/run', time: 1004, data: { name: 'locira', args: ' 刷新' } }]) replay = def.apply(replay, event)
  const replayView = def.wire.view(replay)
  assert.equal(replayView.session.finds, 1)
  assert.equal(replayView.session.edits, 0)
  assert.equal(replayView.session.tokens, def.wire.view(state).session.tokens)
  fs.rmSync(root, { recursive: true, force: true })
})

test('LOCIRA_DISABLED=1 等价禁用：无 C1、无工具、投影报禁用', async () => {
  const root = await indexedRepo()
  const r = makeCtx(root)
  const defOf = captureProjection(r)
  const previous = process.env.LOCIRA_DISABLED
  process.env.LOCIRA_DISABLED = '1'
  try {
    runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
    assert.equal(r.sections.length, 0)
    assert.equal(r.tools.length, 0)
    const view = defOf().wire.view(defOf().init({ id: 's1', cwd: root }))
    assert.equal(view.enabled, false)
  } finally {
    if (previous === undefined) delete process.env.LOCIRA_DISABLED
    else process.env.LOCIRA_DISABLED = previous
    fs.rmSync(root, { recursive: true, force: true })
  }
})
