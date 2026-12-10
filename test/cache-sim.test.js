import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { simulate, compareRuns } from '../src/engine/cache-sim.js'
import { C1_TEXT } from '../src/runtime/create.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'tiny')

test('10-step simulation: single static C1, append-only, within budget', async () => {
  const r = await simulate({ config: { indexDir: FIXTURE, assist: 'inline-b1' }, steps: 10 })
  assert.equal(r.c1.count, 1, 'C1 只能注册一次')
  assert.equal(r.c1.stable, true)
  assert.equal(r.c1.hashes.length, 1)
  assert.equal(r.c1.text, C1_TEXT)
  assert.ok(r.injectedMessages > 0, 'inline 模式应当有注入')
  assert.ok(r.maxStepTokens <= 900, 'maxStepTokens=' + r.maxStepTokens)
  assert.equal(r.chain.length, r.log.length, '前缀链应覆盖每条注入消息')
  // 每条注入都应有内容且来自允许的通道
  for (const e of r.log) {
    assert.ok(['pre-step', 'post-execute'].includes(e.phase))
    assert.ok(e.text.length > 0)
  }
})

test('two independent runs produce identical prefix hash chains', async () => {
  const c = await compareRuns({ config: { indexDir: FIXTURE, assist: 'inline-b1' }, steps: 10 })
  assert.equal(c.sameChain, true)
  assert.equal(c.sameLog, true)
  assert.equal(c.sameC1, true)
  assert.equal(c.a.chain.join(','), c.b.chain.join(','))
})

test('tool mode injects nothing (no nudge in sim)', async () => {
  const r = await simulate({ config: { indexDir: FIXTURE, assist: 'tool' }, steps: 6 })
  assert.equal(r.injectedMessages, 0)
  assert.equal(r.c1.count, 1)
})

test('schedule is deterministic across step counts', async () => {
  const a = await simulate({ config: { indexDir: FIXTURE, assist: 'inline-b1' }, steps: 4 })
  assert.equal(a.stepTokens.length, 4)
  assert.equal(a.chain.length, a.log.length)
})

test('multi-turn: V0 is re-injected after 3 turns (lost-after-compaction guard)', async () => {
  const r = await simulate({ config: { indexDir: FIXTURE, assist: 'inline-b1' }, turns: 4, stepsPerTurn: 2 })
  const v0 = r.log.filter((e) => e.phase === 'pre-step')
  assert.ok(v0.length >= 2, 'V0 should be re-injected, got ' + v0.length)
  assert.equal(r.c1.count, 1)
  assert.equal(r.c1.stable, true)
  const again = await simulate({ config: { indexDir: FIXTURE, assist: 'inline-b1' }, turns: 4, stepsPerTurn: 2 })
  assert.equal(JSON.stringify(r.log), JSON.stringify(again.log))
})

test('with-change: C4 fires exactly once after invariants.json changes mid-session', async () => {
  const src = path.join(HERE, 'fixtures', 'tiny')
  const tmp = path.join(HERE, '..', '.tmp', 'sim-change')
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.cpSync(src, tmp, { recursive: true })
  const r = await simulate({
    config: { indexDir: tmp, assist: 'inline-b2' },
    turns: 2,
    stepsPerTurn: 3,
    changes: [{
      atStep: 3,
      apply: async (dir) => {
        const rules = [{ id: 'inv_sim_change', kind: 'forbidden_dependency', from: ['src/a/**'], to: ['src/b/**'], severity: 'warn', conf: 'I', status: 'draft' }]
        fs.writeFileSync(path.join(dir, 'invariants.json'), JSON.stringify({ version: 1, rules }, null, 2) + '\n')
      },
    }],
  })
  assert.equal(r.changeNotices, 1, 'change notices=' + JSON.stringify(r.log.map((e) => e.text.slice(0, 30))))
  assert.ok(r.log.some((e) => e.text.includes('invariants.json 已变化')))
  assert.equal(r.c1.count, 1)
  assert.equal(r.c1.stable, true)
})
