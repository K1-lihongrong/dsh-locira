import test from 'node:test'
import assert from 'node:assert/strict'
import { formatPrComment, ghPrCommentArgs } from '../src/engine/pr-comment.js'

const check = {
  ok: false, ruleCount: 2, activeRuleCount: 1, enforceableRuleCount: 1,
  violationCount: 2, errorCount: 1, edgesChecked: 42,
  violations: [
    { ruleId: 'inv_auth_no_pay', from: 'src/auth/session.js', to: 'src/pay/client.js', severity: 'error' },
    { ruleId: 'inv_auth_no_pay', from: 'src/auth/x.js', to: 'src/pay/y.js', severity: 'error' },
  ],
}
const meta = { filesJsonlDigest: 'abc123' }

test('pr comment is deterministic and carries verdict + details', () => {
  const a = formatPrComment({ check, meta })
  const b = formatPrComment({ check, meta })
  assert.equal(a, b)
  assert.ok(a.includes('❌ 存在 error 级违规'))
  assert.ok(a.includes('inv_auth_no_pay'))
  assert.ok(a.includes('src/pay/client.js'))
  assert.ok(a.includes('abc123'))
  assert.ok(a.includes('locira check --gate'))
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(a), 'no timestamps')
})

test('passing check shows pass, and impact section renders when given', () => {
  const impact = {
    query: 'src/auth/session.js', rank: 'bfs', total: 2,
    layers: [{ depth: 1, items: [{ path: 'src/api/login.js' }, { path: 'src/api/index.js' }] }],
  }
  const t = formatPrComment({ check: { ok: true, violationCount: 0, errorCount: 0 }, impact, meta: {} })
  assert.ok(t.includes('✅ 通过'))
  assert.ok(t.includes('影响面'))
  assert.ok(t.includes('src/api/login.js'))
  assert.ok(!t.includes('违规明细'))
})

test('caps long violation lists', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ruleId: 'r', from: 'a' + i, to: 'b' + i, severity: 'error' }))
  const t = formatPrComment({ check: { ...check, violations: many, violationCount: 30 }, meta: {} })
  assert.ok(t.includes('另有 18 条'))
})

test('ghPrCommentArgs validates repo/pr and builds gh args', () => {
  assert.deepEqual(ghPrCommentArgs({ repo: 'K1-lihongrong/dsh-multiver', pr: 7 }), ['pr', 'comment', '7', '--repo', 'K1-lihongrong/dsh-multiver', '--body-file', '-'])
  assert.throws(() => ghPrCommentArgs({ repo: 'not-a-repo', pr: 7 }), /owner\/name/)
  assert.throws(() => ghPrCommentArgs({ repo: 'a/b', pr: 0 }), /正整数/)
})
