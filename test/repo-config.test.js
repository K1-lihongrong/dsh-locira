import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')
const ROOT = path.join(HERE, '..', '.tmp', 'repo-config-test')
const A = path.join(ROOT, 'repoA')
const B = path.join(ROOT, 'repoB')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  for (const [root, idx, cfg] of [[A, 'idxA', { assist: 'inline-b1', indexDir: 'idxA' }], [B, 'idxB', { assist: 'tool', indexDir: 'idxB' }]]) {
    fs.mkdirSync(path.join(root, idx), { recursive: true })
    fs.mkdirSync(path.join(root, 'locira'), { recursive: true })
    for (const f of ['files.jsonl', 'modules.json', 'meta.json']) fs.copyFileSync(path.join(FIX, f), path.join(root, idx, f))
    fs.writeFileSync(path.join(root, 'locira/config.json'), JSON.stringify(cfg, null, 2) + '\n')
  }
}

function makeCtx() {
  const listeners = {}
  const tools = []
  const ctx = {
    systemPrompt: { section() {} },
    tools: { register(d) { tools.push(d) } },
    commands: { register() {} },
    on(ev, fn) { (listeners[ev] ||= []).push(fn) },
    get: (name) => name === 'workingDirectory' ? { get: (session) => session.cwd } : undefined,
  }
  return { ctx, listeners, tools }
}

const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: (o) => ({ ...o, id: 'm' }) })
const agentIn = (cwd) => ({ session: { cwd } })

async function runPreStep(listeners, agent) {
  let d = { kind: 'proceed', messages: [] }
  for (const fn of listeners['agent/pre-step'] || []) d = await fn({ step: 1, agent, messages: d.messages }, async () => d)
  return d
}

test('repo config overrides host assist per agent (A inline, B tool)', async () => {
  seed()
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: '.locira', assist: 'tool', inject: { nudgeOncePerSession: false } })
  const da = await runPreStep(r.listeners, agentIn(A))
  const db = await runPreStep(r.listeners, agentIn(B))
  assert.equal((da.messages || []).length, 1, 'A 应得到 V0')
  assert.ok(da.messages[0].content[0].text.includes('模块概览'))
  assert.equal((db.messages || []).length, 0, 'B 不应注入')
})

test('repo config indexDir is honored by tools', async () => {
  seed()
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: '.locira', assist: 'tool' })
  const status = r.tools.find((t) => t.name === 'locira_status')
  const a = await status.execute({}, { agent: agentIn(A) })
  const b = await status.execute({}, { agent: agentIn(B) })
  assert.ok(a.text.includes(path.join(A, 'idxA')), a.text)
  assert.ok(b.text.includes(path.join(B, 'idxB')), b.text)
})
