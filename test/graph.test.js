import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveEdge, isNonCodeSpec } from '../src/engine/importpath.js'
import { evaluateDependencyRules } from '../src/engine/invariants.js'
import { buildDependencyGraph } from '../src/engine/impact.js'
import { buildIndex } from '../src/engine/build.js'
import { loadIndex } from '../src/engine/search.js'

const PKG = {
  '@acme/pay': [{ dir: 'packages/pay', kind: 'npm', map: { '.': 'lib/index.js', './remote': './lib/types/remote.d.ts' } }],
  '@acme/tag': [{ dir: 'packages/pay', kind: 'npm' }, { dir: 'packages/tag', kind: 'npm' }],
}

test('包名解析：exports 映射回源码（lib → src）+ 歧义不猜', () => {
  const files = new Set(['packages/pay/src/index.ts', 'packages/pay/src/remote.ts', 'packages/pay/src/tag.ts', 'packages/tag/src/index.ts'])
  const a = resolveEdge('apps/a.ts', '@acme/pay', null, files, { packages: PKG })
  assert.equal(a.target, 'packages/pay/src/index.ts')
  assert.equal(a.confidence, 'EXTRACTED')
  const b = resolveEdge('apps/a.ts', '@acme/pay/remote', null, files, { packages: PKG })
  assert.equal(b.target, 'packages/pay/src/remote.ts')
  // 两个目录都有同名包 → AMBIGUOUS（不连边）
  const c = resolveEdge('apps/a.ts', '@acme/tag', null, files, { packages: PKG })
  assert.equal(c.confidence, 'AMBIGUOUS')
  // 外部包：不猜
  assert.equal(resolveEdge('apps/a.ts', 'react', null, files, { packages: PKG }), null)
})

test('扩展名回退：import ./x.js 解析到 x.ts（INFERRED）', () => {
  const files = new Set(['src/x.ts'])
  const e = resolveEdge('src/a.ts', './x.js', null, files)
  assert.equal(e.target, 'src/x.ts')
  assert.equal(e.confidence, 'INFERRED')
  assert.equal(isNonCodeSpec('../assets/logo.png'), true)
  assert.equal(resolveEdge('src/a.ts', '../assets/logo.png', null, files), null)
})

test('规则求值：包名 import 也能判违规，并带置信度；歧义不判', () => {
  const files = [
    { path: 'apps/a.ts', module: 'apps', imports: ['@acme/pay/remote'] },
    { path: 'packages/pay/src/remote.ts', module: 'packages/pay', imports: [] },
    { path: 'apps/b.ts', module: 'apps', imports: ['@acme/tag'] },
    { path: 'packages/pay/src/index.ts', module: 'packages/pay', imports: [] },
    { path: 'packages/tag/src/index.ts', module: 'packages/tag', imports: [] },
  ]
  const rules = [{ id: 'inv_no_pay', kind: 'forbidden_dependency', from: ['apps/**'], to: ['packages/pay/**'], severity: 'error', conf: 'E', status: 'approved', exempt: [] }]
  const res = evaluateDependencyRules({ files, rules, packages: PKG })
  assert.equal(res.violations.length, 1)
  assert.equal(res.violations[0].to, 'packages/pay/src/remote.ts')
  assert.equal(res.violations[0].confidence, 'EXTRACTED')
  // 歧义 import（@acme/tag）不产生违规
  assert.ok(res.stats.ambiguous >= 1)
})

test('调用边：唯一符号名连边（INFERRED），多定义算 AMBIGUOUS', () => {
  const files = [
    { path: 'src/a.ts', module: 'src', imports: [], decls: [{ name: 'alpha' }], calls: ['gamma'] },
    { path: 'src/b.ts', module: 'src', imports: [], decls: [{ name: 'gamma' }], calls: [] },
    { path: 'src/c.ts', module: 'src', imports: [], decls: [{ name: 'dup' }], calls: [] },
    { path: 'src/d.ts', module: 'src', imports: [], decls: [{ name: 'dup' }], calls: [] },
    { path: 'src/e.ts', module: 'src', imports: [], decls: [], calls: ['dup'] },
  ]
  const g = buildDependencyGraph(files, null, null, { includeCalls: true })
  assert.ok(g.forward.get('src/a.ts').has('src/b.ts'), 'call 边要在图里')
  assert.equal(g.stats.callEdges, 1)
  assert.equal(g.stats.callAmbiguous, 1, 'dup 有多定义 → 歧义')
})

test('构建产出调用名，且不把本文件声明名当调用', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-calls-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), "import { gamma } from './b'\nexport function alpha() { return gamma() }\nfunction local() { return 1 }\n")
  fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'export function gamma() { return 2 }\n')
  await buildIndex({ repoRoot: root, outDir: path.join(root, '.locira'), writeSkill: false, quiet: true })
  const idx = await loadIndex(path.join(root, '.locira'))
  const a = idx.files.find((f) => f.path === 'src/a.ts')
  assert.ok(a.calls.includes('gamma'), JSON.stringify(a.calls))
  assert.ok(!a.calls.includes('local'), '本文件声明名不算调用')
  assert.ok(!a.calls.includes('alpha'))
  const g = buildDependencyGraph(idx.files, null, idx.packages, { includeCalls: true })
  assert.ok(g.stats.callEdges >= 1)
  fs.rmSync(root, { recursive: true, force: true })
})
