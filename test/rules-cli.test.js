import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../src/cli.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '.tmp', 'rules-cli-test')

async function silent(fn) {
  const log = console.log
  const err = console.error
  console.log = () => {}
  console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}
function seed() {
  fs.rmSync(ROOT, { recursive: true, force: true })
  fs.mkdirSync(ROOT, { recursive: true })
}

test('rules add writes a draft; rm removes it; approve stays human-only', async () => {
  seed()
  assert.equal(await silent(() => main(['rules', 'add', 'inv_new', '--kind', 'forbidden_dependency', '--from', 'src/a/**', '--to', 'src/b/**', '--conf', 'E', '--severity', 'error', '--root', ROOT])), 0)
  const file = path.join(ROOT, '.locira', 'invariants.json')
  const rules = JSON.parse(fs.readFileSync(file, 'utf8')).rules
  assert.equal(rules.length, 1)
  assert.equal(rules[0].id, 'inv_new')
  assert.equal(rules[0].status, 'draft')
  assert.equal(rules[0].verified_by, '')
  // 自批不行：approve 必须 --by
  assert.equal(await silent(() => main(['rules', 'approve', 'inv_new', '--root', ROOT])), 2)
  // 人工批准
  assert.equal(await silent(() => main(['rules', 'approve', 'inv_new', '--by', 'alice', '--root', ROOT])), 0)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rules[0].status, 'approved')
  // 删除
  assert.equal(await silent(() => main(['rules', 'rm', 'inv_new', '--root', ROOT])), 0)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rules.length, 0)
})

test('rules add validates args and respects read-only', async () => {
  seed()
  assert.equal(await silent(() => main(['rules', 'add', 'x', '--kind', 'forbidden_dependency', '--root', ROOT])), 2)
  fs.mkdirSync(path.join(ROOT, 'locira'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'locira/config.json'), JSON.stringify({ mode: 'read-only' }))
  assert.equal(await silent(() => main(['rules', 'add', 'y', '--kind', 'forbidden_dependency', '--from', 'a/**', '--to', 'b/**', '--root', ROOT])), 3)
})
