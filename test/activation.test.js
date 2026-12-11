import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRuntime, C1_TEXT } from '../src/runtime/create.js'
import { UNINIT_HINT, NUDGE_TEXT, initializeRepo, probeIndexSync } from '../src/runtime/init.js'

const defineTool = (o) => o
const createUserMessage = (o) => ({ ...o, id: 'msg-' + Math.random().toString(16).slice(2, 8) })
const runtime = createRuntime({ defineTool, createUserMessage })

function makeCtx(root) {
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
  return { ctx, sections, tools, commands, listeners }
}

function tmpRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-act-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'export function login() { return 1 }\n')
  fs.writeFileSync(path.join(root, 'src', 'b.js'), 'export function logout() { return 2 }\n')
  return root
}

test('C1 是中性文案：不再断言本仓已有索引', () => {
  assert.ok(!C1_TEXT.includes('本仓有仓库记忆'))
  assert.ok(C1_TEXT.includes('若') || C1_TEXT.includes('若有'))
  assert.equal(/\d/.test(C1_TEXT), false)
})

test('未初始化仓库：pre-step 只发一次可操作引导，且不写索引', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const payload = { step: 1, agent: { session: {} } }
  const accept = async () => ({ kind: 'accept' })
  let texts = []
  let sources = []
  for (const fn of r.listeners['agent/pre-step'] || []) {
    const d = await fn(payload, accept)
    for (const m of d?.messages || []) {
      texts.push(m.content[0].text)
      sources.push(m.source)
    }
  }
  assert.equal(texts.filter((t) => t === NUDGE_TEXT).length, 1)
  // 聊天按 source.kind 分类：只有 'user' 才是用户气泡，其余渲染成一行折叠的「上下文注入」。
  // 引导用 source.kind='locira' → 不再把一坨提醒顶到用户眼前（v0.36.1 反馈）。
  for (const source of sources) {
    assert.notEqual(source.kind, 'user', '注入的上下文不能用 user 来源，否则会变成用户气泡')
    assert.equal(source.kind, 'locira')
    assert.equal(source.form, 'notice')
    assert.ok(typeof source.summary === 'string' && source.summary.length > 0)
  }
  assert.ok(texts.some((t) => t.includes('ask_user_question')))
  // 第二次 pre-step 不再提示
  texts = []
  for (const fn of r.listeners['agent/pre-step'] || []) {
    const d = await fn(payload, accept)
    for (const m of d?.messages || []) texts.push(m.content[0].text)
  }
  assert.equal(texts.filter((t) => t === NUDGE_TEXT).length, 0)
  assert.equal(fs.existsSync(path.join(root, '.locira')), false, '引导不应自动初始化')
  fs.rmSync(root, { recursive: true, force: true })
})

test('L1 引导可完全关闭：inject.nudgeOncePerSession=false', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool', inject: { nudgeOncePerSession: false } })
  const payload = { step: 1, agent: { session: { id: 's' } } }
  const texts = []
  for (const fn of r.listeners['agent/pre-step'] || []) {
    const d = await fn(payload, async () => ({ kind: 'accept' }))
    for (const m of d?.messages || []) texts.push(m.content[0].text)
  }
  assert.equal(texts.filter((t) => t === NUDGE_TEXT).length, 0)
  fs.rmSync(root, { recursive: true, force: true })
})

test('未初始化时工具返回可操作提示', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const find = r.tools.find((t) => t.name === 'locira_find')
  const status = r.tools.find((t) => t.name === 'locira_status')
  const agent = { session: {} }
  const f = await find.execute({ query: 'a' }, { agent })
  assert.equal(f.text, UNINIT_HINT)
  const s = await status.execute({}, { agent })
  assert.ok(s.text.includes('未初始化'))
  assert.ok(s.text.includes('/locira 初始化'))
  fs.rmSync(root, { recursive: true, force: true })
})

test('/locira 初始化 建索引，之后状态与检索可用', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const agent = { session: {} }
  const handler = r.commands[0].handler
  const out = await handler({ rawInput: '初始化', agent })
  assert.equal(out.kind, 'success')
  assert.ok(out.text.includes('初始化完成'))
  assert.ok(fs.existsSync(path.join(root, '.locira', 'files.jsonl')))
  assert.ok(fs.existsSync(path.join(root, '.locira', 'invariants.json')))
  const st = await handler({ rawInput: '状态', agent })
  assert.ok(st.text.includes('个文件'), st.text)
  const find = r.tools.find((t) => t.name === 'locira_find')
  const res = await find.execute({ query: 'login' }, { agent })
  assert.ok(res.text.includes('src/a.js'), res.text)
  fs.rmSync(root, { recursive: true, force: true })
})

