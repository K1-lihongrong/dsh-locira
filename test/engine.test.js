import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadIndex, find, renderPlan, tokenize, digest } from '../src/engine/search.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'tiny')

test('tokenize splits identifiers', () => {
  assert.deepEqual(tokenize('loadConfig'), ['load', 'config'])
  assert.deepEqual(tokenize('parse_request_v2'), ['parse', 'request', 'v2'])
})

test('find locates the right file for a natural-language query', async () => {
  const idx = await loadIndex(FIXTURE)
  const res = find(idx, 'load config file', { top: 5, budgetTokens: 300 })
  assert.ok(res.plan.length >= 1)
  assert.equal(res.plan[0].path, 'src/config.js')
})

test('find is deterministic', async () => {
  const idx = await loadIndex(FIXTURE)
  const a = JSON.stringify(find(idx, 'parse request', { top: 3, budgetTokens: 300 }))
  const b = JSON.stringify(find(idx, 'parse request', { top: 3, budgetTokens: 300 }))
  assert.equal(a, b)
})

test('plan respects the token budget and renders deterministically', async () => {
  const idx = await loadIndex(FIXTURE)
  const res = find(idx, 'config server login', { top: 10, budgetTokens: 120 })
  assert.ok(res.tokens <= 120 + 60) // 预算按条累加，最后一条可能略超
  const text = renderPlan(res)
  assert.equal(text, renderPlan(res))
  assert.ok(text.includes('locira find: '))
})

test('digest is stable', () => {
  assert.equal(digest('abc'), digest('abc'))
  assert.notEqual(digest('abc'), digest('abd'))
})
