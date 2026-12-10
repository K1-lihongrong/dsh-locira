import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRuntime, C1_TEXT } from '../src/runtime/create.js'
import { UNINIT_HINT, NUDGE_TEXT } from '../src/runtime/init.js'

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
  for (const fn of r.listeners['agent/pre-step'] || []) {
    const d = await fn(payload, accept)
    for (const m of d?.messages || []) texts.push(m.content[0].text)
  }
  assert.equal(texts.filter((t) => t === NUDGE_TEXT).length, 1)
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

test('L2：注册 locira 投影（wire.view 默认 known=false）', async () => {
  const root = tmpRepo()
  const r = makeCtx(root)
  let def = null
  r.ctx.inject = (names, cb) => cb({ sessionProjections: { register(d) { def = d } } })
  runtime.apply(r.ctx, { indexDir: path.join(root, '.locira'), assist: 'tool' })
  assert.ok(def, 'projection registered')
  assert.equal(def.key, 'locira')
  assert.equal(def.stateVersion, 1)
  const state = def.init({ sessionId: 'sess-1' })
  assert.equal(state.sessionId, 'sess-1')
  const next = def.apply(state, { type: 'x' })
  const view = def.wire.view(next)
  assert.equal(view.known, false)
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
