/**
 * import 说明符 → 仓库内路径（语言无关的解析器）。
 *
 * 语言知识全部来自描述符的 `resolve` 块，本文件不出现任何具体语言名：
 *   "resolve": {
 *     "sep": "::",                                     // 说明符分隔符（默认 '::'）
 *     "rules": [                                       // 前缀 → 基准目录，按顺序首个命中生效
 *       { "match": "^crate::", "base": "crate", "marker": "Cargo.toml", "sub": "src" },
 *       { "match": "^super::", "base": "parent" },
 *       { "match": "^self::",  "base": "dir" }
 *     ],
 *     "exts": [".rs", "/mod.rs"]                       // 候选后缀（拼接在路径后面逐个试）
 *   }
 *
 * base 取值：
 *   crate  —— 用索引文件清单向上找含 marker 的目录（找不到 → 不猜）；可再拼 sub
 *   root   —— 固定前缀（sub）
 *   parent —— 该文件所在目录（父模块）
 *   dir    —— 该文件所在目录
 * 没有 resolve 的语言退回「相对路径」规则；裸包名原样返回（不当作仓库内文件）。
 *
 * 两个用途共用同一套语言知识：
 *   - resolveSpecPath：只求路径，不要求文件存在（C5 守卫匹配 from/to glob 用）；
 *   - resolveSpecFile：要求索引里确实存在该文件（check/impact 求依赖边用）。
 */

import path from 'node:path'

const DEFAULT_EXTS = [
  '', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue',
  '.py', '.go', '.rs', '.java', '.kt', '.php', '.rb', '.cs', '.swift', '.scala', '.dart',
  '.c', '.cc', '.cpp', '.h',
  '/index.js', '/index.ts', '/index.jsx', '/index.tsx', '/mod.rs', '/__init__.py', '/index.go',
]

/** 扩展名 → 描述符（大小写不敏感；无扩展名或未登记返回 null）。 */
export function descriptorFor(filePath, ds) {
  if (!ds || !ds.byExt || typeof ds.byExt.get !== 'function') return null
  const p = String(filePath || '')
  const dot = p.lastIndexOf('.')
  const slash = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (dot <= slash + 1) return null
  return ds.byExt.get(p.slice(dot + 1).toLowerCase()) || null
}

export function dirOf(filePath) {
  const i = String(filePath || '').lastIndexOf('/')
  return i === -1 ? '' : filePath.slice(0, i)
}

