import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sigOf, parseLedger, serializeLedger, effectiveRows, updateLedger, historyOf, foldLedger, saveLedger, loadLedger, historyWithArchive } from '../src/engine/ledger.js'

const entry = (p, extra = {}) => ({ path: p, module: 'src', doc: null, decls: [{ name: 'a', kind: 'function', line: 1, end: 2 }], exports: [], imports: [], testTitles: [], isTest: false, ...extra })

test('updateLedger: first build adds, unchanged adds nothing, change bumps rev, delete marks', () => {
  const a = updateLedger([], [entry('src/a.js'), entry('src/b.js')], { commit: 'c1' })
  assert.equal(a.added, 2)
  const b = updateLedger(a.rows, [entry('src/a.js'), entry('src/b.js')], { commit: 'c1' })
  assert.equal(b.added, 0)
  assert.equal(serializeLedger(b.rows), serializeLedger(a.rows))
  const changed = entry('src/a.js', { doc: 'changed' })
  const c = updateLedger(b.rows, [changed, entry('src/b.js')], { commit: 'c2' })
  assert.equal(c.added, 1)
  const eff = effectiveRows(c.rows)
  assert.equal(eff.get('src/a.js').rev, 2)
  const d = updateLedger(c.rows, [changed], { commit: 'c3' })
  assert.equal(d.deleted, 1)
  assert.equal(effectiveRows(d.rows).get('src/b.js').deleted, true)
})

test('parse/serialize are stable and tolerate corrupt lines', () => {
  const rows = updateLedger([], [entry('x.js')]).rows
  const text = serializeLedger(rows) + 'not json\n'
  assert.equal(parseLedger(text).length, rows.length)
  assert.equal(serializeLedger(parseLedger(serializeLedger(rows))), serializeLedger(rows))
})

test('foldLedger keeps latest revs, archives older ones, preserves effective state', () => {
  let rows = []
  let e = entry('src/a.js')
  for (let i = 0; i < 5; i++) {
    e = entry('src/a.js', { doc: 'v' + i })
    rows = updateLedger(rows, [e]).rows
  }
  const before = effectiveRows(rows)
  const folded = foldLedger(rows, { keep: 2, gen: 1 })
  const after = effectiveRows(folded.rows)
  assert.equal(folded.archivedCount, 3)
  assert.equal(folded.foldedIds, 1)
  assert.equal(before.get('src/a.js').rev, after.get('src/a.js').rev)
  assert.equal(folded.rows.filter((r) => r.op === 'fold').length, 1)
  assert.equal(folded.rows.filter((r) => r.op === 'fold')[0].archive_ref.count, 3)
  // 二次折叠是 no-op，且保留上一代 fold 标记（否则历史断链）
  const again = foldLedger(folded.rows, { keep: 2, gen: 2 })
  assert.equal(again.archivedCount, 0)
  assert.equal(again.rows.filter((r) => r.op === 'fold').length, 1)
  assert.equal(again.rows.filter((r) => r.op === 'fold')[0].gen, 1)
})

test('history is ordered and includes fold markers', () => {
  let rows = []
  for (let i = 0; i < 4; i++) rows = updateLedger(rows, [entry('x.js', { doc: 'v' + i })]).rows
  const folded = foldLedger(rows, { keep: 1, gen: 1 })
  const hist = historyOf(folded.rows, 'x.js')
  assert.equal(hist[0].op, 'fold')
  assert.equal(hist.length, 2)
})

test('sig is stable and content-sensitive', () => {
  assert.equal(sigOf(entry('a.js')), sigOf(entry('a.js')))
  assert.notEqual(sigOf(entry('a.js')), sigOf(entry('a.js', { doc: 'x' })))
})

test('historyWithArchive expands folded revs from archive files', async () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url))
  const dir = path.join(HERE, '..', '.tmp', 'ledger-archive-test')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, 'archive'), { recursive: true })
  let rows = []
  for (let i = 0; i < 4; i++) rows = updateLedger(rows, [entry('src/a.js', { doc: 'v' + i })]).rows
  const folded = foldLedger(rows, { keep: 1, gen: 1 })
  fs.writeFileSync(path.join(dir, folded.archiveFile), serializeLedger(folded.archiveRows), 'utf8')
  await saveLedger(dir, folded.rows)
  const loaded = await loadLedger(dir)
  const h = await historyWithArchive(dir, loaded.rows, 'src/a.js')
  const upserts = h.rows.filter((r) => r.op === 'upsert')
  assert.deepEqual(upserts.map((r) => r.rev), [1, 2, 3, 4])
  assert.ok(upserts.filter((r) => String(r.source).startsWith('archive:')).length === 3)
  assert.equal(upserts.filter((r) => r.source === 'ledger').length, 1)
  assert.equal(h.errors.length, 0)
})
