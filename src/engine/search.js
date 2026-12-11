/**
 * 检索：把索引文件读进内存，BM25（带文档长度归一 + 声明名加成）打分，产出「阅读清单」。
 * 分析器（splitWords/stem/STOP）与声明加成沿用 v0 检索工具的口径（2026-12 检索基准验证），
 * 纯函数式、确定性输出：同一索引 + 同一 query → 同一结果。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const STOP = new Set(
  ('the a an how where what does do doing did done when which and or to of in for on is are was were be been being it its this that these those with i we you your our us my me he she his her they them their there here can should could would will shall may might must have has had not no but so than then also any all both each more most other some such only own same too very just about over under into onto upon from by as at if while because between during before after above below up down out off again further once why whom whose am').split(/\s+/)
)
const FIELD_WEIGHT = { symbols: 4.0, tests: 3.0, path: 2.5, doc: 1.5, imports: 1.0, brief: 0.6 }
const K1 = 1.2
const B = 0.75
const DECL_BONUS = 0.6
const EXPORTED_BONUS = 0.4

/** 拆分标识符：camelCase / snake_case / kebab-case / 路径分隔（不做词形还原）。 */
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

export function splitWords(input) {
  if (input === null || input === undefined || input === '') return []
  return String(input)
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
}

const REPLACEMENTS = [['ization', 'iz'], ['isation', 'iz'], ['ution', 'ute'], ['ction', 'ct'], ['ition', '']]
const DELETIONS = [
  ['ational', 3], ['ation', 3], ['ments', 3], ['ment', 3], ['ness', 3], ['ingly', 3], ['ings', 3],
  ['ing', 2], ['edly', 3], ['ed', 2], ['ers', 3], ['er', 3], ['ance', 3], ['ence', 3], ['able', 3], ['ible', 3], ['ly', 3],
]

/** 确定性轻量词形还原：execution/execute/executing、provider/provides/providers 落到同一词。 */
export function stem(word) {
  let s = word
  if (s.length <= 3) return s
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y'
  else if (s.endsWith('sses')) s = s.slice(0, -2)
  else if (s.endsWith('s') && s.length > 3 && !/(?:us|ss|ics)$/.test(s)) s = s.slice(0, -1)
  for (const [suffix, replacement] of REPLACEMENTS) {
    if (s.endsWith(suffix) && s.length - suffix.length >= 2) {
      s = s.slice(0, -suffix.length) + replacement
      break
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let hit = false
    for (const [suffix, minLeft] of DELETIONS) {
      if (s.endsWith(suffix) && s.length - suffix.length >= minLeft) {
        s = s.slice(0, -suffix.length)
        hit = true
        break
      }
    }
    if (!hit) break
  }
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1)
  if (s.length > 3 && /([bcdfgklmnprstvz])\1$/.test(s)) s = s.slice(0, -1)
  return s
}

/** 索引与查询共用的分析器：splitWords → 去停用词 → 词形还原。 */
export function analyze(text) {
  const out = []
  for (const word of splitWords(text)) {
    const raw = word.toLowerCase()
    if (raw.length < 2 || STOP.has(raw)) continue
    const st = stem(raw)
    if (st.length < 2 || STOP.has(st)) continue
    out.push(st)
  }
  return out
}

function pushTokens(list, weight, state) {
  for (const item of list) {
    for (const t of analyze(item)) {
      state.bag[t] = (state.bag[t] || 0) + weight
      state.len += 1
    }
  }
  return state
}

/** 声明名里命中的「不同查询词」数（heading/section/title 不算，避免 markdown 标题刷加成）。 */
function declHits(file, queryTerms, idf) {
  // 选「idf 加权命中」最高的声明名排序（why 用前 3 个），命中词数给加成（与 v0 检索工具口径一致）。
  const ranked = []
  let bestHits = 0
  let bestExported = false
  for (const d of file.decls || []) {
    if (!d || !d.name) continue
    if (/^(heading|section|title)$/i.test(String(d.kind || ''))) continue
    const seen = new Set()
    let hits = 0
    let score = 0
    for (const t of analyze(d.name)) {
      if (seen.has(t)) continue
      seen.add(t)
      if (!queryTerms.includes(t)) continue
      hits++
      score += idf.get(t) || 0
    }
    if (hits > bestHits) {
      bestHits = hits
      bestExported = d.exported === true
    } else if (hits === bestHits && hits > 0 && d.exported === true) {
      bestExported = true
    }
    if (score > 0) ranked.push({ d, score })
  }
  ranked.sort((a, b) => b.score - a.score || (a.d.line - b.d.line))
  return { bestHits, bestExported, ranked }
}