function joinBase(base, rest) {
  const norm = path.posix.normalize(base ? path.posix.join(base, rest) : rest)
  return norm.replace(/^\.\//, '').replace(/\/+$/, '')
}

/**
 * 沿编辑文件逐级向上找含 marker 的目录。
 * marker 只用来定位「这个文件属于哪个 crate/包」，找不到就不猜。
 */
function markerRoot(filePath, marker, files) {
  const m = String(marker || '')
  if (!m || !files || typeof files.has !== 'function') return null
  let dir = dirOf(filePath)
  for (;;) {
    if (files.has(dir ? dir + '/' + m : m)) return dir
    if (!dir) return null
    dir = dirOf(dir)
  }
}

function baseOf(rule, filePath, files) {
  const kind = rule && rule.base
  if (kind === 'root') return String(rule.sub || '').replace(/^\/+/, '')
  if (kind === 'crate') {
    const root = markerRoot(filePath, rule.marker, files)
    if (root === null) return null
    const sub = String(rule.sub || '').replace(/^\/+/, '')
    return sub ? joinBase(root, sub) : root
  }
  if (kind === 'parent' || kind === 'dir') return dirOf(filePath)
  return null
}

/**
 * 拆分说明符：返回 null（没有规则命中，按裸包名/相对路径处理）
 * 或 { base, segs }；base 为 null 表示「规则命中了但无法精确判定」→ 调用方不猜。
 */
export function moduleBase(filePath, spec, desc, files) {
  const resolve = desc && desc.resolve
  const rules = resolve && Array.isArray(resolve.rules) ? resolve.rules : null
  if (!rules) return null
  const s = String(spec || '')
  const sep = resolve.sep || '::'
  for (const rule of rules) {
    if (!rule || typeof rule.match !== 'string') continue
    let m
    try {
      m = s.match(new RegExp(rule.match))
    } catch {
      continue
    }
    if (!m) continue
    const rest = s.slice(m[0].length)
    // 前缀重复（多级父级等）：不猜。
    try {
      if (new RegExp(rule.match).test(rest)) return { base: null }
    } catch {
      return { base: null }
    }
    const base = baseOf(rule, filePath, files)
    if (base === null) return { base: null }
    return { base, segs: rest.split(sep).map((x) => x.trim()).filter(Boolean) }
  }
  return null
}

/** 说明符 → 仓库内路径（不要求文件存在）；无法判定返回 null。 */
export function resolveSpecPath(fromPath, spec, desc, files) {
  const s = String(spec || '')
  if (!s) return null
  const mod = moduleBase(fromPath, s, desc, files)
  if (mod) {
    if (!mod.base) return null
    return mod.segs.length ? joinBase(mod.base, mod.segs.join('/')) : mod.base
  }
  if (s.startsWith('.')) return joinBase(dirOf(fromPath), s)
  return s
}


// ---------- v0.39：包名解析 + 扩展名回退 + 边置信度 ----------

/** 扩展名别名（ESM TS 项目 import './x.js' 实际是 x.ts 等）。 */
const EXT_ALIASES = {
  js: ['ts', 'tsx', 'jsx', 'mts', 'cts'],
  jsx: ['tsx'],
  mjs: ['mts'],
  cjs: ['cts'],
}

function uniq(list) {
  const seen = new Set()
  const out = []
  for (const x of list) if (x && !seen.has(x)) { seen.add(x); out.push(x) }
  return out
}

/**
 * 在索引文件集合里探测候选：先精确匹配（含描述符声明的后缀与 index 候选），
 * 再试扩展名别名（ESM TS 的 .js→.ts 等）。返回 { exact, alias } 两组去重路径。
 */
function probeCandidates(probes, exts, files) {
  const exact = []
  const alias = []
  for (const p of probes) {
    for (const ext of exts) {
      const f = p + ext
      if (files.has(f)) exact.push(f)
    }
    const m = String(p).match(/\.(js|jsx|mjs|cjs)$/)
    if (m) {
      const stem = p.slice(0, -m[0].length)
      for (const a of EXT_ALIASES[m[1]] || []) {
        const f = stem + '.' + a
        if (files.has(f)) alias.push(f)
      }
    }
  }
  return { exact: uniq(exact), alias: uniq(alias) }
}

function extsFor(desc) {
  return Array.isArray(desc && desc.resolve && desc.resolve.exts) ? desc.resolve.exts : DEFAULT_EXTS
}

/** 非代码资源（图片/字体/样式/媒体）：不参与依赖图统计，也不算解析失败。 */
const NON_CODE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'webm', 'wav', 'ogg', 'pdf', 'zip', 'gz', 'tar', 'css', 'scss', 'sass', 'less', 'styl', 'html', 'htm'])
export function isNonCodeSpec(spec) {
  const s = String(spec || '')
  const dot = s.lastIndexOf('.')
  if (dot === -1) return false
  const ext = s.slice(dot + 1).toLowerCase().split('?')[0]
  return NON_CODE_EXTS.has(ext)
}

