/**
 * 检索：把索引文件读进内存，BM25 式打分，产出「阅读清单」。
 * 纯函数式（无宿主依赖），确定性输出：同一索引 + 同一 query → 同一结果。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const STOP = new Set('the a an and or to of in for on is are was were it this that with i you we they he she can should does do how what where which when why not no yes one two tool tools file files'.split(' '))
const FIELD_WEIGHT = { symbols: 4.0, tests: 3.0, path: 2.5, doc: 1.5, imports: 1.0 }

/** 拆分标识符：camelCase / snake_case / kebab-case / 路径分隔。 */
export function tokenize(text) {
  const out = []
  for (const raw of String(text).split(/[^A-Za-z0-9]+/)) {
    if (!raw) continue
    for (const part of raw.split(/(?<=[a-z0-9])(?=[A-Z])/)) {
      const t = part.toLowerCase()
      if (t.length >= 2 && !STOP.has(t)) out.push(t)
    }
  }
  return out
}

function bagTokens(list, weight, bag) {
  for (const item of list) {
    for (const t of tokenize(item)) bag[t] = (bag[t] || 0) + weight
  }
  return bag
}

/**
 * 从 files.jsonl + symbols.jsonl（+ modules.json）构建内存索引。
 * 声明只在 symbols.jsonl 里（v0.38 起 files.jsonl 不再内联 decls）；旧索引缺少
 * symbols.jsonl 时退回 files.jsonl 的内联字段，保证向后兼容。
 */
export async function loadIndex(indexDir) {
  const filesPath = path.join(indexDir, 'files.jsonl')
  const raw = await fsp.readFile(filesPath, 'utf8')
  const files = []
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t) continue
    let o
    try { o = JSON.parse(t) } catch { continue }
    if (!o || typeof o.path !== 'string') continue
    files.push(o)
  }
  const declsByPath = new Map()
  try {
    const rawSymbols = await fsp.readFile(path.join(indexDir, 'symbols.jsonl'), 'utf8')
    for (const line of rawSymbols.split('\n')) {
      const t = line.trim()
      if (!t) continue
      let o
      try { o = JSON.parse(t) } catch { continue }
      if (!o || typeof o.path !== 'string' || typeof o.name !== 'string') continue
      const decl = { name: o.name, kind: o.kind, line: o.line, end: o.end, exported: o.exported === true }
      const list = declsByPath.get(o.path)
      if (list) list.push(decl)
      else declsByPath.set(o.path, [decl])
    }
  } catch {
    /* 旧索引：没有 symbols.jsonl，退回内联 decls */
  }
  for (const f of files) {
    const derived = declsByPath.get(f.path)
    const decls = derived || (Array.isArray(f.decls) ? f.decls : [])
    f.decls = decls
    f.exports = decls.filter((d) => d.exported).map((d) => ({ name: d.name, kind: d.kind, line: d.line, end: d.end }))
  }
  const bags = files.map((f) => {
    const bag = {}
    bagTokens([f.path], FIELD_WEIGHT.path, bag)
    bagTokens((f.decls || []).map((d) => d.name || ''), FIELD_WEIGHT.symbols, bag)
    bagTokens((f.exports || []).map((d) => d.name || ''), FIELD_WEIGHT.symbols, bag)
    bagTokens(f.testTitles || [], FIELD_WEIGHT.tests, bag)
    if (f.doc) bagTokens([f.doc], FIELD_WEIGHT.doc, bag)
    bagTokens(f.imports || [], FIELD_WEIGHT.imports, bag)
    return bag
  })
  const df = new Map()
  for (const bag of bags) for (const term of Object.keys(bag)) df.set(term, (df.get(term) || 0) + 1)
  // 包名映射（v0.39）：npm/Cargo/Go 的 name → 目录，用于依赖解析；旧索引没有则只用相对路径。
  let packages = null
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(indexDir, 'meta.json'), 'utf8'))
    if (meta && meta.packages && typeof meta.packages === 'object') packages = meta.packages
  } catch {
    /* 旧索引：没有 packages 字段 */
  }
  let tsconfigs = null
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(indexDir, 'meta.json'), 'utf8'))
    if (Array.isArray(meta && meta.tsconfigs)) tsconfigs = meta.tsconfigs
  } catch {
    /* 旧索引：没有 tsconfigs */
  }
  return { indexDir, files, bags, df, n: files.length, packages, tsconfigs }
}

