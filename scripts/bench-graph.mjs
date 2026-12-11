#!/usr/bin/env node
/**
 * 依赖图基准：内部 import 边覆盖率与置信度分布（可与 Graphify 的图统计同口径比较）。
 *
 * 用法：
 *   node scripts/bench-graph.mjs --index <idxDir> [--build --repo <repoRoot>] [--json]
 *
 * 口径：
 *   - internal 候选 = 相对 import（./ ../）+ 命中 workspace 包名（package.json/Cargo/go.mod）的 import
 *   - resolved = 解析到索引内唯一文件；ambiguous = 多候选（不连边）；internalUnresolved = 内部候选但没解析
 *   - external = npm/node 内置等外部依赖（不进分母）
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDescriptors } from '../src/engine/descriptors.js'
import { descriptorFor, resolveEdge, matchPackageSpec, isNonCodeSpec } from '../src/engine/importpath.js'
import { buildIndex } from '../src/engine/build.js'
import { loadIndex } from '../src/engine/search.js'
import { buildDependencyGraph } from '../src/engine/impact.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LANGS = path.join(HERE, '..', 'src', 'engine', 'languages')

function parseArgs(argv) {
  const out = { index: '', repo: '', build: false, json: false, calls: false, failUnder: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--index') out.index = argv[++i]
    else if (a === '--repo') out.repo = argv[++i]
    else if (a === '--build') out.build = true
    else if (a === '--json') out.json = true
    else if (a === '--calls') out.calls = true
    else if (a === '--fail-under') out.failUnder = Number(argv[++i])
  }
  return out
}

async function readJsonl(p) {
  const rows = []
  const text = await fsp.readFile(p, 'utf8')
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { rows.push(JSON.parse(t)) } catch { /* skip */ }
  }
  return rows
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.index) {
    console.error('用法：node scripts/bench-graph.mjs --index <idxDir> [--build --repo <repoRoot>]')
    process.exit(2)
  }
  const index = path.resolve(args.index)
  const repo = path.resolve(args.repo || path.dirname(index))
  if (args.build) await buildIndex({ repoRoot: repo, outDir: index, writeSkill: false, quiet: true })
  // 用与检索/守卫同一个 loadIndex：它会合并 symbols.jsonl（声明）与 meta.packages（包名映射）。
  const idx = await loadIndex(index)
  const files = idx.files
  const packages = idx.packages || null
  const ds = await loadDescriptors(LANGS)
  const fileSet = new Set(files.map((f) => f.path))
  const stats = { files: files.length, packages: packages ? Object.keys(packages).length : 0, imports: 0, internal: 0, external: 0, extracted: 0, inferred: 0, ambiguous: 0, internalUnresolved: 0 }
  for (const f of files) {
    const desc = descriptorFor(f.path, ds)
    for (const spec of f.imports || []) {
      stats.imports++
      const edge = resolveEdge(f.path, spec, desc, fileSet, { packages, aliases: idx.tsconfigs })
      const internal = !isNonCodeSpec(spec) && (String(spec).startsWith('.') || Boolean(matchPackageSpec(spec, packages)))
      if (!internal) { stats.external++; continue }
      stats.internal++
      if (!edge) { stats.internalUnresolved++; continue }
      if (edge.confidence === 'AMBIGUOUS') { stats.ambiguous++; continue }
      if (edge.confidence === 'EXTRACTED') stats.extracted++
      else stats.inferred++
    }
  }
  // 调用边统计：与 impact 默认同规则（强连接 + 类型感知；弱调用跳过）
  if (args.calls) {
    const g = buildDependencyGraph(files, ds, packages, { includeCalls: true, callMode: 'strong', aliases: idx.tsconfigs, sameType: true })
    stats.calls = g.stats.calls
    stats.callEdges = g.stats.callEdges
    stats.callTyped = g.stats.callTyped
    stats.callAmbiguous = g.stats.callAmbiguous
    stats.callUnresolved = g.stats.callUnresolved
    stats.callWeakSkipped = g.stats.callWeakSkipped
    stats.sameType = g.stats.sameType || 0
  }
  const resolved = stats.extracted + stats.inferred
  stats.resolved = resolved
  stats.internalCoveragePct = stats.internal ? Math.round((resolved / stats.internal) * 1000) / 10 : null
  stats.extractedPct = stats.internal ? Math.round((stats.extracted / stats.internal) * 1000) / 10 : null
  if (args.json) console.log(JSON.stringify({ repo, index, ...stats }, null, 2))
  else {
    console.log('依赖图基准：' + path.basename(repo))
    console.log('  索引: ' + index + '（' + stats.files + ' 文件，' + stats.packages + ' 个包名）')
    console.log('  import: ' + stats.imports + '｜内部候选 ' + stats.internal + '｜外部 ' + stats.external)
    console.log('  已解析 ' + resolved + '（EXTRACTED ' + stats.extracted + ' / INFERRED ' + stats.inferred + '）｜AMBIGUOUS ' + stats.ambiguous + '｜内部未解析 ' + stats.internalUnresolved)
    console.log('  内部边覆盖率: ' + stats.internalCoveragePct + '%（EXTRACTED 占比 ' + stats.extractedPct + '%）')
    if (args.calls) console.log('  调用边: ' + (stats.callEdges + stats.callTyped) + '（类型感知 ' + stats.callTyped + '｜弱调用跳过 ' + stats.callWeakSkipped + '｜AMBIGUOUS ' + stats.callAmbiguous + '｜未解析 ' + stats.callUnresolved + '）')
    if (args.calls) console.log('  跨仓同类型边: ' + stats.sameType)
  }
  if (args.failUnder !== null && stats.internalCoveragePct !== null && stats.internalCoveragePct < args.failUnder) {
    console.error('[bench-graph] 覆盖率 ' + stats.internalCoveragePct + '% 低于阈值 ' + args.failUnder + '%')
    process.exit(1)
  }
}

main().catch((err) => { console.error('[bench-graph] ' + (err && err.message ? err.message : String(err))); process.exit(1) })