/** 包导出目标 → 源码候选：exports 常指向 lib/ 构建产物，按约定回推 src/。 */
function sourceProbes(dir, target) {
  const t = String(target || '').replace(/^\.\//, '')
  if (!t) return []
  const out = [joinBase(dir, t)]
  if (t.endsWith('.d.ts')) out.push(joinBase(dir, t.replace(/\.d\.ts$/, '.ts')))
  else if (t.endsWith('.js')) out.push(joinBase(dir, t.replace(/\.js$/, '.ts')), joinBase(dir, t.replace(/\.js$/, '.tsx')))
  if (t.startsWith('lib/types/')) {
    const rest = t.slice('lib/types/'.length).replace(/\.d\.ts$/, '').replace(/\.js$/, '')
    out.push(joinBase(dir, 'src/' + rest + '.ts'), joinBase(dir, 'src/' + rest + '.tsx'))
  } else if (t.startsWith('lib/')) {
    const rest = t.slice('lib/'.length).replace(/\.js$/, '').replace(/\.d\.ts$/, '')
    out.push(joinBase(dir, 'src/' + rest + '.ts'), joinBase(dir, 'src/' + rest + '.tsx'))
  }
  return out
}

/**
 * tsconfig/jsconfig 的 paths 别名（v0.40）：按文件最近的配置作用域解析。
 * aliases: [{dir, baseUrl, paths:[{pattern,targets}]}]
 */
export function aliasProbes(fromPath, spec, aliases) {
  if (!Array.isArray(aliases) || aliases.length === 0) return null
  const s = String(spec || '')
  let best = null
  for (const a of aliases) {
    if (!a || !Array.isArray(a.paths) || a.paths.length === 0) continue
    const dir = String(a.dir || '')
    const inScope = dir === '' || fromPath.startsWith(dir + '/') || fromPath === dir
    if (!inScope) continue
    if (!best || dir.length > String(best.dir || '').length) best = a
  }
  if (!best) return null
  const baseDir = joinBase(String(best.dir || ''), String(best.baseUrl || '.'))
  for (const entry of best.paths) {
    const pattern = String(entry.pattern || '')
    const targets = Array.isArray(entry.targets) ? entry.targets : []
    if (!pattern || targets.length === 0) continue
    const star = pattern.indexOf('*')
    let mid = ''
    if (star === -1) {
      if (s !== pattern) continue
    } else {
      const pre = pattern.slice(0, star)
      const post = pattern.slice(star + 1)
      if (!s.startsWith(pre) || !s.endsWith(post) || s.length < pre.length + post.length) continue
      mid = s.slice(pre.length, s.length - post.length)
    }
    const probes = []
    for (const t of targets) probes.push(joinBase(baseDir, String(t).replace('*', mid)))
    return probes
  }
  return null
}

/** 按 package.json exports/main 映射出候选路径（支持 '*' 子路径模式）。 */
function exportProbes(entry, rest) {
  const map = entry && entry.map && typeof entry.map === 'object' ? entry.map : null
  if (!map) return []
  const key = rest ? './' + rest : '.'
  const out = []
  for (const [k, target] of Object.entries(map)) {
    if (typeof target !== 'string') continue
    if (k === key) { out.push(...sourceProbes(entry.dir, target)); continue }
    const star = k.indexOf('*')
    if (star === -1) continue
    const pre = k.slice(0, star)
    const post = k.slice(star + 1)
    if (key.startsWith(pre) && key.endsWith(post) && key.length >= pre.length + post.length) {
      const mid = key.slice(pre.length, key.length - post.length)
      out.push(...sourceProbes(entry.dir, target.replace('*', mid)))
    }
  }
  return out
}

/** 说明符 → 包名前缀匹配（最长优先）。packages: {name: [{dir,kind}] | string[]} */
export function matchPackageSpec(spec, packages) {
  if (!packages || typeof packages !== 'object') return null
  const s = String(spec || '')
  let best = null
  for (const name of Object.keys(packages)) {
    if (!name) continue
    if (s === name || s.startsWith(name + '/')) {
      if (!best || name.length > best.length) best = name
    }
  }
  if (!best) return null
  const raw = packages[best]
  const entries = (Array.isArray(raw) ? raw : [raw]).map((e) => (typeof e === 'string' ? { dir: e, kind: 'package' } : e)).filter((e) => e && typeof e.dir === 'string')
  if (entries.length === 0) return null
  return { name: best, entries, rest: s.slice(best.length).replace(/^\/+/, '') }
}

/**
 * 解析一条 import，返回带置信度的边：
 *   { target, confidence: 'EXTRACTED'|'INFERRED', via: 'relative'|'descriptor'|'package' } 或 null / { candidates, confidence:'AMBIGUOUS' }
 * 规则：只在唯一目标时连边；多候选 → AMBIGUOUS（不给 target，调用方不得据此判违规）。
 * @param {string} fromPath - 导入方仓库内路径。
 * @param {string} spec - import 说明符。
 * @param {object} desc - 导入方语言的描述符（可为 null）。
 * @param {Set<string>} files - 索引内文件集合。
 * @param {{packages?:object}} [options] - 包名映射（meta.packages）。
 */
export function resolveEdge(fromPath, spec, desc, files, options = {}) {
  const s = String(spec || '')
  if (!s || !files || typeof files.has !== 'function') return null
  const exts = extsFor(desc)

  const requireFile = options.requireFile !== false
  const mod = moduleBase(fromPath, s, desc, files)
  if (mod) {
    if (!mod.base) return null
    const probes = []
    if (mod.segs.length === 0) probes.push(mod.base)
    else for (let cut = mod.segs.length; cut >= 1; cut--) probes.push(joinBase(mod.base, mod.segs.slice(0, cut).join('/')))
    return pick(probes, exts, files, 'descriptor', requireFile)
  }
  if (s.startsWith('.')) {
    return pick([joinBase(dirOf(fromPath), s)], exts, files, 'relative', requireFile)
  }
  const pkg = matchPackageSpec(s, options.packages)
  if (!pkg) {
    // tsconfig paths 别名（@/x、~/* 等）
    const aliased = aliasProbes(fromPath, s, options.aliases)
    if (aliased) return pick(aliased, exts, files, 'alias', requireFile)
    return null // 外部包：不猜
  }
  // 包入口约定：直接路径 + src/ + lib/（多数 TS monorepo 的包根是 src/index.ts）。
  const probes = []
  for (const e of pkg.entries) {
    probes.push(...exportProbes(e, pkg.rest))
    if (pkg.rest) {
      probes.push(joinBase(e.dir, pkg.rest))
      probes.push(joinBase(e.dir, 'src/' + pkg.rest))
      probes.push(joinBase(e.dir, 'lib/' + pkg.rest))
    } else {
      probes.push(e.dir)
      probes.push(joinBase(e.dir, 'src/index'))
      probes.push(joinBase(e.dir, 'lib/index'))
      probes.push(joinBase(e.dir, 'src'))
      probes.push(joinBase(e.dir, 'lib'))
    }
  }
  return pick(probes, exts, files, 'package', requireFile)
}

function pick(probes, exts, files, via, requireFile = true) {
  // 守卫场景（requireFile:false）：只求路径，不要求文件存在——新建文件/未索引文件也要能判。
  if (!requireFile) return probes.length ? { target: probes[0], confidence: 'INFERRED', via } : null
  const { exact, alias } = probeCandidates(probes, exts, files)
  if (exact.length === 1) return { target: exact[0], confidence: 'EXTRACTED', via }
  if (exact.length > 1) return { candidates: exact, confidence: 'AMBIGUOUS', via }
  if (alias.length === 1) return { target: alias[0], confidence: 'INFERRED', via }
  if (alias.length > 1) return { candidates: alias, confidence: 'AMBIGUOUS', via }
  return null
}

/** 说明符 → 索引里确实存在的文件路径（逐级截断 + 候选后缀）；解析不到返回 null。 */
export function resolveSpecFile(fromPath, spec, desc, files, options = {}) {
  const edge = resolveEdge(fromPath, spec, desc, files, options)
  return edge && edge.target ? edge.target : null
}
