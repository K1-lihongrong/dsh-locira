/**
 * C5 预编辑守卫：从 edit 工具的 new_string 里抽 import，判定是否违反 approved+E 的依赖规则。
 *
 * v2（0.31.0）：
 * - 抽取用**索引同一份描述符提取器**（parse.js），再并上通用正则兜底
 *   （描述符未覆盖的写法，如裸 import / 动态 import，保证不丢召回）；
 * - 路径解析与 check/impact 共用 importpath.js 的描述符规则（crate::/super::/self:: 等），
 *   语言知识一律来自 descriptor JSON，本文件不出现任何语言名。
 * 只处理「能确定」的情况；任何不确定都 fail-open（宁可放过，不可误拦）。
 */
import path from 'node:path'
import { globToRegExp, isEnforceable } from './invariants.js'
import { extractImports as extractImportsByDescriptor } from './parse.js'
import { descriptorFor, resolveSpecPath, resolveEdge } from './importpath.js'

export { descriptorFor }

/** 描述符提取器的上限（守卫只看新增片段，比索引宽一些不心疼）。 */
const IMPORT_CAP = 200

const IMPORT_PATTERNS = [
  /from\s+['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  /^\s*use\s+([A-Za-z_][\w:]*)/gm,
  /#include\s+[<"]([^">]+)[">]/g,
  /^\s*(?:from|import)\s+([A-Za-z_.][\w.]*)/gm,
]

/** 抽取新增文本中的 import 说明符（通用正则；去重、稳定顺序）。 */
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

/** 去重并把通用正则留下的尾随分隔符折叠掉（'a::b::' 与 'a::b' 视为同一个说明符）。 */
function foldSpecs(list) {
  const set = new Set()
  for (const s of list) {
    const v = String(s || '').replace(/(?:::)+$/, '')
    if (v) set.add(v)
  }
  return [...set].sort()
}

/**
 * 抽取某个文件新增文本里的 import：描述符提取器 ∪ 通用正则。
 * 两者取并集是刻意的——描述符是索引的权威口径，但它可能没覆盖某些写法
 * （实测 JS 描述符不抓裸 `import './x'`），守卫不能因此丢召回。
 */
export function extractImportsFor(filePath, text, ds) {
  const generic = extractImports(text)
  const desc = descriptorFor(filePath, ds)
  if (!desc || !(desc.imports || []).length) return foldSpecs(generic)
  const specific = extractImportsByDescriptor(String(text || ''), desc, IMPORT_CAP)
  if (specific.length === 0) return foldSpecs(generic)
  return foldSpecs([...generic, ...specific])
}

/** 相对 import → 仓库内路径（posix，无扩展名）；裸包名原样返回。 */
export function normalizeSpec(filePath, spec) {
  if (!spec || !spec.startsWith('.')) return spec
  const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
  return path.posix.normalize(path.posix.join(dir, spec)).replace(/^\.\//, '')
}

/**
 * 说明符 → 仓库内路径（不要求文件存在）。解析规则见 importpath.js；
 * 无法精确判定（如多级父级 super::super::）返回 null，调用方跳过而不是猜。
 */
export function resolveSpec(filePath, spec, desc, files) {
  return resolveSpecPath(filePath, spec, desc, files)
}

const EXT_GUESS = ['', '.ts', '.tsx', '.js', '.mjs', '.py', '.go', '.rs', '.java', '.kt', '.php', '.rb', '.cs', '.c', '.cc', '.cpp', '.h']

/** 路径级匹配：守卫拿到的 target 可能没有扩展名（只求路径），目录形态与扩展名都要能命中。 */
function matchesEdgeTo(globs, target) {
  if (matchesTo(globs, target)) return true
  for (const ext of EXT_GUESS) if (ext && matchesTo(globs, target + ext)) return true
  return false
}

function matchesTo(globs, target) {
  // 目录形态（`src/pay/`）也参与匹配：`to: ['src/pay/**']` 要能命中「导入了 src/pay 这个模块」。
  const candidates = [target + '/']
  for (const ext of EXT_GUESS) candidates.push(target + ext)
  for (const g of globs) {
    const re = globToRegExp(g)
    for (const c of candidates) if (re.test(c)) return true
  }
  return false
}

/**
 * 判定一次编辑是否违反规则。
 * @returns null | {ruleId, from, to, spec, severity, mode}
 */
export function checkEdit({ rules = [], filePath = '', addedText = '', descriptors = null, files = null, packages = null, aliases = null } = {}) {
  if (!filePath || !addedText) return null
  const desc = descriptors ? descriptorFor(filePath, descriptors) : null
  // 索引路径集合（用于「向上找 marker」判 crate 根）；按需构建，只算一次。
  let fileSet = null
  const filesFor = () => {
    if (fileSet) return fileSet
    fileSet = new Set()
    for (const f of Array.isArray(files) ? files : []) fileSet.add(typeof f === 'string' ? f : (f && f.path) || '')
    return fileSet
  }
  const specs = descriptors ? extractImportsFor(filePath, addedText, descriptors) : extractImports(addedText)
  if (specs.length === 0) return null
  for (const rule of rules) {
    if (!isEnforceable(rule)) continue // 只有 approved + E 才参与
    if (rule.kind !== 'forbidden_dependency' && rule.kind !== 'layer_direction') continue
    if (!(rule.from || []).some((g) => globToRegExp(g).test(filePath))) continue
    if ((rule.exempt || []).some((g) => globToRegExp(g).test(filePath))) continue
    for (const spec of specs) {
      // 守卫只求「路径」，不要求目标文件已存在（新建文件/未索引文件也要能判）；
      // 包名按 packages 映射解析；多候选仍按 AMBIGUOUS 处理（不判，避免误拦）。
      const edge = resolveEdge(filePath, spec, desc, files ? filesFor() : new Set(), { packages, aliases, requireFile: false })
      if (!edge || !edge.target) continue
      if (matchesEdgeTo(rule.to || [], edge.target)) {
        return { ruleId: rule.id, from: filePath, to: edge.target, spec, severity: rule.severity, mode: rule.kind, confidence: edge.confidence }
      }
    }
  }
  return null
}

/** 守卫提示文本（确定性）。 */
export function guardMessage(violation) {
  return '[locira] 违反约束 ' + violation.ruleId + '：' + violation.from + ' → ' + violation.to + '（仅 approved + E 级规则参与拦截）'
}
