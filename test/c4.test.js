import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')
const ROOT = path.join(HERE, '..', '.tmp', 'c4-test')
const IDX = path.join(ROOT, '.locira')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(IDX, { recursive: true })
  for (const f of ['files.jsonl', 'modules.json', 'meta.json']) fs.copyFileSync(path.join(FIX, f), path.join(IDX, f))
  const meta = JSON.parse(fs.readFileSync(path.join(IDX, 'meta.json'), 'utf8'))
  meta.filesJsonlDigest = 'digest-v1'
  fs.writeFileSync(path.join(IDX, 'meta.json'), JSON.stringify(meta))
  fs.writeFileSync(path.join(IDX, 'invariants.json'), JSON.stringify({ version: 1, rules: [] }))
}

function makeCtx() {
  const listeners = {}
  const ctx = {
    systemPrompt: { section() {} },
    tools: { register() {} },
    commands: { register() {} },
    on(ev, fn) { (listeners[ev] ||= []).push(fn) },
  }
  return { ctx, listeners }
}

const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: (o) => ({ ...o, id: 'm' }) })
const next = async () => ({ kind: 'proceed', messages: [] })
const step = async (listeners) => {
  let d = await next()
  for (const h of listeners['agent/pre-step'] || []) d = await h({ step: 2 }, async () => d)
  return d
}

test('C4: contract change produces exactly one reminder, then silent', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b2', inject: { nudgeOncePerSession: false } })
  // 第一次 pre-step 建立基线
  await step(listeners)
  // 改变约束文件
  fs.writeFileSync(path.join(IDX, 'invariants.json'), JSON.stringify({ version: 1, rules: [{ id: 'inv_new', kind: 'forbidden_dependency', from: ['a/**'], to: ['b/**'], severity: 'warn', conf: 'I', status: 'draft' }] }))
  const d1 = await step(listeners)
  const texts = (d1.messages || []).map((m) => m.content[0].text)
  assert.equal(texts.length, 1)
  assert.ok(texts[0].includes('invariants.json 已变化'))
  // 再跑一步：不重复
  const d2 = await step(listeners)
  assert.equal((d2.messages || []).length, 0)
})

test('C4: index refresh (filesJsonlDigest change) also notifies once', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b1', inject: { nudgeOncePerSession: false } })
  await step(listeners)
  const meta = JSON.parse(fs.readFileSync(path.join(IDX, 'meta.json'), 'utf8'))
  meta.filesJsonlDigest = 'digest-v2'
  fs.writeFileSync(path.join(IDX, 'meta.json'), JSON.stringify(meta))
  const d1 = await step(listeners)
  const t1 = (d1.messages || []).map((m) => m.content[0].text)
  assert.equal(t1.length, 1)
  assert.ok(t1[0].includes('索引已刷新'))
  const d2 = await step(listeners)
  assert.equal((d2.messages || []).length, 0)
})

test('C4: tool mode emits no reminder even after a change', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool' })
  await step(listeners)
  fs.writeFileSync(path.join(IDX, 'invariants.json'), JSON.stringify({ version: 1, rules: [{ id: 'x', kind: 'forbidden_dependency', from: ['a/**'], to: ['b/**'], severity: 'warn', conf: 'I', status: 'draft' }] }))
  const d = await step(listeners)
  assert.equal((d.messages || []).length, 0, 'tool 模式不应有自动提醒')
})
