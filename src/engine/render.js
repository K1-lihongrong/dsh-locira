/**
 * V0/V1 渲染：结构化字段的确定性拼装（绝不调用模型）。
 * 同一索引 + 同一规则 → 同一字节。用于 context.md 与运行时注入。
 */
import crypto from 'node:crypto'
import { matchesModuleGlob } from './invariants.js'

export function digest(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}

/** 取某模块相关的最重要一条规则（approved 优先，其次 reviewing），确定性。 */
export function topRuleForModule(rules, module) {
  const m = typeof module === 'string' ? { id: module, dirs: [] } : module
  const candidates = (rules || [])
    .filter((r) => r.status === 'approved' || r.status === 'reviewing')
    .filter((r) => (r.from || []).some((g) => matchesModuleGlob(g, m)))
    .sort((a, b) => (a.status === b.status ? (a.id < b.id ? -1 : 1) : a.status === 'approved' ? -1 : 1))
  return candidates[0] || null
}

/** V0：每模块一行（约 15–25 token），确定性。 */
export function renderV0({ modules, rules, top = 12 }) {
  const lines = ['<!-- locira:V0 自动生成，勿手改；由 locira init 重建 -->']
  const sorted = [...(modules || [])].sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, top)
  for (const m of sorted) {
    const rule = topRuleForModule(rules, m)
    const pointers = [m.entry, ...(m.topExports || []).slice(0, 3)].filter(Boolean).join(', ')
    const head = `- ${m.id}（${m.files} 文件）`
    const bits = [head]
    if (rule) bits.push(rule.status === 'approved' ? `禁令 ${rule.id}` : `评审中 ${rule.id}`)
    if (pointers) bits.push(pointers)
    lines.push(bits.join(' ｜ '))
  }
  return lines.join('\n')
}

/** V1：单模块详情（约 120–200 token），确定性。 */
export function renderV1({ module, rules }) {
  const m = module
  if (!m) return ''
  const lines = [`### ${m.id}`]
  lines.push(`- 入口：${m.entry || '（无）'}`)
  lines.push(`- 文件数：${m.files}｜目录：${(m.dirs || []).slice(0, 4).join(', ') || '—'}`)
  if (m.topExports && m.topExports.length) lines.push(`- 主要导出：${m.topExports.slice(0, 8).join(', ')}`)
  const rs = (rules || [])
    .filter((r) => r.status === 'approved' || r.status === 'reviewing')
    .filter((r) => (r.from || []).some((g) => matchesModuleGlob(g, m)))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  for (const r of rs) {
    lines.push(`- [${r.status}] ${r.id}：${r.kind} ${(r.from || []).join(',')} → ${(r.to || []).join(',')}${r.reason ? '（' + r.reason + '）' : ''}`)
  }
  return lines.join('\n')
}

/** context.md：V0 + 模块索引，确定性；返回 { text, digest }。 */
export function renderContext({ meta, modules, rules }) {
  const header = [
    '# locira context',
    '',
    `> 自动生成，勿手改（由 locira init 重建）。仓库：${meta?.repo || ''}｜commit：${String(meta?.commit || '').slice(0, 12) || '—'}｜描述符：${meta?.descriptorVersion || ''}`,
    '',
    '## V0 模块概览',
    '',
    renderV0({ modules, rules }),
    '',
    '## 模块索引',
    '',
    ...[...modules].sort((a, b) => (a.id < b.id ? -1 : 1)).map((m) => `- ${m.id}｜入口 ${m.entry || '—'}｜${m.files} 文件`),
    '',
  ].join('\n')
  return { text: header, digest: digest(header) }
}
