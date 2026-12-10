import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkEdit, extractImports, normalizeSpec } from '../src/engine/guard.js'
import { createRuntime } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')
const ROOT = path.join(HERE, '..', '.tmp', 'guard-test')
const IDX = path.join(ROOT, '.locira')

const RULE = { id: 'inv_auth_no_pay', kind: 'forbidden_dependency', from: ['src/auth/**'], to: ['src/pay/**'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', exempt: [] }

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(IDX, { recursive: true })
  for (const f of ['files.jsonl', 'modules.json', 'meta.json']) fs.copyFileSync(path.join(FIX, f), path.join(IDX, f))
  fs.writeFileSync(path.join(IDX, 'invariants.json'), JSON.stringify({ version: 1, rules: [RULE] }, null, 2))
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
const allow = async () => undefined
const editExec = (added) => ({ name: 'edit', args: { file_path: 'src/auth/session.js', old_string: 'x', new_string: added } })
const target = () => ({ displayPath: path.join(ROOT, 'src/auth/session.js') })

test('extractImports handles JS/TS/Python/Rust shapes', () => {
  const text = [
    "import { charge } from '../pay/client.js'",
    "const x = require('../pay/client')",
    "import '../pay/side-effect'",
    'use crate::pay::client;',
    'from pay import charge',
  ].join('\n')
  const specs = extractImports(text)
  for (const s of ['../pay/client.js', '../pay/client', '../pay/side-effect', 'crate::pay::client', 'pay']) {
    assert.ok(specs.includes(s), 'missing ' + s + ' in ' + JSON.stringify(specs))
  }
})

test('checkEdit: approved+E only; draft/I exempt ignored', () => {
  const added = "import { charge } from '../pay/client.js'"
  const hit = checkEdit({ rules: [RULE], filePath: 'src/auth/session.js', addedText: added })
  assert.ok(hit)
  assert.equal(hit.ruleId, 'inv_auth_no_pay')
  assert.equal(hit.to, 'src/pay/client.js')

  assert.equal(checkEdit({ rules: [{ ...RULE, status: 'draft' }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [{ ...RULE, conf: 'I' }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [{ ...RULE, exempt: ['src/auth/session.js'] }], filePath: 'src/auth/session.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [RULE], filePath: 'src/other/x.js', addedText: added }), null)
  assert.equal(checkEdit({ rules: [RULE], filePath: 'src/auth/session.js', addedText: 'no imports here' }), null)
})

test('normalizeSpec resolves relative only', () => {
  assert.equal(normalizeSpec('src/auth/session.js', '../pay/client.js'), 'src/pay/client.js')
  assert.equal(normalizeSpec('src/auth/session.js', 'react'), 'react')
})

test('runtime deny mode throws before edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  await assert.rejects(() => handler(target(), editExec("import x from '../pay/client.js'"), allow), /违反约束/)
  // 合规编辑放行
  assert.equal(await handler(target(), editExec('const y = 1'), allow), undefined)
})

test('runtime warn mode allows edit but appends one reminder', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b2', guard: { enabled: true, mode: 'warn' }, inject: { nudgeOncePerSession: false } })
  const handler = listeners['fs/edit-intent'][0]
  await handler(target(), editExec("import x from '../pay/client.js'"), allow)
  const post = listeners['tools/post-execute'][0]
  const d1 = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  const texts = (d1.additionalContexts || []).map((m) => m.content[0].text)
  assert.ok(texts.some((t) => t.includes('违反约束')))
  // 下一次普通 edit 不再提醒
  const d2 = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  assert.equal((d2.additionalContexts || []).length, 0)
})

test('runtime block mode marks the edit result as failed with feedback', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'inline-b2', guard: { enabled: true, mode: 'block' }, inject: { nudgeOncePerSession: false } })
  await listeners['fs/edit-intent'][0](target(), editExec("import x from '../pay/client.js'"), allow)
  const post = listeners['tools/post-execute'][0]
  const d = await post({ name: 'edit', args: {} }, {}, async () => ({ kind: 'accept' }))
  assert.equal(d.kind, 'block')
  assert.ok(d.feedback[0].text.includes('违反约束'))
})

test('guard disabled: listener exists but allows the edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: false } })
  assert.equal(typeof listeners['fs/edit-intent'][0], 'function')
  const out = await listeners['fs/edit-intent'][0](target(), editExec("import x from '../pay/client.js'"), allow)
  assert.equal(out, undefined)
})

test('fail-open: missing new_string allows the edit', async () => {
  seed()
  const { ctx, listeners } = makeCtx()
  runtime.apply(ctx, { indexDir: IDX, assist: 'tool', guard: { enabled: true, mode: 'deny' } })
  const handler = listeners['fs/edit-intent'][0]
  assert.equal(await handler(target(), { name: 'edit', args: {} }, allow), undefined)
})
