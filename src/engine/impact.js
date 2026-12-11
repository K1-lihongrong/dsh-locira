/**
 * 影响分析：由索引的 import 关系建图，反向 BFS（默认）或 bestfirst。
 * 纯函数、确定性输出；不调用模型。
 */
import path from 'node:path'
import { descriptorFor, resolveEdge, matchPackageSpec, isNonCodeSpec } from './importpath.js'

/**
 * 建正向/反向依赖图（相对 import + 包名解析；外部包跳过）。
 * 边带置信度统计：EXTRACTED / INFERRED / AMBIGUOUS（多候选不连边）。
 */
export function buildDependencyGraph(files, descriptors = null, packages = null, options = {}) {
  const fileSet = new Set(files.map((f) => f.path))
  const forward = new Map()
  const reverse = new Map()
  const stats = { extracted: 0, inferred: 0, ambiguous: 0, internalUnresolved: 0, external: 0, calls: 0, callEdges: 0, callAmbiguous: 0, callUnresolved: 0 }
  const includeCalls = options.includeCalls === true
  let edges = 0
  let unresolved = 0
  const add = (map, from, to) => {
    let s = map.get(from)
    if (!s) { s = new Set(); map.set(from, s) }
    s.add(to)
  }
  for (const f of files) {
    const desc = descriptorFor(f.path, descriptors)
    for (const spec of f.imports || []) {
      const edge = resolveEdge(f.path, spec, desc, fileSet, { packages })
      const internal = !isNonCodeSpec(spec) && (String(spec).startsWith('.') || Boolean(matchPackageSpec(spec, packages)))
      if (!edge) {
        if (internal) { stats.internalUnresolved++; unresolved++ } else stats.external++
        continue
      }
      if (edge.confidence === 'AMBIGUOUS') { stats.ambiguous++; continue }
      add(forward, f.path, edge.target)
      add(reverse, edge.target, f.path)
      edges++
      if (edge.confidence === 'EXTRACTED') stats.extracted++
      else stats.inferred++
    }
  }
  // 调用边（可选）：标识符 → 唯一定义文件；多定义算 AMBIGUOUS 不连边（与 Graphify 保守规则一致）。
  if (includeCalls) {
    const defs = new Map()
    for (const f of files) {
      for (const d of f.decls || []) {
        if (!d || !d.name) continue
        const list = defs.get(d.name)
        if (list) list.add(f.path)
        else defs.set(d.name, new Set([f.path]))
      }
    }
    for (const f of files) {
      for (const name of f.calls || []) {
        stats.calls++
        const targets = defs.get(name)
        if (!targets || targets.size === 0) { stats.callUnresolved++; continue }
        if (targets.size > 1) { stats.callAmbiguous++; continue }
        const target = [...targets][0]
        if (target === f.path) continue
        add(forward, f.path, target)
        add(reverse, target, f.path)
        edges++
        stats.callEdges++
      }
    }
  }
  return { forward, reverse, fileSet, edges, unresolved, stats }
}

function tokens(s) {
  return String(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2)
}

/** 词法相似度（确定性）：查询词与路径段的交集比例。 */
function lexicalScore(queryTokens, filePath) {
  if (queryTokens.length === 0) return 0
  const pathTokens = new Set(tokens(filePath))
  let hit = 0
  for (const t of queryTokens) if (pathTokens.has(t)) hit++
  return hit / queryTokens.length
}

