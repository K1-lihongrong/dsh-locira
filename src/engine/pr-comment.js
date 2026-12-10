/**
 * PR 评论的纯函数生成（确定性、不含时间戳）。
 * 投递（ctx.forge → 具体 provider）未接线：需要 PR 上下文与 provider 凭据，见 DESIGN §11。
 */

const MAX_FILES = 12

export function formatPrComment({ check = {}, impact = null, meta = {}, title = 'locira 检查' } = {}) {
  const ok = check.ok !== false && (check.errorCount || 0) === 0
  const lines = []
  lines.push('## ' + title)
  lines.push('')
  lines.push('> 由 dsh-Locira 根据 `.locira/` 产物生成（投影层，可重建；决策理由见 `decisions.md`）。')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('|---|---|')
  lines.push('| 结论 | ' + (ok ? '✅ 通过' : '❌ 存在 error 级违规') + ' |')
  lines.push('| 规则 | ' + (check.ruleCount ?? 0) + ' 条（生效 ' + (check.activeRuleCount ?? 0) + '，可硬拦 ' + (check.enforceableRuleCount ?? 0) + '） |')
  lines.push('| 违规 | ' + (check.violationCount ?? 0) + ' 条（error ' + (check.errorCount ?? 0) + '） |')
  lines.push('| 依赖边 | ' + (check.graphEdges ?? check.edgesChecked ?? 0) + (check.graphUnresolved ? '（未解析 ' + check.graphUnresolved + '）' : '') + ' |')
  if (meta.filesJsonlDigest) lines.push('| 索引 digest | `' + meta.filesJsonlDigest + '` |')
  lines.push('')

  if (Array.isArray(check.violations) && check.violations.length > 0) {
    lines.push('### 违规明细（最多 ' + MAX_FILES + ' 条）')
    lines.push('')
    lines.push('| 规则 | 从 | 到 | 级别 |')
    lines.push('|---|---|---|---|')
    for (const v of check.violations.slice(0, MAX_FILES)) {
      lines.push('| ' + v.ruleId + ' | `' + v.from + '` | `' + v.to + '` | ' + v.severity + ' |')
    }
    if (check.violations.length > MAX_FILES) lines.push('')
    if (check.violations.length > MAX_FILES) lines.push('… 另有 ' + (check.violations.length - MAX_FILES) + ' 条（本地跑 `locira check` 查看）')
    lines.push('')
  }

  if (impact && impact.total > 0) {
    lines.push('### 影响面（' + (impact.query || '') + '，' + impact.rank + '）')
    lines.push('')
    lines.push('共 **' + impact.total + '** 个文件受影响：')
    for (const layer of impact.layers) {
      const items = layer.items.slice(0, 8).map((i) => '`' + i.path + '`').join('、')
      lines.push('- 第 ' + layer.depth + ' 层：' + items + (layer.items.length > 8 ? ' …' : ''))
    }
    lines.push('')
  }

  lines.push('---')
  lines.push('本地复现：`locira check --gate`；无变化刷新断言：`locira ci`。')
  lines.push('')
  return lines.join('\n')
}

/** GitHub PR 评论命令参数（纯函数；不触网）。 */
export function ghPrCommentArgs({ repo, pr } = {}) {
  const r = String(repo || '').trim()
  const n = Number(pr)
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r)) throw new Error('--repo 需要 owner/name 形式')
  if (!Number.isInteger(n) || n <= 0) throw new Error('--pr 需要正整数')
  return ['pr', 'comment', String(n), '--repo', r, '--body-file', '-']
}
