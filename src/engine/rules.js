import fsp from 'node:fs/promises'
import path from 'node:path'
import { parseInvariants, isEnforceable, RULE_KINDS, CONF_LEVELS, SEVERITIES } from './invariants.js'

export async function loadRulesFile(indexDir) {
  const p = path.join(indexDir, 'invariants.json')
  try {
    const text = await fsp.readFile(p, 'utf8')
    const parsed = parseInvariants(text)
    return { ...parsed, path: p, exists: true }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { version: 1, rules: [], warnings: [], path: p, exists: false }
    return { version: 1, rules: [], warnings: ['读取失败：' + err.message], path: p, exists: false }
  }
}

export function listRules(rules) {
  return [...(rules || [])]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => ({
      id: r.id, kind: r.kind, status: r.status, conf: r.conf, severity: r.severity,
      enforceable: isEnforceable(r), from: r.from, to: r.to,
      verified_by: r.verified_by || '', reason: r.reason || '',
    }))
}

/** 新建规则：强制 draft（不能自批），做最小校验。 */
export function createRule({ id, kind, from = [], to = [], conf = 'I', severity = 'warn', reason = '' } = {}) {
  const errors = []
  const rid = String(id || '').trim()
  if (!rid) errors.push('缺少 --id')
  if (!RULE_KINDS.includes(kind)) errors.push('非法 --kind（可用：' + RULE_KINDS.join(', ') + '）')
  if (!Array.isArray(from) || from.length === 0) errors.push('缺少 --from <glob>（可重复）')
  if ((kind === 'forbidden_dependency' || kind === 'layer_direction') && (!Array.isArray(to) || to.length === 0)) errors.push('缺少 --to <glob>（可重复）')
  if (conf && !CONF_LEVELS.includes(conf)) errors.push('非法 --conf（可用：' + CONF_LEVELS.join(', ') + '）')
  if (severity && !SEVERITIES.includes(severity)) errors.push('非法 --severity（可用：' + SEVERITIES.join(', ') + '）')
  if (errors.length) throw new Error(errors.join('；'))
  return {
    id: rid,
    kind,
    from: from.slice(),
    to: to.slice(),
    severity,
    conf,
    status: 'draft', // 只能由 rules approve --by <人> 变 approved
    verified_by: '',
    approved_at: '',
    origin: null,
    supersedes: [],
    exempt: [],
    reason: String(reason || ''),
  }
}

export function removeRule(rules, id) {
  const next = (rules || []).filter((x) => x.id !== id)
  if (next.length === (rules || []).length) throw new Error('找不到规则：' + id)
  return next
}

export function upsertRule(rules, rule) {
  const next = (rules || []).filter((r) => r.id !== rule.id)
  next.push(rule)
  return next.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** 审批：必须提供人类身份（by），否则拒绝。 */
export function approveRule(rules, id, { by, at } = {}) {
  if (!by || typeof by !== 'string' || !by.trim()) {
    throw new Error('审批被拒绝：必须提供 --by <你的名字>（审批只能由人执行，Agent 不能批准规则）')
  }
  const target = (rules || []).find((r) => r.id === id)
  if (!target) throw new Error('找不到规则：' + id)
  const approved = {
    ...target,
    status: 'approved',
    conf: target.conf === 'I' || target.conf === 'U' ? 'E' : target.conf,
    verified_by: by.trim(),
    approved_at: at || new Date().toISOString().slice(0, 10),
  }
  return { rules: upsertRule(rules, approved), rule: approved }
}

export async function saveRulesFile(indexDir, rules, version = 1) {
  const body = { version, rules: [...rules].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) }
  const p = path.join(indexDir, 'invariants.json')
  await fsp.mkdir(path.dirname(p), { recursive: true })
  await fsp.writeFile(p, JSON.stringify(body, null, 2) + '\n', 'utf8')
  return p
}

export function scaffoldFiles() {
  const invariants = {
    version: 1,
    rules: [{
      id: 'inv_example_draft',
      kind: 'forbidden_dependency',
      from: ['src/example/**'],
      to: ['src/other/**'],
      severity: 'warn',
      conf: 'I',
      status: 'draft',
      reason: '示例：换成真实约束；draft 只能提示，approve 后才可硬拦',
    }],
  }
  const decisions = [
    '# 决策（不可重建的信息）',
    '',
    '> 这里写理由与取舍，它们无法从代码/索引重建；每条请标 unrecoverable: true。',
    '> locira progress 会把这页原样并入交接。',
    '',
    '## 决策 1',
    '',
    '- unrecoverable: true',
    '- 选择：…',
    '- 理由：…',
    '- 推翻条件：…',
    '',
  ].join('\n')
  return { invariants, decisions }
}
