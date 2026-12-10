import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../src/cli.js'
import { loadRepoConfig, setRepoConfig, normalizeRepoConfig } from '../src/engine/config-file.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'config-cmd-test')

async function silent(fn) {
  const log = console.log
  const err = console.error
  console.log = () => {}
  console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/a.js'), 'export function alpha() { return 1 }\n')
}

test('setRepoConfig persists deterministic JSON and normalizes', async () => {
  seed()
  const a = await setRepoConfig(ROOT, { mode: 'read-only', indexDir: '.locira-x' })
  const text = fs.readFileSync(a.path, 'utf8')
  assert.ok(text.includes('"mode": "read-only"'))
  assert.ok(text.endsWith('\n'))
  assert.equal(a.config.mode, 'read-only')
  assert.equal(a.config.indexDir, '.locira-x')
  const loaded = await loadRepoConfig(ROOT, path.join(ROOT, '.locira'))
  assert.equal(loaded.mode, 'read-only')
  assert.equal(normalizeRepoConfig({ assist: 'bogus' }).assist, null)
})

test('config set/get round-trip through CLI', async () => {
  seed()
  assert.equal(await silent(() => main(['config', 'set', 'mode', 'read-only', '--root', ROOT])), 0)
  assert.equal(await silent(() => main(['config', 'get', 'mode', '--root', ROOT])), 0)
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'locira/config.json'), 'utf8'))
  assert.equal(cfg.mode, 'read-only')
  // 只读状态下拒绝写配置
  assert.equal(await silent(() => main(['config', 'set', 'indexDir', 'x', '--root', ROOT])), 3)
  // 恢复 write 后才能继续改
  assert.equal(await silent(() => main(['config', 'set', 'mode', 'write', '--root', ROOT])), 0)
  // 非法值
  assert.equal(await silent(() => main(['config', 'set', 'assist', 'bogus', '--root', ROOT])), 2)
})

test('repo config indexDir becomes the default index location', async () => {
  seed()
  assert.equal(await silent(() => main(['config', 'set', 'indexDir', 'myidx', '--root', ROOT])), 0)
  assert.equal(await silent(() => main(['init', '--root', ROOT])), 0)
  assert.ok(fs.existsSync(path.join(ROOT, 'myidx', 'files.jsonl')))
  assert.ok(fs.existsSync(path.join(ROOT, 'myidx', 'meta.json')))
})
