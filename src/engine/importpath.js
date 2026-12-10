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

/** 说明符 → 索引里确实存在的文件路径（逐级截断 + 候选后缀）；解析不到返回 null。 */
export function resolveSpecFile(fromPath, spec, desc, files) {
  const s = String(spec || '')
  if (!s || !files || typeof files.has !== 'function') return null
  const mod = moduleBase(fromPath, s, desc, files)
  const probes = []
  if (mod) {
    if (!mod.base) return null
    if (mod.segs.length === 0) probes.push(mod.base)
    else for (let cut = mod.segs.length; cut >= 1; cut--) probes.push(joinBase(mod.base, mod.segs.slice(0, cut).join('/')))
  } else if (s.startsWith('.')) {
    probes.push(joinBase(dirOf(fromPath), s))
  } else {
    return null // 裸包名不是仓库内文件
  }
  const exts = Array.isArray(desc && desc.resolve && desc.resolve.exts) ? desc.resolve.exts : DEFAULT_EXTS
  for (const p of probes) for (const ext of exts) if (files.has(p + ext)) return p + ext
  return null
}
