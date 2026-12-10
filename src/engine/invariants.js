/**
 * 不变量（约束）引擎：加载、校验、状态机、依赖规则求值。
 * 纯函数，无宿主依赖。
 *
 * 审批权（V3 §3.3）：只有 status=approved 且 conf=E 的规则可作硬门禁；
 * draft/reviewing 只能警告；superseded/obsolete 不参与。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

export const RULE_STATUS = ['draft', 'reviewing', 'approved', 'superseded', 'obsolete']
export const CONF_LEVELS = ['E', 'I', 'U']
export const RULE_KINDS = ['forbidden_dependency', 'layer_direction', 'required_interface', 'ownership']
export const SEVERITIES = ['error', 'warn', 'info']

function asArray(v) {
  if (v === undefined || v === null) return []
  return Array.isArray(v) ? v : [v]
}

/** 校验单条规则；返回 { ok, rule, errors }。 */
export function validateRule(raw, index = 0) {
  const errors = []
  const r = raw && typeof raw === 'object' ? raw : {}
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `rule_${index}`
  if (typeof r.id !== 'string' || !r.id.trim()) errors.push(`${id}: 缺少 id`)
  const kind = typeof r.kind === 'string' ? r.kind : ''
  if (!RULE_KINDS.includes(kind)) errors.push(`${id}: 未知 kind '${kind}'`)
  const from = asArray(r.from).filter((x) => typeof x === 'string' && x)
  const to = asArray(r.to).filter((x) => typeof x === 'string' && x)
  if (kind === 'forbidden_dependency' && (from.length === 0 || to.length === 0)) {
    errors.push(`${id}: forbidden_dependency 需要 from 与 to`)
  }
  const status = RULE_STATUS.includes(r.status) ? r.status : 'draft'
  const conf = CONF_LEVELS.includes(r.conf) ? r.conf : 'I'
  const severity = SEVERITIES.includes(r.severity) ? r.severity : 'warn'
  if (status === 'approved' && !r.verified_by) errors.push(`${id}: approved 必须有 verified_by`)
  return {
    ok: errors.length === 0,
    errors,
    rule: {
      id,
      kind,
      from,
      to,
      severity,
      conf,
      status,
      verified_by: typeof r.verified_by === 'string' ? r.verified_by : '',
      approved_at: typeof r.approved_at === 'string' ? r.approved_at : '',
      origin: r.origin && typeof r.origin === 'object' ? r.origin : null,
      supersedes: asArray(r.supersedes),
      exempt: asArray(r.exempt).filter((x) => typeof x === 'string' && x),
      reason: typeof r.reason === 'string' ? r.reason : '',
    },
  }
}

/** 解析 invariants.json 文本；返回规则与警告（非法规则降级/丢弃，不抛错）。 */
export function parseInvariants(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    return { version: null, rules: [], warnings: ['invariants.json 不是合法 JSON：' + err.message] }
  }
  const rawRules = Array.isArray(data?.rules) ? data.rules : []
  const rules = []
  const warnings = []
  rawRules.forEach((raw, i) => {
    const { ok, rule, errors } = validateRule(raw, i)
    if (!ok) warnings.push(...errors)
    if (ok) rules.push(rule)
  })
  const ids = new Set()
  for (const r of rules) {
    if (ids.has(r.id)) warnings.push(`重复规则 id：${r.id}（后者覆盖前者）`)
    ids.add(r.id)
  }
  return { version: data?.version ?? 1, rules, warnings }
}

/** 从索引目录读取 .locira/invariants.json；不存在时返回空规则。 */
export async function loadInvariantsFile(indexDir) {
  const p = path.join(indexDir, 'invariants.json')
  try {
    const text = await fsp.readFile(p, 'utf8')
    const parsed = parseInvariants(text)
    return { ...parsed, path: p, exists: true }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { version: null, rules: [], warnings: [], path: p, exists: false }
    return { version: null, rules: [], warnings: ['读取 invariants.json 失败：' + err.message], path: p, exists: false }
  }
}

/** 能否作硬门禁（deny/block）。 */
export function isEnforceable(rule) {
  return rule.status === 'approved' && rule.conf === 'E'
}

/** 参与注入/求值的规则：approved 或 reviewing（reviewing 只警告）。 */
export function activeRules(rules) {
  return rules.filter((r) => r.status === 'approved' || r.status === 'reviewing')
}

/** 极简 glob：** 跨目录，* 单段，? 单字符。 */
export function globToRegExp(glob) {
  let out = '^'
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        out += '.*'
        i++
        if (glob[i + 1] === '/') i++
      } else out += '[^/]*'
    } else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(out + '$')
}

function matchesAny(globs, candidates) {
  for (const g of globs) {
    const re = globToRegExp(g)
    for (const c of candidates) if (re.test(c)) return true
  }
  return false
}

/** 规则 glob 是否作用于某个模块（模块只有 id 与 dirs，没有逐文件清单）。 */
export function matchesModuleGlob(glob, module) {
  const id = module?.id || ''
  const dirs = module?.dirs || []
  const base = String(glob).replace(/\/\*\*$/, '')
  if (base === id) return true
  for (const d of dirs) {
    if (base === d || base.startsWith(d + '/') || d.startsWith(base + '/')) return true
  }
  if (String(glob).includes('**')) {
    const re = globToRegExp(glob)
    if (re.test(id)) return true
    for (const d of dirs) if (re.test(d)) return true
  }
  return false
}

