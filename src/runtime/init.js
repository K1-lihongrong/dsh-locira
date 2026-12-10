/**
 * 激活层：仓库未初始化时的可操作引导，以及 /locira 初始化 的实现。
 * 只写 .locira/（与 .dsh/skills/）；不触碰源码，可重复执行（幂等：已有产物不覆盖）。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { buildIndex } from '../engine/build.js'
import { scaffoldFiles } from '../engine/rules.js'

export const UNINITIALIZED = '未初始化'
export const UNINIT_HINT = '本仓未初始化 Locira。发送 /locira 初始化（或运行 locira init）后重试；约 26 秒，只写 .locira/ 与 .dsh/skills/。'
export const NUDGE_TEXT = '[locira] 本仓还没有 .locira 索引。若用户要做跨文件定位，可建议发送 /locira 初始化（只写 .locira/ 与 .dsh/skills/，约 26 秒），或用 ask_user_question 问用户是否现在初始化。'

/** 判断 ensureIndex 的错误是否属于「尚未初始化」（而非索引损坏）。 */
export function isUninitializedError(err) {
  const msg = String((err && err.message) || err || '')
  return /ENOENT|no such file|files\.jsonl|meta\.json/i.test(msg)
}

/** 初始化一个仓库（幂等）：写 scaffold 模板（不覆盖已有）+ 建索引。 */
export async function initializeRepo({ root, indexDir, writeSkill = true } = {}) {
  const repoRoot = path.resolve(root || process.cwd())
  const outDir = path.resolve(indexDir || path.join(repoRoot, '.locira'))
  await fsp.mkdir(outDir, { recursive: true })
  const scaffold = scaffoldFiles()
  const invPath = path.join(outDir, 'invariants.json')
  const decPath = path.join(outDir, 'decisions.md')
  const exists = (p) => fsp.access(p).then(() => true, () => false)
  if (!(await exists(invPath))) await fsp.writeFile(invPath, JSON.stringify(scaffold.invariants, null, 2) + '\n', 'utf8')
  if (!(await exists(decPath))) await fsp.writeFile(decPath, scaffold.decisions, 'utf8')
  const t0 = Date.now()
  await buildIndex({ repoRoot, outDir, quiet: true, writeSkill })
  const countLines = async (p) => {
    try {
      const text = await fsp.readFile(p, 'utf8')
      return text.split('\n').filter(Boolean).length
    } catch { return 0 }
  }
  const files = await countLines(path.join(outDir, 'files.jsonl'))
  const mods = JSON.parse(await fsp.readFile(path.join(outDir, 'modules.json'), 'utf8').catch(() => '{"modules":[]}'))
  return { root: repoRoot, indexDir: outDir, files, modules: (mods.modules || []).length, ms: Date.now() - t0 }
}