function declRange(file, queryTerms) {
  const decls = Array.isArray(file.decls) ? file.decls : []
  let best = null
  for (const d of decls) {
    if (!d || typeof d.line !== 'number') continue
    const nameTerms = new Set(tokenize(d.name || ''))
    let overlap = 0
    for (const q of queryTerms) if (nameTerms.has(q)) overlap++
    if (!best || overlap > best.overlap) best = { overlap, d }
  }
  if (best && best.overlap > 0) {
    const start = Math.max(1, best.d.line - 8)
    const end = Math.min(file.lines || best.d.end || best.d.line + 40, (best.d.end || best.d.line + 40) + 8)
    return [start, Math.max(start, Math.min(end, start + 119))]
  }
  return [1, Math.min(60, Math.max(1, file.lines || 1))]
}

/** 查询 → 阅读清单。确定性：分数降序、同分 path 字典序。 */
export function find(idx, query, opts = {}) {
  const top = Math.min(Math.max(opts.top || 5, 1), 10)
  const queryTerms = [...new Set(tokenize(query))]
  if (queryTerms.length === 0 || idx.n === 0) {
    return { query, plan: [], terms: queryTerms, tokens: 0 }
  }
  const scored = []
  for (let i = 0; i < idx.n; i++) {
    const bag = idx.bags[i]
    let score = 0
    for (const term of queryTerms) {
      const tf = bag[term]
      if (!tf) continue
      const d = idx.df.get(term) || 0
      const idf = Math.log(1 + (idx.n - d + 0.5) / (d + 0.5))
      score += (tf / (tf + 1.2)) * idf
    }
    if (score > 0) scored.push({ i, score })
  }
  scored.sort((a, b) => b.score - a.score || (idx.files[a.i].path < idx.files[b.i].path ? -1 : 1))
  const plan = []
  let tokens = 0
  for (const { i, score } of scored) {
    const file = idx.files[i]
    const lines = declRange(file, queryTerms)
    const why = whyOf(file, queryTerms)
    const est = Math.round((file.path.length + why.text.length + 60) / 3.5)
    if (tokens + est > (opts.budgetTokens || 300) && plan.length > 0) break
    plan.push({ path: file.path, lines, kind: why.kind, why: why.text, score: Math.round(score * 1000) / 1000 })
    tokens += est
    if (plan.length >= top) break
  }
  return { query, plan, terms: queryTerms, tokens }
}

function whyOf(file, queryTerms) {
  const decls = Array.isArray(file.decls) ? file.decls : []
  for (const d of decls) {
    const t = new Set(tokenize(d.name || ''))
    if (queryTerms.some((q) => t.has(q))) return { kind: 'symbol', text: 'symbol ' + d.name }
  }
  for (const t of file.testTitles || []) {
    const tt = new Set(tokenize(t))
    if (queryTerms.some((q) => tt.has(q))) return { kind: 'test', text: 'test ' + String(t).slice(0, 60) }
  }
  return { kind: 'path', text: 'path ' + file.path }
}

/** 确定性文本渲染（进模型上下文前必须稳定）。 */
export function renderPlan(result) {
  const lines = [`locira find: ${result.query}`]
  if (result.plan.length === 0) {
    lines.push('（无命中；可退回 grep 或放宽关键词）')
  } else {
    for (const p of result.plan) lines.push(`- ${p.path}:${p.lines[0]}-${p.lines[1]}  [${p.kind}] ${p.why}`)
    lines.push(`（共 ${result.plan.length} 条，约 ${result.tokens} token；需要细节请按行区间读源码）`)
  }
  return lines.join('\n')
}

/** 渲染摘要（用于零 diff / 缓存断言）。 */
export function digest(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}