/**
 * 从 files.jsonl + symbols.jsonl（+ modules.json/meta.json）构建内存索引。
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
  // 模块 brief（modules.json）：给同模块文件一点语义上下文（权重 0.6，与 v0 检索工具一致）
  let briefByModule = null
  try {
    const mods = JSON.parse(await fsp.readFile(path.join(indexDir, 'modules.json'), 'utf8'))
    const list = Array.isArray(mods) ? mods : (mods && Array.isArray(mods.modules) ? mods.modules : [])
    briefByModule = new Map()
    for (const m of list) if (m && typeof m.id === 'string' && typeof m.brief === 'string') briefByModule.set(m.id, m.brief)
  } catch {
    /* 旧索引没有 modules.json */
  }
  const bags = []
  const docLen = new Float64Array(files.length)
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const derived = declsByPath.get(f.path)
    const decls = derived || (Array.isArray(f.decls) ? f.decls : [])
    f.decls = decls
    f.exports = decls.filter((d) => d.exported).map((d) => ({ name: d.name, kind: d.kind, line: d.line, end: d.end }))
    const state = { bag: {}, len: 0 }
    // 路径去掉扩展名、分隔符转空格（与 v0 检索工具口径一致）
    const pathText = f.path.replace(/\.[A-Za-z0-9]{1,6}$/, '').replace(/[\\/]+/g, ' ')
    const symbolNames = []
    const headingNames = []
    for (const d of decls || []) {
      if (!d || !d.name) continue
      if (/^(heading|section|title)$/i.test(String(d.kind || ''))) headingNames.push(d.name)
      else symbolNames.push(d.name)
    }
    pushTokens([pathText], FIELD_WEIGHT.path, state)
    pushTokens(symbolNames, FIELD_WEIGHT.symbols, state)
    pushTokens(f.testTitles || [], FIELD_WEIGHT.tests, state)
    if (f.doc) pushTokens([f.doc], FIELD_WEIGHT.doc, state)
    pushTokens(headingNames, FIELD_WEIGHT.doc, state)
    pushTokens(f.imports || [], FIELD_WEIGHT.imports, state)
    if (briefByModule && f.module && briefByModule.has(f.module)) pushTokens([briefByModule.get(f.module)], FIELD_WEIGHT.brief, state)
    bags.push(state.bag)
    docLen[i] = state.len
  }
  const df = new Map()
  for (const bag of bags) for (const term of Object.keys(bag)) df.set(term, (df.get(term) || 0) + 1)
  let lenSum = 0
  for (let i = 0; i < docLen.length; i++) lenSum += docLen[i]
  const avgdl = Math.max(1, lenSum / Math.max(1, files.length))
  // 包名/别名映射（v0.39/v0.40）：旧索引缺字段时只用相对路径。
  let packages = null
  let tsconfigs = null
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(indexDir, 'meta.json'), 'utf8'))
    if (meta && meta.packages && typeof meta.packages === 'object') packages = meta.packages
    if (Array.isArray(meta && meta.tsconfigs)) tsconfigs = meta.tsconfigs
  } catch {
    /* 旧索引 */
  }
  return { indexDir, files, bags, df, n: files.length, docLen, avgdl, packages, tsconfigs }
}

function readDeclRange(file, primary) {
  const total = Math.max(1, file.lines || (primary && primary.end) || 1)
  if (!primary) return [1, Math.min(60, total)]
  const start = Math.max(1, primary.line - 8)
  const end = Math.min(total, (primary.end || primary.line + 30) + 8)
  const span = Math.min(120, Math.max(60, end - start + 1))
  return [start, Math.max(start, Math.min(total, start + span - 1))]
}

/** 查询 → 阅读清单。确定性：分数降序、同分 path 字典序。 */
export function find(idx, query, opts = {}) {
  const top = Math.min(Math.max(opts.top || 5, 1), 10)
  const budget = Math.max(1, opts.budgetTokens || 300)
  const queryTerms = [...new Set(analyze(query))]
  if (queryTerms.length === 0 || idx.n === 0) {
    return { query, plan: [], terms: queryTerms, tokens: 0 }
  }
  const idf = new Map()
  for (const t of queryTerms) {
    const d = idx.df.get(t) || 0
    idf.set(t, Math.log(1 + (idx.n - d + 0.5) / (d + 0.5)))
  }
  const scored = []
  for (let i = 0; i < idx.n; i++) {
    const bag = idx.bags[i]
    const norm = 1 - B + B * (idx.docLen[i] / idx.avgdl)
    let score = 0
    for (const term of queryTerms) {
      const w = bag[term]
      if (!w) continue
      score += idf.get(term) * ((w * (K1 + 1)) / (w + K1 * norm))
    }
    if (score > 0) {
      const { bestHits, bestExported, ranked } = declHits(idx.files[i], queryTerms, idf)
      if (bestHits > 0) score += bestHits * DECL_BONUS + (bestExported ? EXPORTED_BONUS : 0)
      scored.push({ i, score, ranked })
    }
  }
  scored.sort((a, b) => b.score - a.score || (idx.files[a.i].path < idx.files[b.i].path ? -1 : 1))
  const plan = []
  let tokens = 0
  for (const { i, score, ranked } of scored) {
    const file = idx.files[i]
    const names = ranked.slice(0, 3).map((r) => r.d.name)
    const bestDecl = ranked.length ? ranked[0].d : null
    const why = names.length ? 'symbol ' + names.join(' / ') : 'path ' + file.path
    const est = Math.max(1, Math.round((file.path.length + why.length + 60) / 3.5))
    if (tokens + est > budget && plan.length > 0) break
    plan.push({
      path: file.path,
      lines: readDeclRange(file, bestDecl),
      kind: bestDecl ? 'symbol' : 'path',
      why,
      score: Math.round(score * 1000) / 1000,
    })
    tokens += est
    if (plan.length >= top) break
  }
  return { query, plan, terms: queryTerms, tokens }
}

/** 确定性文本渲染（进模型上下文前必须稳定）。 */
export function renderPlan(result) {
  const lines = ['locira find: ' + result.query]
  if (result.plan.length === 0) {
    lines.push('（无命中；可退回 grep 或放宽关键词）')
  } else {
    for (const p of result.plan) lines.push('- ' + p.path + ':' + p.lines[0] + '-' + p.lines[1] + '  [' + p.kind + '] ' + p.why)
    lines.push('（共 ' + result.plan.length + ' 条，约 ' + result.tokens + ' token；需要细节请按行区间读源码）')
  }
  return lines.join('\n')
}

/** 渲染摘要（用于零 diff / 缓存断言）。 */
export function digest(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}
