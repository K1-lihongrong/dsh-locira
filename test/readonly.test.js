import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeRepoConfig, loadRepoConfig, isReadOnly, isWriteCommand } from '../src/engine/config-file.js'
import { main } from '../src/cli.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'readonly-test')
const OUT = path.join(ROOT, '.locira')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/a.js'), 'export function alpha() { return 1 }\n')
}

async function silent(fn) {
  const log = console.log
  const err = console.error
  console.log = () => {}
  console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}

test('repo config normalizes and detects read-only', async () => {
  assert.equal(normalizeRepoConfig({ mode: 'read-only' }).mode, 'read-only')
  assert.equal(normalizeRepoConfig({ mode: 'wat' }).mode, 'write')
  assert.equal(isReadOnly({ mode: 'read-only' }), true)
  assert.equal(isReadOnly({ mode: 'write' }, { readOnly: true }), true)
  assert.equal(isReadOnly({ mode: 'write' }, {}), false)
  seed()
  assert.equal((await loadRepoConfig(ROOT, OUT)).mode, 'write')
  fs.mkdirSync(path.join(ROOT, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'locira/config.json'), JSON.stringify({ mode: 'read-only' }))
  assert.equal((await loadRepoConfig(ROOT, OUT)).mode, 'read-only')
})

test('isWriteCommand classifies commands', () => {
  assert.equal(isWriteCommand('init'), true)
  assert.equal(isWriteCommand('refresh'), true)
  assert.equal(isWriteCommand('ci'), true)
  assert.equal(isWriteCommand('rules', ['rules', 'approve']), true)
  assert.equal(isWriteCommand('progress', [], { write: true }), true)
  assert.equal(isWriteCommand('find'), false)
  assert.equal(isWriteCommand('check'), false)
  assert.equal(isWriteCommand('progress'), false)
})

test('read-only refuses write commands before touching the index', async () => {
  seed()
  const code = await silent(() => main(['init', '--root', ROOT, '--index', OUT, '--read-only']))
  assert.equal(code, 3)
  assert.equal(fs.existsSync(OUT), false)
})

test('repo config read-only also refuses, but read commands still work', async () => {
  seed()
  fs.mkdirSync(path.join(ROOT, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'locira/config.json'), JSON.stringify({ mode: 'read-only' }))
  assert.equal(await silent(() => main(['init', '--root', ROOT, '--index', OUT])), 3)
  assert.equal(fs.existsSync(OUT), false)
  // 只读命令允许（rules 不需要索引）
  assert.equal(await silent(() => main(['rules', '--index', OUT])), 0)
  // 审批属于写命令
  assert.equal(await silent(() => main(['rules', 'approve', 'x', '--by', 'alice', '--index', OUT])), 3)
})
