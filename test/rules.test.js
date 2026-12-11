import test from 'node:test'
import assert from 'node:assert/strict'
import { approveRule, listRules, upsertRule, createRule, removeRule, scaffoldFiles } from '../src/engine/rules.js'
import { README_TEXT } from '../src/engine/readme.js'

const draft = { id: 'inv_x', kind: 'forbidden_dependency', from: ['a/**'], to: ['b/**'], severity: 'warn', conf: 'I', status: 'draft', verified_by: '', reason: '边界' }

test('approve requires a human identity', () => {
  assert.throws(() => approveRule([draft], 'inv_x', {}), /必须提供 --by/)
  assert.throws(() => approveRule([draft], 'inv_x', { by: '   ' }), /必须提供 --by/)
  assert.throws(() => approveRule([draft], 'nope', { by: 'alice' }), /找不到规则/)
})

test('approve sets status/verified_by and upgrades conf to E', () => {
  const { rules, rule } = approveRule([draft], 'inv_x', { by: 'alice', at: '2026-12-10' })
  assert.equal(rule.status, 'approved')
  assert.equal(rule.conf, 'E')
  assert.equal(rule.verified_by, 'alice')
  assert.equal(rule.approved_at, '2026-12-10')
  assert.equal(rules.length, 1)
})

test('listRules is sorted and marks enforceability', () => {
  const approved = { ...draft, id: 'inv_a', status: 'approved', conf: 'E', verified_by: 'bob' }
  const rows = listRules([draft, approved])
  assert.deepEqual(rows.map((r) => r.id), ['inv_a', 'inv_x'])
  assert.equal(rows[0].enforceable, true)
  assert.equal(rows[1].enforceable, false)
})

test('upsert replaces by id', () => {
  const updated = { ...draft, reason: 'new' }
  const rows = upsertRule([draft], updated)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].reason, 'new')
})

test('scaffold starts with an empty rule list (no dead example draft)', () => {
  const s = scaffoldFiles()
  assert.deepEqual(s.invariants.rules, [])
  assert.ok(s.decisions.includes('unrecoverable: true'))
})

test('README text is static and mentions key artifacts', () => {
  for (const k of ['files.jsonl', 'context.md', 'progress.md', 'invariants.json', 'decisions.md', 'locira init', 'locira eject']) {
    assert.ok(README_TEXT.includes(k), 'missing ' + k)
  }
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(README_TEXT))
})

test('createRule validates and always writes draft', () => {
  const r = createRule({ id: 'inv_new', kind: 'forbidden_dependency', from: ['src/a/**'], to: ['src/b/**'], conf: 'E', severity: 'error' })
  assert.equal(r.status, 'draft')
  assert.equal(r.verified_by, '')
  assert.equal(r.conf, 'E')
  assert.throws(() => createRule({ id: 'x', kind: 'nope', from: ['a'], to: ['b'] }), /非法 --kind/)
  assert.throws(() => createRule({ id: 'x', kind: 'forbidden_dependency', from: [], to: ['b'] }), /缺少 --from/)
  assert.throws(() => createRule({ id: 'x', kind: 'forbidden_dependency', from: ['a'] }), /缺少 --to/)
  assert.throws(() => createRule({ kind: 'forbidden_dependency', from: ['a'], to: ['b'] }), /缺少 --id/)
})

test('createRule keeps evidence and origin for the approver', () => {
  const r = createRule({ id: 'inv_ev', kind: 'forbidden_dependency', from: ['src/a/**'], to: ['src/b/**'], reason: '边界', evidence: '对话 2026-12-11；src/a/x.ts:12 曾越界', origin: { session: 's1' } })
  assert.equal(r.evidence, '对话 2026-12-11；src/a/x.ts:12 曾越界')
  assert.deepEqual(r.origin, { session: 's1' })
  assert.equal(r.status, 'draft')
})

test('removeRule removes by id or throws', () => {
  const rules = [createRule({ id: 'a', kind: 'forbidden_dependency', from: ['x'], to: ['y'] })]
  assert.equal(removeRule(rules, 'a').length, 0)
  assert.throws(() => removeRule(rules, 'nope'), /找不到规则/)
})
