import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, normalizeConfig, configLabel } from '../src/config.js'

test('empty config resolves to defaults', () => {
  const c = normalizeConfig(undefined)
  assert.equal(c.enabled, DEFAULTS.enabled)
  assert.equal(c.assist, 'tool')
  assert.equal(c.guard.enabled, false)
  assert.deepEqual(c.warnings, [])
})

test('invalid values fall back with Chinese warnings', () => {
  const c = normalizeConfig({ assist: 'yolo', guard: { enabled: 'yes' }, budget: { listTokens: -1 } })
  assert.equal(c.assist, 'tool')
  assert.equal(c.guard.enabled, false)
  assert.equal(c.budget.listTokens, DEFAULTS.budget.listTokens)
  assert.equal(c.warnings.length, 3)
  for (const w of c.warnings) assert.ok(/回退/.test(w))
})

test('labels are Chinese', () => {
  assert.equal(configLabel('enabled'), '启用')
  assert.equal(configLabel('assist'), '注入模式')
})
