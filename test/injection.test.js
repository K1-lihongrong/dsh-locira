import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, C1_TEXT } from '../src/runtime/create.js'
import { digest } from '../src/engine/search.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'tiny')
const tok = (s) => Math.round(Buffer.byteLength(s, 'utf8') / 3.5)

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

const defineTool = (o) => o
const createUserMessage = (o) => ({ ...o, id: 'msg-' + Math.random().toString(16).slice(2, 8) })
const runtime = createRuntime({ defineTool, createUserMessage })

const accept = () => ({ kind: 'accept' })
const readExec = (file) => ({ name: 'read', args: { file_path: file } })
const postOnce = async (listener, exec) => listener(exec, { ok: true }, async () => accept())

test('inline mode injects module V1 once per module, within budget, deduped', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE, assist: 'inline-b2', inject: { nudgeOncePerSession: false, stepBudgetTokens: 900 } })
  assert.equal(r.listeners['tools/post-execute'].length, 1)
  const h = r.listeners['tools/post-execute'][0]
  const d1 = await postOnce(h, readExec('src/config.js'))
  assert.equal(d1.kind, 'accept')
  assert.equal(d1.additionalContexts.length, 1)
  const text = d1.additionalContexts[0].content[0].text
  assert.ok(text.includes('模块 src'))
  assert.ok(text.includes('### src'))
  assert.ok(tok(text) <= 200, 'V1 tokens=' + tok(text))
  // 同模块第二文件：hash 去重，不再注入
  const d2 = await postOnce(h, readExec('src/server.js'))
  assert.equal(d2.additionalContexts, undefined)
  // 非 read/edit/write 工具：不注入
  const d3 = await postOnce(h, { name: 'grep', args: { pattern: 'x' } })
  assert.equal(d3.additionalContexts, undefined)
})

test('nudge is sent at most once per session (inline mode)', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE, assist: 'inline-b1', inject: { nudgeOncePerSession: true, stepBudgetTokens: 900 } })
  const h = r.listeners['tools/post-execute'][0]
  const d1 = await postOnce(h, readExec('src/config.js'))
  const texts = (d1.additionalContexts || []).map((m) => m.content[0].text)
  assert.equal(texts.length, 2, 'nudge + V1')
  assert.ok(texts.some((t) => t.includes('locira_find')))
  const d2 = await postOnce(h, { name: 'grep', args: { pattern: 'x' } })
  assert.equal(d2.additionalContexts, undefined, 'nudge 不重复')
})

test('default tool mode: no V1 injection, nudge only once', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE, assist: 'tool', inject: { nudgeOncePerSession: true, stepBudgetTokens: 900 } })
  const h = r.listeners['tools/post-execute'][0]
  const d1 = await postOnce(h, readExec('src/config.js'))
  const texts = (d1.additionalContexts || []).map((m) => m.content[0].text)
  assert.equal(texts.length, 1, 'only nudge')
  assert.ok(texts[0].includes('locira_find'))
  const d2 = await postOnce(h, readExec('src/config.js'))
  assert.equal(d2.additionalContexts, undefined)
})

test('disabled: listener still preserves downstream decision untouched', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { enabled: false, indexDir: FIXTURE, assist: 'inline-b2' })
  if (!r.listeners['tools/post-execute']) return // 禁用时可以不注册
  const h = r.listeners['tools/post-execute'][0]
  const d = await postOnce(h, readExec('src/config.js'))
  assert.equal(d.kind, 'accept')
  assert.equal(d.additionalContexts, undefined)
})

test('injection never rewrites history: only append via additionalContexts', async () => {
  const r = makeCtx()
  runtime.apply(r.ctx, { indexDir: FIXTURE, assist: 'inline-b2', inject: { nudgeOncePerSession: false, stepBudgetTokens: 900 } })
  const h = r.listeners['tools/post-execute'][0]
  const d = await postOnce(h, readExec('src/config.js'))
  // decision 结构只允许 accept/block；我们只加了 additionalContexts，没有别的字段
  assert.deepEqual(Object.keys(d).sort(), ['additionalContexts', 'kind'])
  assert.equal(C1_TEXT, r.sections[0].text)
})
