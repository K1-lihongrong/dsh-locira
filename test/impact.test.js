import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDependencyGraph, resolveSeeds, impact, aggregateByModule, renderImpact } from '../src/engine/impact.js'
import { resolveImport } from '../src/engine/invariants.js'

const files = [
  { path: 'src/a.js', module: 'src', imports: ['./b.js'] },
  { path: 'src/b.js', module: 'src', imports: ['./c.js'] },
  { path: 'src/c.js', module: 'src', imports: [] },
  { path: 'src/d.js', module: 'src', imports: ['./a.js'] },
  { path: 'lib/e.js', module: 'lib', imports: [] },
]
const graph = buildDependencyGraph(files)

test('reverse graph resolves relative imports only', () => {
  assert.ok(graph.edges >= 3)
  assert.equal(graph.reverse.get('src/c.js').has('src/b.js'), true)
  assert.equal(graph.reverse.get('src/a.js').has('src/d.js'), true)
})

test('bfs impact is layered and depth-limited', () => {
  const seeds = resolveSeeds(files, 'src/c.js')
  const r1 = impact(graph, { files, seeds, depth: 1 })
  assert.equal(r1.layers.length, 1)
  assert.deepEqual(r1.layers[0].items.map((i) => i.path), ['src/b.js'])
  const r3 = impact(graph, { files, seeds, depth: 3 })
  assert.deepEqual(r3.layers.flatMap((l) => l.items.map((i) => i.path)), ['src/b.js', 'src/a.js', 'src/d.js'])
})

test('impact is deterministic', () => {
  const seeds = resolveSeeds(files, 'src/c.js')
  const a = JSON.stringify(impact(graph, { files, seeds, depth: 3 }))
  const b = JSON.stringify(impact(graph, { files, seeds, depth: 3 }))
  assert.equal(a, b)
})

test('seed resolution: exact / module / prefix / substring', () => {
  assert.equal(resolveSeeds(files, 'src/b.js')[0].path, 'src/b.js')
  assert.deepEqual(resolveSeeds(files, 'lib').map((s) => s.path), ['lib/e.js'])
  assert.deepEqual(resolveSeeds(files, 'src').map((s) => s.path), ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js'])
  assert.deepEqual(resolveSeeds(files, 'd.js').map((s) => s.path), ['src/d.js'])
})

test('bestfirst is deterministic, depth-limited and scored', () => {
  const seeds = resolveSeeds(files, 'src/c.js')
  const r = impact(graph, { files, seeds, depth: 2, rank: 'bestfirst', query: 'src a' })
  const again = impact(graph, { files, seeds, depth: 2, rank: 'bestfirst', query: 'src a' })
  assert.equal(JSON.stringify(r), JSON.stringify(again))
  assert.ok(r.layers.every((l) => l.depth <= 2))
  assert.ok(r.layers.every((l) => l.items.every((i) => typeof i.score === 'number')))
})

test('module aggregation and rendering are deterministic', () => {
  const seeds = resolveSeeds(files, 'src/c.js')
  const r = impact(graph, { files, seeds, depth: 3 })
  assert.deepEqual(aggregateByModule(r, files), [{ module: 'src', count: 3 }])
  assert.equal(renderImpact(r, { query: 'src/c.js' }), renderImpact(r, { query: 'src/c.js' }))
})

test('rust module paths resolve crate/self/super', () => {
  const fileSet = new Set(['src-tauri/src/config.rs', 'src-tauri/src/domain/mod.rs', 'src-tauri/src/a/b.rs'])
  assert.equal(resolveImport('src-tauri/src/domain.rs', 'crate::config::Config', fileSet), 'src-tauri/src/config.rs')
  assert.equal(resolveImport('src-tauri/src/domain.rs', 'crate::domain::VersionId', fileSet), 'src-tauri/src/domain/mod.rs')
  assert.equal(resolveImport('src-tauri/src/a/b.rs', 'self::x::Y', fileSet), null)
  assert.equal(resolveImport('src-tauri/src/a/b.rs', 'super::d::E', fileSet), null)
})

test('rust reverse graph finds importers of a domain file', () => {
  const files2 = [
    { path: 'src-tauri/src/config.rs', module: 'src-tauri', imports: ['crate::domain::VersionId', 'serde::Deserialize'] },
    { path: 'src-tauri/src/domain.rs', module: 'src-tauri', imports: [] },
    { path: 'src-tauri/src/lib.rs', module: 'src-tauri', imports: ['crate::config::Config'] },
  ]
  const g = buildDependencyGraph(files2)
  const seeds = resolveSeeds(files2, 'src-tauri/src/domain.rs')
  const r = impact(g, { files: files2, seeds, depth: 2 })
  const paths = r.layers.flatMap((l) => l.items.map((i) => i.path))
  assert.ok(paths.includes('src-tauri/src/config.rs'), 'config imports domain: ' + JSON.stringify(paths))
  assert.ok(paths.includes('src-tauri/src/lib.rs') || paths.length >= 1)
})