function sortPaths(set) {
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** 把查询（路径前缀 / 模块 id / 路径片段）解析为种子文件。 */
export function resolveSeeds(files, query) {
  const q = String(query || '').trim()
  if (!q) return []
  const norm = q.replace(/\\/g, '/').replace(/^\.\//, '')
  const isModule = files.some((f) => f.module === norm)
  const seeds = []
  for (const f of files) {
    if (f.path === norm) { seeds.push({ path: f.path, why: 'exact' }); continue }
    if (isModule && f.module === norm) { seeds.push({ path: f.path, why: 'module' }); continue }
    if (f.path.startsWith(norm.endsWith('/') ? norm : norm + '/')) { seeds.push({ path: f.path, why: 'prefix' }); continue }
    if (f.path.includes(norm)) seeds.push({ path: f.path, why: 'substring' })
  }
  seeds.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return seeds
}

/**
 * 影响分析。
 * @param {{reverse: Map, forward: Map}} graph
 * @param {{files:Object[], seeds:Object[], depth?:number, rank?:'bfs'|'bestfirst', top?:number, query?:string}} opts
 */
export function impact(graph, { files, seeds, depth = 2, rank = 'bfs', top = 60, query = '' } = {}) {
  const qTokens = tokens(query)
  const seedPaths = seeds.map((s) => s.path)
  const visited = new Set(seedPaths)
  const layers = []
  let truncated = false
  if (rank === 'bestfirst') {
    // 确定性最佳优先：score = 0.5 * 自身词法 + 0.5 * 父分
    const heap = []
    for (const s of seeds) heap.push({ path: s.path, depth: 1, score: lexicalScore(qTokens, s.path), via: null })
    const items = []
    while (heap.length > 0) {
      heap.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
      const cur = heap.shift()
      if (cur.depth > depth) continue
      const parents = sortPaths(graph.reverse.get(cur.path) || new Set())
      for (const p of parents) {
        if (visited.has(p)) continue
        visited.add(p)
        const item = { path: p, depth: cur.depth, score: Math.round((0.5 * lexicalScore(qTokens, p) + 0.5 * cur.score) * 1000) / 1000, via: cur.path }
        items.push(item)
        if (items.length >= top) { truncated = true; break }
        if (cur.depth < depth) heap.push({ path: p, depth: cur.depth + 1, score: item.score, via: cur.path })
      }
      if (truncated) break
    }
    const byDepth = new Map()
    for (const it of items) {
      const arr = byDepth.get(it.depth) || []
      arr.push(it)
      byDepth.set(it.depth, arr)
    }
    for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
      layers.push({ depth: d, items: byDepth.get(d).sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)) })
    }
    return { seeds, layers, total: items.length, truncated, rank }
  }

  // BFS（默认）：逐层，按路径字典序
  let frontier = seedPaths
  for (let d = 1; d <= depth; d++) {
    const next = new Set()
    for (const p of frontier) {
      for (const importer of graph.reverse.get(p) || []) if (!visited.has(importer)) next.add(importer)
    }
    const items = sortPaths(next).map((p) => ({ path: p, depth: d, score: null, via: null }))
    for (const it of items) visited.add(it.path)
    if (items.length > 0) layers.push({ depth: d, items })
    frontier = items.map((it) => it.path)
    if (frontier.length === 0) break
  }
  const total = layers.reduce((a, l) => a + l.items.length, 0)
  return { seeds, layers, total, truncated, rank }
}

/** 按模块聚合（确定性）。 */
export function aggregateByModule(result, files) {
  const moduleOfFile = new Map(files.map((f) => [f.path, f.module]))
  const counts = new Map()
  for (const layer of result.layers) {
    for (const it of layer.items) {
      const m = moduleOfFile.get(it.path) || '?'
      counts.set(m, (counts.get(m) || 0) + 1)
    }
  }
  return [...counts.entries()].map(([module, count]) => ({ module, count })).sort((a, b) => b.count - a.count || (a.module < b.module ? -1 : 1))
}

/** 确定性文本渲染。 */
export function renderImpact(result, { query = '' } = {}) {
  const lines = [`locira impact: ${query || '(seeds)'}（${result.rank}）`]
  if (result.seeds.length === 0) lines.push('（没有匹配的种子文件）')
  for (const s of result.seeds.slice(0, 8)) lines.push(`- 种子 ${s.path}（${s.why}）`)
  for (const layer of result.layers) {
    lines.push(`## 第 ${layer.depth} 层（${layer.items.length}）`)
    for (const it of layer.items.slice(0, 20)) {
      const score = it.score === null ? '' : ` score=${it.score}`
      lines.push(`- ${it.path}${score}${it.via ? ' ← ' + it.via : ''}`)
    }
    if (layer.items.length > 20) lines.push(`  … 另有 ${layer.items.length - 20} 条`)
  }
  lines.push(`（共 ${result.total} 个受影响文件${result.truncated ? '，已截断' : ''}）`)
  return lines.join('\n')
}
