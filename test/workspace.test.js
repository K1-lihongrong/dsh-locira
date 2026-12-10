import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.join(HERE, 'fixtures', 'tiny')
const ROOT = path.join(HERE, '..', '.tmp', 'workspace-test')
const DIR_A = path.join(ROOT, 'repoA')
const DIR_B = path.join(ROOT, 'repoB')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  for (const dir of [DIR_A, DIR_B]) {
    fs.mkdirSync(path.join(dir, '.locira'), { recursive: true })
    for (const f of ['files.jsonl', 'modules.json', 'meta.json']) fs.copyFileSync(path.join(FIX, f), path.join(dir, '.locira', f))
  }
  // repoB 多一个文件
  const b = fs.readFileSync(path.join(DIR_B, '.locira', 'files.jsonl'), 'utf8').trim().split('\n')
  b.push(JSON.stringify({ path: 'src/extra.js', module: 'src', lang: 'js', bytes: 10, lines: 2, doc: 'extra', exports: [], imports: [], decls: [], testTitles: [], isTest: false }))
  fs.writeFileSync(path.join(DIR_B, '.locira', 'files.jsonl'), b.join('\n') + '\n', 'utf8')
}

function makeCtx(withService) {
  const listeners = {}
  const tools = []
  const ctx = {
    systemPrompt: { section() {} },
    tools: { register(d) { tools.push(d) } },
    commands: { register() {} },
    on(ev, fn) { (listeners[ev] ||= []).push(fn) },
  }
  if (withService) ctx.get = (name) => name === 'workingDirectory' ? { get: (session) => session.cwd } : undefined
  return { ctx, listeners, tools }
}

const runtime = createRuntime({ defineTool: (o) => o, createUserMessage: (o) => ({ ...o, id: 'm' }) })
const agentIn = (cwd) => ({ session: { cwd } })

test('index dir resolves per agent working directory (two repos do not mix)', async () => {
  seed()
  const r = makeCtx(true)
  runtime.apply(r.ctx, { indexDir: '.locira', assist: 'tool' })
  const status = r.tools.find((t) => t.name === 'locira_status')
  const a = await status.execute({}, { agent: agentIn(DIR_A) })
  const b = await status.execute({}, { agent: agentIn(DIR_B) })
  assert.ok(a.text.includes(path.join(DIR_A, '.locira')), 'A: ' + a.text)
  assert.ok(b.text.includes(path.join(DIR_B, '.locira')), 'B: ' + b.text)
  assert.ok(a.text.includes('3 个文件'), 'A files: ' + a.text)
  assert.ok(b.text.includes('4 个文件'), 'B files: ' + b.text)
})

test('without workingDirectory service, falls back to configured dir (no crash)', async () => {
  seed()
  const r = makeCtx(false)
  runtime.apply(r.ctx, { indexDir: path.join(DIR_A, '.locira'), assist: 'tool' })
  const status = r.tools.find((t) => t.name === 'locira_status')
  const a = await status.execute({}, { agent: agentIn(DIR_B) })
  assert.ok(a.text.includes('3 个文件'), a.text)
})
