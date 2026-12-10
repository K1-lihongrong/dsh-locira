import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 文档漂移守卫：这几件事以前靠人记得同步，结果真的漂了（v0.34.0 vs 0.34.1、测试数 90 vs 109）。
// 断言都是「同一事实只能有一个来源」，改代码/文档时必须一起改。
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const version = () => JSON.parse(read('package.json')).version

test('BOUNDARIES 头部版本与 package.json 一致', () => {
  const v = version()
  const m = read('docs/BOUNDARIES.md').match(/^# 已知边界（v(\d+\.\d+\.\d+)）/m)
  assert.ok(m, 'BOUNDARIES 头部缺少「# 已知边界（vX.Y.Z）」')
  assert.equal(m[1], v, 'BOUNDARIES 写 v' + m[1] + '，package.json 是 v' + v)
})

test('CHANGELOG 有当前版本的条目', () => {
  const v = version()
  assert.ok(read('CHANGELOG.md').includes('## ' + v + ' '), 'CHANGELOG 缺少 ' + v + ' 的条目')
})

test('两份 SKILL.md 字节一致（.dsh 的是从 skills/ 播种的）', () => {
  const src = read('skills/locira/SKILL.md')
  const seeded = read('.dsh/skills/locira/SKILL.md')
  assert.equal(seeded, src, 'SKILL.md 两份不一致：改 skills/locira/SKILL.md 后要同步 .dsh/skills/locira/SKILL.md（或反过来）')
})
