import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, C1_TEXT, C1_HASH } from '../src/runtime/create.js'
import { digest } from '../src/engine/search.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'tiny')

function makeCtx() {
  const sections = []
  const tools = []
  const commands = []
  const listeners = {}
  const ctx = {
    systemPrompt: { section(o) { sections.push(o); return () => {} } },
    tools: { register(d) { tools.push(d); return () => {} } },
    commands: { register(d) { commands.push(d); return () => {} } },
    on(ev, fn) { (listeners[ev] ||= []).push(fn); return () => {} },
  }
  return { ctx, sections, tools, commands, listeners }
}

const fakeMsg = (o) => ({ ...o, id: 'msg-' + Math.random().toString(16).slice(2, 8) })
const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: fakeMsg })

test('C1 is static: no dates, no digits, hash matches', () => {
  assert.equal(C1_HASH, digest(C1_TEXT))
  assert.equal(/\d/.test(C1_TEXT), false, 'C1 不应包含任何数字（防 revision/统计混入）')
  assert.equal(/\d{4}-\d{2}-\d{2}/.test(C1_TEXT), false)
})

test('enabled: registers exactly one static section, tools and command', () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE })
  assert.equal(r.sections.length, 1)
  assert.equal(r.sections[0].name, 'locira')
  assert.equal(r.sections[0].text, C1_TEXT)
  assert.deepEqual(r.tools.map((t) => t.name).sort(), ['locira_find', 'locira_init', 'locira_propose_rule', 'locira_refresh', 'locira_status'])
  assert.equal(r.commands.length, 1)
  assert.equal(r.commands[0].name, 'locira')
})

test('10 pre-steps do not change the prompt hash (promptChangeCount == 0)', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE })
  const handler = r.listeners['agent/pre-step'][0]
  for (let i = 0; i < 10; i++) await handler({}, async () => {})
  const status = r.tools.find((t) => t.name === 'locira_status')
  const value = await status.execute({}, { agent: {} })
  assert.equal(value.promptChangeCount, 0)
  assert.ok(value.text.includes('promptChangeCount=0'))
})

test('locira_find works through the tool boundary and is deterministic', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE })
  const tool = r.tools.find((t) => t.name === 'locira_find')
  const a = await tool.execute({ query: 'load config file' }, { agent: {} })
  const b = await tool.execute({ query: 'load config file' }, { agent: {} })
  assert.equal(a.text, b.text)
  assert.ok(a.text.includes('src/config.js'))
})

test('disabled: no section, no tools; command still explains how to recover', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { enabled: false, indexDir: FIXTURE })
  assert.equal(r.sections.length, 0)
  assert.equal(r.tools.length, 0)
  assert.equal(r.commands.length, 1)
  const res = await r.commands[0].handler({ rawInput: '检查' })
  assert.equal(res.kind, 'success')
  assert.ok(res.text.includes('已禁用'))
  assert.ok(res.text.includes('恢复'))
})
