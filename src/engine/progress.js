/**
 * 一页交接（progress.md）：**投影层**，可由 .locira/ 产物重建。
 * 只写「状态与约束」，不写待办清单（pilot：待办清单会窄化下一会话的注意力）。
 * 决策理由不可重建，必须由人写在 decisions.md 并标 unrecoverable。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const MAX_RECENT = 10
const MAX_RULES = 10

export function digest(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}

export function estimateTokens(text) {
  return Math.round(Buffer.byteLength(String(text), 'utf8') / 3.5)
}

/** 最近变更（取账本里每个 id 的最新 upsert，按 path 排序）。 */
export function recentChanges(rows, limit = MAX_RECENT) {
  const latest = new Map()
  for (const r of rows) {
    if (r.op !== 'upsert') continue
    const cur = latest.get(r.id)
    if (!cur || r.rev > cur.rev) latest.set(r.id, r)
  }
  const list = [...latest.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
  const changed = list.filter((r) => r.rev > 1 || r.deleted)
  const pick = (changed.length ? changed : list).slice(0, limit)
  return pick.map((r) => ({ id: r.id, rev: r.rev, deleted: Boolean(r.deleted), commit: r.commit || '', decls: r.payload?.decls ?? null }))
}

/** 渲染一页交接（确定性：无时间戳；排序稳定）。 */
export function renderProgress({ meta = {}, modules = [], invariants = { rules: [] }, ledgerRows = [], decisions = '' } = {}) {
  const approved = (invariants.rules || []).filter((r) => r.status === 'approved').sort((a, b) => (a.id < b.id ? -1 : 1))
  const reviews = (invariants.rules || []).filter((r) => r.status === 'reviewing').length
  const changes = recentChanges(ledgerRows)
  const lines = []
  lines.push('# locira progress')
  lines.push('')
  lines.push('> 自动生成的**投影层**：可由 .locira/ 产物重建，不是事实源；决策理由以 decisions.md 为准（标注 unrecoverable）。')
  lines.push(`> base_commit: ${String(meta.commit || '').slice(0, 12) || '—'}｜描述符: ${meta.descriptorVersion || '—'}｜账本: ${ledgerRows.length} 行`)
  lines.push('')
  lines.push('## 当前状态')
  lines.push(`- 文件 ${meta.fileCount ?? '?'}｜模块 ${modules.length}｜强制规则 ${approved.length} 条（评审中 ${reviews} 条）`)
  lines.push('')
  lines.push('## 最近变更（账本）')
  if (changes.length === 0) lines.push('- （无）')
  for (const c of changes) lines.push(`- ${c.id} rev${c.rev}${c.deleted ? '（已删除）' : ''}${c.commit ? ' @' + c.commit : ''}`)
  lines.push('')
  lines.push('## 已知约束（approved）')
  if (approved.length === 0) lines.push('- （无 approved 规则；draft 只能提示，不能硬拦）')
  for (const r of approved.slice(0, MAX_RULES)) {
    const to = (r.to || []).join(', ')
    lines.push(`- ${r.id}: ${(r.from || []).join(', ')}${to ? ' → ' + to : ''}${r.reason ? '（' + r.reason + '）' : ''}${r.conf === 'E' ? '' : ' [${r.conf} 级，不可硬拦]'}`)
  }
  lines.push('')
  lines.push('## 未决决策 / 不可重建信息')
  const dec = String(decisions || '').trim()
  if (dec) {
    for (const line of dec.split('\n').slice(0, 40)) lines.push(line.startsWith('#') ? line : line)
  } else {
    lines.push('- （暂无。需要保留理由/取舍时写入 .locira/decisions.md，并标 unrecoverable: true）')
  }
  lines.push('')
  lines.push('## 数据来源（校验用）')
  lines.push('- 产物：files.jsonl、modules.json、context.md、ledger.jsonl、meta.json；digest 见 meta.json')
  lines.push('- 校验：`locira check --gate`；**无变化刷新断言**：`locira refresh` 后 filesJsonlDigest / contextDigest 不变')
  lines.push('')
  lines.push('## 继续时的约束（不是待办清单）')
  lines.push('- 先读本页与 context.md；不确定用 `locira find` 定位，不要整文件读')
  lines.push('- 只有 approved + E 规则可硬拦；draft/reviewing 仅提示')
  lines.push('- 交接内容以仓库与测试为事实源；本页若与代码冲突，以代码为准')
  lines.push('')
  const text = lines.join('\n')
  return { text, digest: digest(text), tokens: estimateTokens(text), bytes: Buffer.byteLength(text, 'utf8') }
}

/** 读 decisions.md（可选）；不存在返回空串。 */
export async function loadDecisions(indexDir) {
  try {
    return await fsp.readFile(path.join(indexDir, 'decisions.md'), 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return ''
    throw err
  }
}

/** 渲染并返回（不写盘）；写盘由 build/CLI 负责。 */
export async function buildProgress({ indexDir, meta, modules, invariants, ledgerRows }) {
  const decisions = await loadDecisions(indexDir)
  return renderProgress({ meta, modules, invariants, ledgerRows, decisions })
}
