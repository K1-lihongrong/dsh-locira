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
import { readGraph, loadOrBuildGraph } from '../src/engine/graphcache.js'
import { loadDescriptors } from '../src/engine/descriptors.js'
import { parseWithDescriptor } from '../src/engine/parse.js'
import { fileURLToPath } from 'node:url'

const HERE_LANGS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'engine', 'languages')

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

test('调用边默认强连接（调用方 import 目标）；弱调用与歧义都跳过', () => {
  const files = [
    { path: 'src/a.ts', module: 'src', imports: ['./b'], decls: [{ name: 'alpha' }], calls: ['gamma'] },
    { path: 'src/b.ts', module: 'src', imports: [], decls: [{ name: 'gamma' }], calls: [] },
    { path: 'src/f.ts', module: 'src', imports: [], decls: [], calls: ['gamma'] },
    { path: 'src/c.ts', module: 'src', imports: [], decls: [{ name: 'dup' }], calls: [] },
    { path: 'src/d.ts', module: 'src', imports: [], decls: [{ name: 'dup' }], calls: [] },
    { path: 'src/e.ts', module: 'src', imports: [], decls: [], calls: ['dup'] },
  ]
  const strong = buildDependencyGraph(files, null, null, { includeCalls: true })
  assert.ok(strong.forward.get('src/a.ts').has('src/b.ts'), '强连接 call 边要在图里')
  assert.equal(strong.stats.callEdges, 1)
  assert.equal(strong.stats.callWeakSkipped, 1, 'f.ts 没 import b → 弱调用跳过')
  assert.equal(strong.stats.callAmbiguous, 1, 'dup 有多定义 → 歧义')
  const all = buildDependencyGraph(files, null, null, { includeCalls: true, callMode: 'all' })
  assert.equal(all.stats.callWeakSkipped, 0)
  assert.ok(all.forward.get('src/f.ts').has('src/b.ts'), '--calls-all 才包含弱调用')
})

test('类型感知调用：obj.method() 的类型唯一且方法存在才连边', () => {
  const files = [
    { path: 'src/a.ts', module: 'src', imports: ['./b'], decls: [], calls: [], tvars: { svc: 'Service' }, tcalls: [['svc', 'run']] },
    { path: 'src/b.ts', module: 'src', imports: [], decls: [{ name: 'Service', kind: 'class' }, { name: 'run', kind: 'method' }], calls: [] },
  ]
  const g = buildDependencyGraph(files, null, null, { includeCalls: true })
  assert.equal(g.stats.callTyped, 1)
  assert.ok(g.forward.get('src/a.ts').has('src/b.ts'))
})

test('返回类型推断：const x = make() 用 make 的显式返回类型消歧', () => {
  const files = [
    { path: 'src/a.ts', module: 'src', imports: ['./b'], decls: [], calls: [], vcalls: [['svc', 'make']], tcalls: [['svc', 'run']] },
    { path: 'src/b.ts', module: 'src', imports: [], decls: [{ name: 'make', kind: 'function' }, { name: 'Service', kind: 'class' }, { name: 'run', kind: 'method' }], calls: [], fret: { make: 'Service' } },
  ]
  const g = buildDependencyGraph(files, null, null, { includeCalls: true })
  assert.equal(g.stats.callTyped, 1)
  assert.ok(g.forward.get('src/a.ts').has('src/b.ts'))
})

test('tsconfig paths 别名：@/* → src/*', () => {
  const files = new Set(['src/x.ts'])
  const aliases = [{ dir: '', baseUrl: '.', paths: [{ pattern: '@/*', targets: ['src/*'] }] }]
  const e = resolveEdge('src/a.ts', '@/x', null, files, { aliases })
  assert.equal(e.target, 'src/x.ts')
  assert.equal(e.via, 'alias')
})

