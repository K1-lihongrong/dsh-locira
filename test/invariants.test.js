import test from 'node:test'
import assert from 'node:assert/strict'
import { parseInvariants, validateRule, isEnforceable, globToRegExp, evaluateDependencyRules, summarize } from '../src/engine/invariants.js'
import { renderV0, renderV1, renderContext, digest } from '../src/engine/render.js'

test('only approved + E is enforceable', () => {
  assert.equal(isEnforceable({ status: 'approved', conf: 'E' }), true)
  assert.equal(isEnforceable({ status: 'approved', conf: 'I' }), false)
  assert.equal(isEnforceable({ status: 'reviewing', conf: 'E' }), false)
  assert.equal(isEnforceable({ status: 'draft', conf: 'E' }), false)
})

test('approved without verified_by is invalid; draft is fine', () => {
  assert.equal(validateRule({ id: 'a', kind: 'forbidden_dependency', from: ['x/**'], to: ['y/**'], status: 'approved' }).ok, false)
  assert.equal(validateRule({ id: 'b', kind: 'forbidden_dependency', from: ['x/**'], to: ['y/**'], status: 'draft' }).ok, true)
})

test('invalid JSON degrades to warnings, not a throw', () => {
  const p = parseInvariants('{not json')
  assert.equal(p.rules.length, 0)
  assert.equal(p.warnings.length, 1)
})

test('glob semantics', () => {
  assert.equal(globToRegExp('src/auth/**').test('src/auth/session.ts'), true)
  assert.equal(globToRegExp('src/*').test('src/a/b.ts'), false)
  assert.equal(globToRegExp('**/pay/**').test('a/b/pay/c.ts'), true)
})

const files = [
  { path: 'src/auth/session.ts', module: 'auth', imports: ['../pay/client.js', 'node:fs'] },
  { path: 'src/pay/client.js', module: 'pay', imports: [] },
  { path: 'src/auth/ok.ts', module: 'auth', imports: ['../db/db.js'] },
]
const rules = [
  { id: 'inv_auth_no_pay', kind: 'forbidden_dependency', from: ['src/auth/**'], to: ['src/pay/**'], severity: 'error', conf: 'E', status: 'approved', verified_by: 'alice', exempt: [] },
]

test('evaluates forbidden dependency and skips exempt/draft', () => {
  const { violations, stats } = evaluateDependencyRules({ files, rules })
  assert.equal(violations.length, 1)
  assert.equal(violations[0].ruleId, 'inv_auth_no_pay')
  assert.equal(violations[0].from, 'src/auth/session.ts')
  assert.equal(violations[0].to, 'src/pay/client.js')
  assert.equal(violations[0].enforceable, true)
  assert.ok(stats.edgesChecked >= 1)
  const exempted = evaluateDependencyRules({ files, rules: [{ ...rules[0], exempt: ['src/auth/session.ts'] }] })
  assert.equal(exempted.violations.length, 0)
  const draft = evaluateDependencyRules({ files, rules: [{ ...rules[0], status: 'draft' }] })
  assert.equal(draft.violations.length, 0)
})

test('summarize reports gate verdict', () => {
  const { violations, stats } = evaluateDependencyRules({ files, rules })
  const s = summarize({ violations, stats, rules })
  assert.equal(s.ok, false)
  assert.equal(s.errorCount, 1)
  assert.equal(s.enforceableRuleCount, 1)
})

test('context rendering is deterministic and contains V0 lines', () => {
  const modules = [
    { id: 'auth', files: 2, dirs: ['src/auth'], entry: 'src/auth/index.ts', topExports: ['login'] },
    { id: 'pay', files: 1, dirs: ['src/pay'], entry: 'src/pay/client.js', topExports: ['charge'] },
  ]
  const a = renderContext({ meta: { repo: 'demo', commit: 'abc', descriptorVersion: '1' }, modules, rules })
  const b = renderContext({ meta: { repo: 'demo', commit: 'abc', descriptorVersion: '1' }, modules, rules })
  assert.equal(a.text, b.text)
  assert.equal(a.digest, b.digest)
  assert.ok(a.text.includes('- auth'))
  assert.ok(a.text.includes('禁令 inv_auth_no_pay'))
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(a.text), 'context 不能含时间戳')
  assert.ok(renderV1({ module: modules[0], rules }).includes('inv_auth_no_pay'))
  assert.equal(renderV0({ modules, rules }), renderV0({ modules, rules }))
  assert.equal(digest('x'), digest('x'))
})