/** 装好投影的 ctx；register 返回 Promise（真宿主契约）。 */
function projectionHarness(root) {
  const r = makeCtx(root)
  let def = null
  r.ctx.inject = (_names, cb) => cb({ sessionProjections: { register(d) { def = d; return Promise.resolve({}) } } })
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  return { r, definition: () => def }
}

/** 跑一遍所有 pre-step 监听器（L1 引导里会刷新 chip 数据）。 */
async function firePreStep(r, sessionId) {
  const payload = { step: 1, agent: { session: { id: sessionId } } }
  for (const fn of r.listeners['agent/pre-step'] || []) await fn(payload, async () => ({ kind: 'accept' }))
}

test('L2：投影会话标识读 SessionHeader.id（v0.36.0 读 sessionId 导致永远「检测中」）', async () => {
  const root = tmpRepo()
  const { definition } = projectionHarness(root)
  const def = definition()
  assert.ok(def, 'projection registered')
  assert.equal(def.key, 'locira')
  assert.equal(def.stateVersion, 4)
  assert.equal(def.wire.summary, false, '装饰性读数不进 Session 摘要')
  // 真实 header 的字段是 id；旧代码读 header.sessionId → 恒为空串 → known 永远 false。
  assert.equal(def.init({ id: 'session-7', cwd: root }).sessionId, 'session-7')
  assert.equal(def.init({ sessionId: 'legacy-fake' }).sessionId, '')
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：恢复的旧会话不发 session/created，view 也能用 cwd 现场探测（不再永远「检测中」）', async () => {
  const root = tmpRepo()
  const { definition } = projectionHarness(root)
  const def = definition()
  const state = def.init({ id: 'session-7', cwd: root })
  const view = def.wire.view(state)
  assert.equal(view.known, true, '打开旧会话首帧就应该有答案')
  assert.equal(view.indexed, false)
  assert.equal(view.root, path.resolve(root))
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：每个提交事件推进 rev，但值没变时 view 返回同一引用（不重复发布）', async () => {
  const root = tmpRepo()
  const { definition } = projectionHarness(root)
  const def = definition()
  const s0 = def.init({ id: 'session-7', cwd: root })
  const v0 = def.wire.view(s0) // 首次 view 现场探测并缓存
  assert.equal(v0.known, true)
  const s1 = def.apply(s0, { type: 'user/message' })
  assert.notEqual(s1, s0, '事件必须让 view 有机会重新求值')
  assert.equal(s1.rev, 1)
  assert.equal(def.wire.view(s1), v0, '无变化时 view 必须复用引用，registry 的 Object.is 才会抑制发布')
  assert.equal(def.wire.view(def.apply(s1, { type: 'assistant/message' })), v0)
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：插件禁用时 chip 说「已禁用」，也不再挂首帧探测', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  let def = null
  r.ctx.inject = (_names, cb) => cb({ sessionProjections: { register(d) { def = d; return Promise.resolve({}) } } })
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool', enabled: false })
  assert.ok(def, '禁用也要注册投影，否则 chip 无法区分「已禁用」和「还没上报」')
  const view = def.wire.view(def.init({ id: 'session-7', cwd: root }))
  assert.equal(view.known, true)
  assert.equal(view.enabled, false)
  assert.equal(view.indexed, false)
  assert.equal(view.files, 0)
  assert.equal(view.builtAt, 0)
  assert.deepEqual(view.session, { finds: 0, tokens: 0, guards: 0, edits: 0, refreshedAt: 0 })
  assert.equal((r.listeners['session/created'] || []).length, 0, '禁用时不该再探测/刷新')
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：session/disposed 清理 chip 数据（不泄漏）', async () => {
  const root = tmpRepo()
  const { r, definition } = projectionHarness(root)
  const def = definition()
  for (const fn of r.listeners['session/created'] || []) fn({ id: 'session-7', header: { cwd: root } })
  const state = def.init({ id: 'session-7', cwd: root })
  assert.equal(def.wire.view(state).known, true)
  for (const fn of r.listeners['session/disposed'] || []) fn({ id: 'session-7' })
  // 旁路表清空；view 仍能用 init 的 cwd 现场重算（不泄漏旧计数）。
  assert.equal(def.wire.view(state).session.finds, 0)
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：session/created 同步探测，首帧就有索引状态', async () => {
  const root = tmpRepo()
  const { r, definition } = projectionHarness(root)
  const def = definition()
  const onCreated = r.listeners['session/created'] || []
  assert.equal(onCreated.length, 1, '必须挂 session/created 同步探测')
  for (const fn of onCreated) fn({ id: 'session-7', header: { cwd: root } })
  const view = def.wire.view(def.init({ id: 'session-7', cwd: root }))
  assert.equal(view.known, true)
  assert.equal(view.indexed, false)
  assert.equal(view.root, path.resolve(root))
  assert.equal(view.files, 0)
  fs.rmSync(root, { recursive: true, force: true })
})