test('跨仓同类型：同名包的同名同 kind 类型互连（same_type_as）', () => {
  const packages = { '@dup/pkg': [{ dir: 'repos/a', kind: 'npm' }, { dir: 'repos/b', kind: 'npm' }] }
  const files = [
    { path: 'repos/a/t.ts', module: 'a', imports: [], decls: [{ name: 'Event', kind: 'class' }] },
    { path: 'repos/b/t.ts', module: 'b', imports: [], decls: [{ name: 'Event', kind: 'class' }] },
  ]
  const g = buildDependencyGraph(files, null, packages, { sameType: true })
  assert.equal(g.stats.sameType, 1)
  assert.ok(g.forward.get('repos/a/t.ts').has('repos/b/t.ts'))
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

test('图默认懒构建：init 不写 graph.json，首次 graph 请求才建并缓存', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-gcache-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export function a() { return 1 }\n')
  const indexDir = path.join(root, '.locira')
  await buildIndex({ repoRoot: root, outDir: indexDir, writeSkill: false, quiet: true })
  const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'meta.json'), 'utf8'))
  assert.equal(meta.graph, undefined, '默认构建不应写 meta.graph')
  assert.equal(fs.existsSync(path.join(indexDir, 'graph.json')), false, '默认构建不应写 graph.json')
  const idx = await loadIndex(indexDir)
  const ds = await loadDescriptors(HERE_LANGS)
  const first = await loadOrBuildGraph(indexDir, idx, ds, {})
  assert.equal(first.cached, false)
  assert.ok(fs.existsSync(path.join(indexDir, 'graph.json')))
  const digest = String(meta.filesJsonlDigest) + ':' + String(meta.tsconfigDigest || '')
  const hit = await readGraph(indexDir, digest)
  assert.ok(hit && hit.cached, 'digest 匹配应命中缓存')
  assert.equal((await readGraph(indexDir, 'deadbeef')), null, 'digest 不匹配应失效')
  fs.rmSync(root, { recursive: true, force: true })
})

test('--with-graph：构建时同步写 meta.graph 与 graph.json', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locira-geager-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export function a() { return 1 }\n')
  await buildIndex({ repoRoot: root, outDir: path.join(root, '.locira'), writeSkill: false, quiet: true, graph: true })
  const meta = JSON.parse(fs.readFileSync(path.join(root, '.locira', 'meta.json'), 'utf8'))
  assert.ok(meta.graph && meta.graph.schemaVersion === 2)
  assert.ok(fs.existsSync(path.join(root, '.locira', 'graph.json')))
  fs.rmSync(root, { recursive: true, force: true })
})

test('新增语言描述符：Lua / Bash / PowerShell 能抽声明与 import', async () => {
  const ds = await loadDescriptors(path.join(HERE_LANGS))
  const cases = [
    ['lua', 'local function helper() return 1 end\nfunction M.run() return require("util") end\n', ['helper', 'M.run'], ['util']],
    ['sh', 'source ./lib.sh\nrun_task() { echo hi; }\n', ['run_task'], ['./lib.sh']],
    ['ps1', 'function Get-Thing { param() }\n. ./common.ps1\n', ['Get-Thing'], ['./common.ps1']],
  ]
  for (const [ext, text, names, imports] of cases) {
    const desc = ds.byExt.get(ext)
    assert.ok(desc, '缺少描述符：' + ext)
    const entry = { path: 'x.' + ext, bytes: text.length, lines: 0, doc: null, decls: [], exports: [], imports: [], testTitles: [], isTest: false, isDoc: false }
    parseWithDescriptor(entry, text, desc, { docMax: 300, declCap: 200, declCapMode: 'adaptive', importCap: 16, titleCap: 30, headingCap: 48 }, { resolve: () => null })
    const got = entry.decls.map((d) => d.name)
    for (const n of names) assert.ok(got.includes(n), ext + ' 缺少声明 ' + n + '（实际 ' + got.join(',') + '）')
    for (const im of imports) assert.ok(entry.imports.includes(im), ext + ' 缺少 import ' + im)
  }
})
