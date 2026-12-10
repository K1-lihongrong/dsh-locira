/**
 * C5 预编辑守卫：从 edit 工具的 new_string 里抽 import，判定是否违反 approved+E 的依赖规则。
 * 只处理「能确定」的情况；任何不确定都 fail-open（宁可放过，不可误拦）。
 */
import path from 'node:path'
import { globToRegExp, isEnforceable } from './invariants.js'

const IMPORT_PATTERNS = [
  /from\s+['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  /^\s*use\s+([A-Za-z_][\w:]*)/gm,
  /#include\s+[<"]([^">]+)[">]/g,
  /^\s*(?:from|import)\s+([A-Za-z_.][\w.]*)/gm,
]

/** 抽取新增文本中的 import 说明符（去重、稳定顺序）。 */
export function extractImports(text) {
  const out = []
  const seen = new Set()
  for (const re of IMPORT_PATTERNS) {
    for (const m of String(text || '').matchAll(re)) {
      const spec = m[1]
      if (!spec || seen.has(spec)) continue
      seen.add(spec)
      out.push(spec)
    }
  }
  return out.sort()
}

/** 相对 import → 仓库内路径（posix，无扩展名）；裸包名原样返回。 */
export function normalizeSpec(filePath, spec) {
  if (!spec || !spec.startsWith('.')) return spec
  const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
  return path.posix.normalize(path.posix.join(dir, spec)).replace(/^\.\//, '')
}

const EXT_GUESS = ['', '.ts', '.tsx', '.js', '.mjs', '.py', '.go', '.rs', '.java', '.kt', '.php', '.rb', '.cs', '.c', '.cc', '.cpp', '.h']

function matchesTo(globs, target) {
  for (const g of globs) {
    const re = globToRegExp(g)
    for (const ext of EXT_GUESS) if (re.test(target + ext)) return true
  }
  return false
}

/**
 * 判定一次编辑是否违反规则。
 * @returns null | {ruleId, from, to, severity, mode}
 */
export function checkEdit({ rules = [], filePath = '', addedText = '' } = {}) {
  if (!filePath || !addedText) return null
  const specs = extractImports(addedText)
  if (specs.length === 0) return null
  for (const rule of rules) {
    if (!isEnforceable(rule)) continue // 只有 approved + E 才参与
    if (rule.kind !== 'forbidden_dependency' && rule.kind !== 'layer_direction') continue
    if (!(rule.from || []).some((g) => globToRegExp(g).test(filePath))) continue
    if ((rule.exempt || []).some((g) => globToRegExp(g).test(filePath))) continue
    for (const spec of specs) {
      const target = normalizeSpec(filePath, spec)
      if (matchesTo(rule.to || [], target)) {
        return { ruleId: rule.id, from: filePath, to: target, severity: rule.severity, mode: rule.kind }
      }
    }
  }
  return null
}

/** 守卫提示文本（确定性）。 */
export function guardMessage(violation) {
  return '[locira] 违反约束 ' + violation.ruleId + '：' + violation.from + ' → ' + violation.to + '（仅 approved + E 级规则参与拦截）'
}
