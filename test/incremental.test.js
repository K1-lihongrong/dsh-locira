import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../src/engine/build.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'incr-test')
const OUT = path.join(ROOT, '.locira')
const h = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const hashes = () => ['files.jsonl', 'modules.json', 'context.md'].map((f) => h(path.join(OUT, f)))

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src/auth'), { recursive: true })
  fs.mkdirSync(path.join(ROOT, 'src/pay'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/auth/session.js'), 'export function login(u) { return u }\n')
  fs.writeFileSync(path.join(ROOT, 'src/auth/config.js'), 'export function loadConfig(p) { return p }\n')
  fs.writeFileSync(path.join(ROOT, 'src/pay/client.js'), 'export function charge(u) { return u }\n')
  fs.writeFileSync(path.join(ROOT, 'README.md'), '# demo\n')
}
const build = (incremental) => buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true, incremental })

test('manifest is written to local state', async () => {
  seed()
  await build(false)
  const m = JSON.parse(fs.readFileSync(path.join(OUT, 'local', 'manifest.json'), 'utf8'))
  // 缓存格式版本：解析器/字段变化时 +1，旧缓存作废强制全量（当前 7）
  assert.equal(m.schemaVersion, 7)
  assert.ok(m.files['src/auth/session.js'])
  assert.equal(typeof m.files['src/auth/session.js'].size, 'number')
})

test('refresh with no changes reuses everything and changes zero bytes', async () => {
  seed()
  const a = await build(false)
  const before = hashes()
  const b = await build(true)
  assert.deepEqual(hashes(), before)
  assert.equal(b.incremental.enabled, true)
  assert.equal(b.incremental.reused, a.files)
  assert.equal(b.incremental.parsed, 0)
})

test('changed file is re-parsed and result equals a full build', async () => {
  seed()
  await build(false)
  fs.appendFileSync(path.join(ROOT, 'src/auth/session.js'), 'export function logout(u) { return u }\n')
  const inc = await build(true)
  assert.equal(inc.incremental.parsed, 1)
  const incFiles = h(path.join(OUT, 'files.jsonl'))
  const incModules = h(path.join(OUT, 'modules.json'))
  // fresh full build into a separate copy
  const ROOT2 = ROOT + '-full'
  fs.rmSync(ROOT2, { recursive: true, force: true })
  fs.cpSync(ROOT, ROOT2, { recursive: true, filter: (src) => !src.includes('.locira') })
  const OUT2 = path.join(ROOT2, '.locira')
  await buildIndex({ repoRoot: ROOT2, outDir: OUT2, quiet: true })
  assert.equal(incFiles, h(path.join(OUT2, 'files.jsonl')))
  assert.equal(incModules, h(path.join(OUT2, 'modules.json')))
})

test('added and deleted files reconcile to a full build', async () => {
  seed()
  await build(false)
  fs.writeFileSync(path.join(ROOT, 'src/pay/refund.js'), 'export function refund(u) { return u }\n')
  fs.rmSync(path.join(ROOT, 'README.md'))
  const inc = await build(true)
  assert.equal(inc.incremental.parsed, 1)
  assert.ok(inc.incremental.deleted >= 1)
  const ROOT2 = ROOT + '-full2'
  fs.rmSync(ROOT2, { recursive: true, force: true })
  fs.cpSync(ROOT, ROOT2, { recursive: true, filter: (src) => !src.includes('.locira') })
  const OUT2 = path.join(ROOT2, '.locira')
  await buildIndex({ repoRoot: ROOT2, outDir: OUT2, quiet: true })
  assert.equal(h(path.join(OUT, 'files.jsonl')), h(path.join(OUT2, 'files.jsonl')))
})
