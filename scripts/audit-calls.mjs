#!/usr/bin/env node
/**
 * 调用边抽样审计：把「唯一符号名」解析出的调用边做确定性抽样，输出可核对的上下文。
 * 用法：node scripts/audit-calls.mjs --index <idxDir> [--repo <repoRoot>] [--sample 30] [--seed 1] [--json]
 * 判定辅助：strong = 调用方 import 了目标文件（静态依赖内），weak = 跨依赖的唯一同名。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadIndex } from '../src/engine/search.js'
import { loadDescriptors } from '../src/engine/descriptors.js'
import { descriptorFor, resolveEdge } from '../src/engine/importpath.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LANGS = path.join(HERE, '..', 'src', 'engine', 'languages')

function parseArgs(argv) {
  const o = { index: '', repo: '', sample: 30, seed: 1, json: false, mode: 'strong' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--index') o.index = argv[++i]
    else if (a === '--repo') o.repo = argv[++i]
    else if (a === '--sample') o.sample = Number(argv[++i])
    else if (a === '--seed') o.seed = Number(argv[++i])
    else if (a === '--json') o.json = true
    else if (a === '--mode') o.mode = argv[++i]
  }
  return o
}

function rng(seed) {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 }
}

/** 源码里 name 的第一次出现（去注释行内先简单取首个匹配行）。 */
function findLine(text, name) {
  const re = new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b')
  const lines = text.split('\\n')
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1
  return 0
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.index) { console.error('用法：node scripts/audit-calls.mjs --index <idxDir> [--repo <root>] [--sample N] [--seed N] [--json]'); process.exit(2) }
  const index = path.resolve(args.index)
  const repo = path.resolve(args.repo || path.dirname(index))
  const idx = await loadIndex(index)
  const files = idx.files
  const packages = idx.packages || null
  const ds = await loadDescriptors(LANGS)
  const fileSet = new Set(files.map((f) => f.path))
  const byPath = new Map(files.map((f) => [f.path, f]))

  // 静态 import 邻接（strong 判定）
  const importEdges = new Map()
  for (const f of files) {
    const desc = descriptorFor(f.path, ds)
    for (const spec of f.imports || []) {
      const e = resolveEdge(f.path, spec, desc, fileSet, { packages, aliases: idx.tsconfigs })
      if (!e || !e.target) continue
      if (!importEdges.has(f.path)) importEdges.set(f.path, new Set())
      importEdges.get(f.path).add(e.target)
    }
  }

  // 调用边（与 impact 相同的唯一符号名规则）
  const defs = new Map()
  for (const f of files) for (const d of f.decls || []) {
    if (!d || !d.name) continue
    if (!defs.has(d.name)) defs.set(d.name, new Set())
    defs.get(d.name).add(f.path)
  }
  const edges = []
  for (const f of files) {
    for (const name of f.calls || []) {
      const targets = defs.get(name)
      if (!targets || targets.size !== 1) continue
      const target = [...targets][0]
      if (target === f.path) continue
      const strong = (importEdges.get(f.path) || new Set()).has(target)
      edges.push({ name, from: f.path, to: target, strong })
    }
  }
  edges.sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : a.name < b.name ? -1 : 1)
  const pool = args.mode === 'weak' ? edges.filter((e) => !e.strong) : args.mode === 'all' ? edges : edges.filter((e) => e.strong)
  const rand = rng(args.seed)
  const picked = []
  const used = new Set()
  while (picked.length < Math.min(args.sample, pool.length)) {
    const i = Math.floor(rand() * pool.length)
    if (used.has(i)) continue
    used.add(i)
    picked.push(pool[i])
  }

  const rows = []
  for (const e of picked) {
    let fromText = '', toText = ''
    try { fromText = await fsp.readFile(path.join(repo, e.from), 'utf8') } catch {}
    try { toText = await fsp.readFile(path.join(repo, e.to), 'utf8') } catch {}
    const fromLine = findLine(fromText, e.name)
    const targetDecl = (byPath.get(e.to).decls || []).find((d) => d && d.name === e.name)
    const fromLines = fromText.split('\n')
    const toLines = toText.split('\n')
    rows.push({
      name: e.name,
      from: e.from,
      fromLine,
      fromText: (fromLines[fromLine - 1] || '').trim().slice(0, 110),
      to: e.to,
      toLine: targetDecl ? targetDecl.line : null,
      toText: targetDecl ? (toLines[targetDecl.line - 1] || '').trim().slice(0, 110) : '',
      strong: e.strong,
    })
  }
  const strongCount = rows.filter((r) => r.strong).length
  const summary = {
    edges: edges.length,
    strong: edges.filter((e) => e.strong).length,
    strongPct: edges.length ? Math.round((edges.filter((e) => e.strong).length / edges.length) * 1000) / 10 : 0,
    sample: rows.length,
    sampleStrong: strongCount,
  }
  if (args.json) {
    console.log(JSON.stringify({ summary, rows }, null, 2))
    return
  }
  console.log('# 调用边抽样审计（mode=' + args.mode + ' seed=' + args.seed + ' sample=' + rows.length + '）')
  console.log('边总数 ' + summary.edges + '｜强连接 ' + summary.strong + '（' + summary.strongPct + '%）｜弱连接 ' + (summary.edges - summary.strong))
  console.log('')
  console.log('| # | call | 调用方（行文本） | 目标定义（行文本） | strong |')
  console.log('|---:|---|---|---|---|')
  rows.forEach((r, i) => console.log('| ' + (i + 1) + ' | ' + r.name + ' | ' + r.from + ':' + r.fromLine + ' ' + r.fromText + ' | ' + r.to + ':' + (r.toLine ?? '?') + ' ' + r.toText + ' | ' + (r.strong ? '是' : '否') + ' |'))
}

main().catch((err) => { console.error('[audit-calls] ' + (err && err.message ? err.message : String(err))); process.exit(1) })