test('L2：pre-step / /locira 初始化后刷新 chip 数据（文件数来自真实索引）', async () => {
  const root = tmpRepo()
  const { r, definition } = projectionHarness(root)
  const def = definition()
  const state = def.init({ id: 'session-7', cwd: root })
  await firePreStep(r, 'session-7')
  const before = def.wire.view(state)
  assert.equal(before.known, true)
  assert.equal(before.indexed, false)
  const handler = r.commands[0].handler
  const out = await handler({ rawInput: '初始化', agent: { session: { id: 'session-7' } } })
  assert.equal(out.kind, 'success')
  const after = def.wire.view(state)
  assert.equal(after.indexed, true)
  assert.ok(after.files >= 2, String(after.files))
  assert.notEqual(after, before, '状态变化必须换引用，才会发给客户端')
  fs.rmSync(root, { recursive: true, force: true })
})

test('probeIndexSync：未初始化 / 已初始化 / 仓库级索引目录', async () => {
  const root = tmpRepo()
  const before = probeIndexSync(root)
  assert.equal(before.indexed, false)
  assert.equal(before.root, path.resolve(root))
  await initializeRepo({ root, indexDir: path.join(root, '.locira') })
  const after = probeIndexSync(root)
  assert.equal(after.indexed, true)
  assert.ok(after.files >= 2, String(after.files))
  // 仓库级 locira/config.json 可以改索引目录：同步探测必须遵守
  const custom = path.join(root, 'custom-index')
  fs.mkdirSync(custom, { recursive: true })
  fs.writeFileSync(path.join(custom, 'files.jsonl'), '{}\n')
  fs.writeFileSync(path.join(custom, 'meta.json'), JSON.stringify({ fileCount: 1 }))
  fs.mkdirSync(path.join(root, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(root, 'locira', 'config.json'), JSON.stringify({ indexDir: 'custom-index' }))
  const customView = probeIndexSync(root)
  assert.equal(customView.indexed, true)
  assert.equal(customView.files, 1)
  // 第二个候选：<默认索引目录>/config.json（与 loadRepoConfig 候选顺序一致）
  fs.rmSync(path.join(root, 'locira'), { recursive: true, force: true })
  const idxCfg = path.join(root, '.locira', 'config.json')
  const other = path.join(root, 'idx-second')
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, 'files.jsonl'), '{}\n')
  fs.writeFileSync(path.join(other, 'meta.json'), JSON.stringify({ fileCount: 7 }))
  fs.writeFileSync(idxCfg, JSON.stringify({ indexDir: 'idx-second' }))
  const second = probeIndexSync(root)
  assert.equal(second.indexed, true)
  assert.equal(second.files, 7)
  fs.rmSync(root, { recursive: true, force: true })
})

test('locira_init 工具：未初始化仓库可一键建索引', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  const agent = { session: {} }
  const tool = r.tools.find((t) => t.name === 'locira_init')
  const out = await tool.execute({}, { agent })
  assert.ok(out.text.includes('初始化完成'), out.text)
  assert.ok(fs.existsSync(path.join(root, '.locira', 'files.jsonl')))
  const find = r.tools.find((t) => t.name === 'locira_find')
  const res = await find.execute({ query: 'login' }, { agent })
  assert.ok(res.text.includes('src/a.js'), res.text)
  fs.rmSync(root, { recursive: true, force: true })
})
