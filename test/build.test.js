import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../src/engine/build.js'
import { loadIndex, find } from '../src/engine/search.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'build-test')
const OUT = path.join(ROOT, '.locira')

function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src', 'config.js'), 'export function loadConfig(p) { return p }\nexport function validateConfig(c) { return !!c }\n')
  fs.writeFileSync(path.join(ROOT, 'src', 'server.js'), "import { loadConfig } from './config.js'\nexport function startServer(o) { return loadConfig(o) }\n")
  fs.writeFileSync(path.join(ROOT, 'src', 'login.py'), 'def issue_session(user):\n    return user\n')
  fs.writeFileSync(path.join(ROOT, 'README.md'), '# demo\n')
}

const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')

test('buildIndex produces artifacts and is byte-deterministic', async () => {
  seed()
  const a = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  assert.ok(a.files >= 4)
  assert.ok(fs.existsSync(path.join(OUT, 'files.jsonl')))
  assert.ok(fs.existsSync(path.join(OUT, 'modules.json')))
  assert.ok(fs.existsSync(path.join(OUT, 'meta.json')))
  const first = ['files.jsonl', 'modules.json', 'meta.json'].map((f) => hash(path.join(OUT, f)))
  const b = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const second = ['files.jsonl', 'modules.json', 'meta.json'].map((f) => hash(path.join(OUT, f)))
  assert.deepEqual(first, second, '重复构建必须逐字节一致（renderDigest 的前提）')
  assert.equal(a.files, b.files)
})

test('built index is searchable and excludes its own outputs', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const idx = await loadIndex(OUT)
  assert.ok(idx.n >= 4)
  assert.equal(idx.files.some((f) => f.path.startsWith('.locira/')), false, '索引产物不能被自己索引')
  const res = find(idx, 'load config file', { top: 3, budgetTokens: 300 })
  assert.equal(res.plan[0].path, 'src/config.js')
})

test('meta has no volatile fields (no generatedAt/buildMs)', async () => {
  seed()
  await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'))
  assert.equal('generatedAt' in meta, false)
  assert.equal('buildMs' in meta, false)
})

test('init writes project skill once and never overwrites a user-edited one', async () => {
  seed()
  const a = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  const skillPath = path.join(ROOT, '.dsh', 'skills', 'locira', 'SKILL.md')
  assert.equal(a.skill.written, true)
  assert.ok(fs.existsSync(skillPath))
  const original = fs.readFileSync(skillPath, 'utf8')
  assert.ok(original.includes('locira'))
  // 用户改过之后，重建不得覆盖
  fs.writeFileSync(skillPath, '# 我自己改的\n')
  const b = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  assert.equal(b.skill.written, false)
  assert.equal(fs.readFileSync(skillPath, 'utf8'), '# 我自己改的\n')
  // --no-skill 等价选项：不写
  fs.rmSync(path.join(ROOT, '.dsh'), { recursive: true, force: true })
  const c = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true, writeSkill: false })
  assert.equal(c.skill.written, false)
  assert.equal(fs.existsSync(skillPath), false)
})
