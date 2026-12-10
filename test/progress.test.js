import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderProgress, recentChanges, estimateTokens } from '../src/engine/progress.js'
import { buildIndex } from '../src/engine/build.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'progress-test')
const OUT = path.join(ROOT, '.locira')

const rules = [
  { id: 'inv_auth_no_pay', kind: 'forbidden_dependency', from: ['src/auth/**'], to: ['src/pay/**'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', reason: '权限边界' },
  { id: 'inv_review', kind: 'forbidden_dependency', from: ['x/**'], to: ['y/**'], severity: 'warn', conf: 'I', status: 'reviewing' },
  { id: 'inv_draft', kind: 'forbidden_dependency', from: ['p/**'], to: ['q/**'], severity: 'warn', conf: 'I', status: 'draft' },
]
const modules = [{ id: 'auth', files: 2, dirs: ['src/auth'], entry: 'src/auth/index.js', topExports: ['login'] }]
const ledgerRows = [
  { op: 'upsert', id: 'src/auth/session.js', rev: 2, sig: 's2', commit: 'abc123', payload: { module: 'auth', decls: 3 } },
  { op: 'upsert', id: 'src/auth/session.js', rev: 1, sig: 's1', payload: { module: 'auth', decls: 2 } },
  { op: 'upsert', id: 'src/old.js', rev: 1, sig: 'sx', deleted: true },
]

test('progress is deterministic, sectioned and within budget', () => {
  const a = renderProgress({ meta: { commit: 'abc1234', descriptorVersion: '1.0', fileCount: 5 }, modules, invariants: { rules }, ledgerRows })
  const b = renderProgress({ meta: { commit: 'abc1234', descriptorVersion: '1.0', fileCount: 5 }, modules, invariants: { rules }, ledgerRows })
  assert.equal(a.text, b.text)
  assert.equal(a.digest, b.digest)
  for (const section of ['## 当前状态', '## 最近变更', '## 已知约束', '## 未决决策', '## 数据来源', '## 继续时的约束']) {
    assert.ok(a.text.includes(section), 'missing ' + section)
  }
  assert.ok(a.text.includes('base_commit'))
  assert.ok(a.text.includes('inv_auth_no_pay'))
  assert.ok(!a.text.includes('inv_review'), 'reviewing 不进 approved 段')
  assert.ok(a.text.includes('无变化刷新断言'))
  assert.ok(a.tokens <= 1500, 'tokens=' + a.tokens)
  assert.equal(estimateTokens(a.text), a.tokens)
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(a.text), 'progress 不能含时间戳')
})

test('decisions.md is embedded verbatim when present', () => {
  const decisions = '# 决策\n\n- unrecoverable: true\n- 选择 A 而不是 B，因为…'
  const r = renderProgress({ meta: {}, modules, invariants: { rules }, ledgerRows, decisions })
  assert.ok(r.text.includes('unrecoverable: true'))
  assert.ok(r.text.includes('选择 A'))
})

test('recentChanges takes latest rev and marks deleted', () => {
  const c = recentChanges(ledgerRows)
  assert.equal(c.find((x) => x.id === 'src/auth/session.js').rev, 2)
  assert.equal(c.find((x) => x.id === 'src/old.js').deleted, true)
})

test('init writes progress.md with a stable digest across refresh', async () => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT, 'src/auth'), { recursive: true })
  fs.mkdirSync(path.join(ROOT, '.locira'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'src/auth/session.js'), 'export function login(u) { return u }\n')
  fs.writeFileSync(path.join(ROOT, '.locira/invariants.json'), JSON.stringify({ version: 1, rules }, null, 2))
  fs.writeFileSync(path.join(ROOT, '.locira/decisions.md'), '# 决策\n\n- unrecoverable: true\n- 用 session 而非 JWT，因为…')
  const a = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true })
  assert.ok(fs.existsSync(path.join(OUT, 'progress.md')))
  const meta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8'))
  assert.equal(meta.progressDigest, a.progressDigest)
  assert.ok(a.progressTokens <= 1500)
  const text = fs.readFileSync(path.join(OUT, 'progress.md'), 'utf8')
  assert.ok(text.includes('用 session 而非 JWT'))
  const b = await buildIndex({ repoRoot: ROOT, outDir: OUT, quiet: true, incremental: true })
  assert.equal(b.progressDigest, a.progressDigest, '无变化刷新 progress digest 必须不变')
})