const EXTS = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java', '.kt', '.php', '.rb', '.cs', '.swift', '.scala', '.dart', '.vue']

const RUST_PREFIX = /^(?:crate|self|super)::/

/** Rust 路径前缀模块化解析：crate::a::b / self::a / super::a。 */
function resolveRust(fromPath, spec, fileSet) {
  const m = spec.match(/^(crate|self|super)::(.+)$/)
  if (!m) return null
  const parts = m[2].split('::').filter(Boolean)
  if (parts.length === 0) return null
  const fromDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : ''
  const up = (dir, n) => { let d = dir; for (let i = 0; i < n; i++) d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '.'; return d === '.' ? '' : d }
  let base = ''
  if (m[1] === 'crate') {
    // crate 根 = 最近一级 src 目录（找不到则不猜）
    const segs = fromPath.split('/')
    const srcIdx = segs.lastIndexOf('src')
    if (srcIdx < 0) return null
    base = segs.slice(0, srcIdx + 1).join('/')
  } else if (m[1] === 'self') {
    base = fromDir
  } else {
    base = up(fromDir, 1)
  }
  const modPath = parts.join('/')
  const candidates = [
    (base ? base + '/' : '') + modPath + '.rs',
    (base ? base + '/' : '') + modPath + '/mod.rs',
    modPath + '.rs',
    modPath + '/mod.rs',
  ]
  // use 可以指向类型：尝试逐级截断（crate::config::Config → config）
  for (let cut = parts.length; cut >= 1; cut--) {
    const p = parts.slice(0, cut).join('/')
    for (const ext of ['.rs', '/mod.rs']) {
      const cand = (base ? base + '/' : '') + p + ext
      if (fileSet.has(cand)) return cand
    }
  }
  for (const cand of candidates) if (fileSet.has(cand)) return cand
  return null
}

/** 相对 import 解析到索引内的文件路径（解析不到返回 null）。 */
export function resolveImport(fromPath, spec, fileSet) {
  if (RUST_PREFIX.test(spec)) return resolveRust(fromPath, spec, fileSet)
  if (!spec.startsWith('.')) return null
  const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : ''
  const base = path.posix.normalize(path.posix.join(dir, spec))
  for (const ext of EXTS) {
    const cand = base + ext
    if (fileSet.has(cand)) return cand
  }
  for (const ext of EXTS) {
    const cand = path.posix.join(base, 'index' + ext)
    if (fileSet.has(cand)) return cand
  }
  return null
}

/**
 * 求依赖类规则。files 来自 files.jsonl（需含 path/module/imports）。
 * 返回 { violations, stats }；确定性：按 ruleId/path 排序。
 */
export function evaluateDependencyRules({ files, rules }) {
  const fileSet = new Set(files.map((f) => f.path))
  const byPath = new Map(files.map((f) => [f.path, f]))
  const violations = []
  const stats = { edgesChecked: 0, rulesEvaluated: 0, rulesSkipped: 0 }
  const active = activeRules(rules)
  for (const rule of active) {
    if (rule.kind !== 'forbidden_dependency' && rule.kind !== 'layer_direction') { stats.rulesSkipped++; continue }
    stats.rulesEvaluated++
    for (const file of files) {
      if (!Array.isArray(file.imports) || file.imports.length === 0) continue
      if (matchesAny(rule.exempt, [file.path])) continue
      if (!matchesAny(rule.from, [file.path, file.module])) continue
      const resolved = []
      for (const spec of file.imports) {
        const target = resolveImport(file.path, spec, fileSet)
        if (!target) continue
        const tf = byPath.get(target)
        if (!tf) continue
        stats.edgesChecked++
        const hit = matchesAny(rule.to, [target, tf.module])
        if (hit) resolved.push({ target, module: tf.module })
      }
      for (const r of resolved) {
        violations.push({
          ruleId: rule.id,
          kind: rule.kind,
          severity: rule.severity,
          enforceable: isEnforceable(rule),
          from: file.path,
          to: r.target,
          toModule: r.module,
          reason: rule.reason,
        })
      }
    }
  }
  violations.sort((a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1))
  return { violations, stats }
}

/** 检查结果摘要（命令与 CI 共用）。 */
export function summarize({ violations, stats, rules }) {
  const active = activeRules(rules || [])
  const errorCount = violations.filter((v) => v.severity === 'error').length
  const enforceableCount = violations.filter((v) => v.enforceable).length
  return {
    ok: errorCount === 0,
    ruleCount: rules?.length ?? 0,
    activeRuleCount: active.length,
    enforceableRuleCount: active.filter(isEnforceable).length,
    violationCount: violations.length,
    errorCount,
    enforceableViolationCount: enforceableCount,
    edgesChecked: stats?.edgesChecked ?? 0,
    rulesEvaluated: stats?.rulesEvaluated ?? 0,
    rulesSkipped: stats?.rulesSkipped ?? 0,
  }
}
