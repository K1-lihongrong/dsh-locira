import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../src/cli.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')
const CLI = fs.readFileSync(path.join(ROOT, 'src/cli.js'), 'utf8')
const DOC = fs.readFileSync(path.join(ROOT, 'docs/BOUNDARIES.md'), 'utf8')

async function capture(fn) {
  const log = console.log
  const err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' '))
  console.error = () => {}
  try { const code = await fn(); return { code, text: out.join('\n') } } finally { console.log = log; console.error = err }
}

test('every dispatched command appears in help, and count matches the documented number', async () => {
  const dispatched = [...new Set([...CLI.matchAll(/cmd === '([a-z-]+)'/g)].map((m) => m[1]))].filter((c) => /^[a-z][a-z-]*$/.test(c)).sort()
  const { code, text } = await capture(() => main(['help']))
  assert.equal(code, 0)
  for (const cmd of dispatched) {
    assert.ok(text.includes('locira ' + cmd) || text.includes('/' + cmd), 'help 缺少命令：' + cmd)
  }
  const declared = DOC.match(/CLI (\d+) 个子命令/)
  assert.ok(declared, 'BOUNDARIES 未声明命令数')
  assert.equal(NUMBER(declared[1]), dispatched.length, '命令数不一致：代码 ' + dispatched.length + '，文档 ' + declared[1])
  // 关键命令必须存在于分派列表
  for (const must of ['init', 'refresh', 'check', 'impact', 'show', 'compact', 'progress', 'ci', 'pr-comment', 'rules', 'config', 'scaffold', 'doctor', 'eject', 'find', 'status', 'sim', 'digest']) {
    assert.ok(dispatched.includes(must), '缺少分派：' + must)
  }
})

function NUMBER(s) { return Number(s) }
