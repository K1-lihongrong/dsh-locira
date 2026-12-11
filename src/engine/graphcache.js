/**
 * 依赖图缓存（v0.40）：把 import + 调用边序列化成 .locira/graph.json，
 * 让 impact / CLI / 面板复用，而不是每次重建。
 * 失效条件：schemaVersion 变化，或 meta.filesJsonlDigest 与缓存不一致。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { buildDependencyGraph } from './impact.js'

export const GRAPH_SCHEMA_VERSION = 2

export function graphPath(indexDir) {
  return path.join(indexDir, 'graph.json')
}

/** 把 forward 邻接 + 边类型序列化成稳定 JSON（文件相对路径排序）。 */
export function serializeGraph(graph, filesDigest) {
  const types = graph.edgeTypes instanceof Map ? graph.edgeTypes : new Map()
  const rows = []
  for (const [from, set] of [...graph.forward.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    for (const to of [...set].sort()) rows.push([from, to, types.get(from + '\u0000' + to) || 'import'])
  }
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    filesDigest: String(filesDigest || ''),
    unresolved: graph.unresolved || 0,
    stats: graph.stats || {},
    files: graph.fileSet ? graph.fileSet.size : 0,
    edges: rows,
  }
}

export async function saveGraph(indexDir, graph, filesDigest) {
  const p = graphPath(indexDir)
  await fsp.writeFile(p, JSON.stringify(serializeGraph(graph, filesDigest)), 'utf8')
  return p
}

/** 读缓存；schema 或 filesDigest 不匹配返回 null。 */
export async function readGraph(indexDir, filesDigest) {
  const p = graphPath(indexDir)
  let data
  try { data = JSON.parse(await fsp.readFile(p, 'utf8')) } catch { return null }
  if (!data || data.schemaVersion !== GRAPH_SCHEMA_VERSION) return null
  if (String(data.filesDigest || '') !== String(filesDigest || '')) return null
  if (!Array.isArray(data.edges)) return null
  const forward = new Map()
  const reverse = new Map()
  const fileSet = new Set()
  const edgeTypes = new Map()
  for (const row of data.edges) {
    if (!Array.isArray(row) || row.length < 2) continue
    const [from, to, type] = row
    if (!forward.has(from)) forward.set(from, new Set())
    forward.get(from).add(to)
    if (!reverse.has(to)) reverse.set(to, new Set())
    reverse.get(to).add(from)
    fileSet.add(from)
    fileSet.add(to)
    edgeTypes.set(from + '\u0000' + to, type || 'import')
  }
  const graph = { forward, reverse, fileSet, edges: data.edges.length, unresolved: data.unresolved || 0, stats: data.stats || {}, edgeTypes }
  return { graph, cached: true, file: p }
}

/** 优先读缓存，缺失/失效时重建并写回。 */
export async function loadOrBuildGraph(indexDir, idx, descriptors, options = {}) {
  let meta = {}
  try { meta = JSON.parse(await fsp.readFile(path.join(indexDir, 'meta.json'), 'utf8')) } catch { meta = {} }
  const digest = String(meta.filesJsonlDigest || '') + ':' + String(meta.tsconfigDigest || '')
  const wantAll = options.callMode === 'all'
  // 缓存只保存默认（strong）图：--calls-all 是放宽查询，不写回缓存。
  if (!options.rebuild && !wantAll) {
    const cached = await readGraph(indexDir, digest)
    if (cached) return cached
  }
  const graph = buildDependencyGraph(idx.files, descriptors, idx.packages, {
    includeCalls: true,
    callMode: wantAll ? 'all' : 'strong',
    aliases: idx.tsconfigs || null,
    sameType: true,
  })
  const file = wantAll ? null : await saveGraph(indexDir, graph, digest)
  return { graph, cached: false, file }
}

/** 图的统计（供 CLI/面板展示）。 */
export function graphStats(graph) {
  const types = graph.edgeTypes instanceof Map ? graph.edgeTypes : new Map()
  const byType = {}
  for (const type of types.values()) byType[type] = (byType[type] || 0) + 1
  return {
    files: graph.fileSet ? graph.fileSet.size : 0,
    edges: graph.edgeTypes instanceof Map ? graph.edgeTypes.size : (graph.edges || 0),
    byType,
    unresolved: graph.unresolved || 0,
    engine: graph.stats || {},
  }
}
