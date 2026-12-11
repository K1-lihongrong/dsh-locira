/**
 * 激活层：仓库未初始化时的可操作引导，以及 /locira 初始化 的实现。
 * 只写 .locira/（与 .dsh/skills/）；不触碰源码，可重复执行（幂等：已有产物不覆盖）。
 */
import fs from 'node:fs'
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

/**
 * 同步读一份「面板详情」用的索引统计（模块/符号/体积/预算/语言/规则）。
 * 只读 meta.json 与 invariants.json（都 <10KB）；任何异常都退化为 0/空，不抛。
 * @param {string} indexDir - `.locira` 目录。
 * @returns {{modules:number,symbols:number,indexBytes:number,estIndexTokens:number,perFileBytes:number,skeletonPerFileBytes:number,targets:object,generated:number,langs:string[],rules:{total:number,draft:number,approved:number,enforceable:number},descriptorVersion:string}}
 */
export function readIndexStats(indexDir) {
  let meta = null
  let inv = null
  try { meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'meta.json'), 'utf8')) } catch { meta = null }
  try { inv = JSON.parse(fs.readFileSync(path.join(indexDir, 'invariants.json'), 'utf8')) } catch { inv = null }
  const rules = inv && Array.isArray(inv.rules) ? inv.rules : []
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  const budget = (meta && meta.budget) || {}
  return {
    modules: num(meta && meta.moduleCount),
    symbols: num(meta && meta.symbolCount),
    indexBytes: num(meta && meta.indexBytes),
    estIndexTokens: num(meta && meta.estIndexTokens),
    // 可执行口径：每文件内容成本 + 骨架成本
    perFileBytes: num(budget.filesJsonlPerFileBytes),
    skeletonPerFileBytes: num(budget.schemaFloorPerFileBytes),
    targets: budget.targets || { filesJsonlPerFileBytes: 1536, schemaFloorPerFileBytes: 400 },
    langs: Object.entries((meta && meta.langCounts) || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([ext, n]) => ext + ' ' + n),
    generated: num(meta && meta.generatedFileCount),
    rules: {
      total: rules.length,
      draft: rules.filter((r) => r && (r.status === 'draft' || r.status === 'reviewing')).length,
      approved: rules.filter((r) => r && r.status === 'approved').length,
      enforceable: rules.filter((r) => r && r.status === 'approved' && r.conf === 'E').length,
    },
    descriptorVersion: String((meta && meta.descriptorVersion) || ''),
  }
}

/**
 * 同步探测一个仓库的索引状态（客户端 chip 的首帧数据 + 面板三问）。
 *
 * 只能在同步位置调用（如 `session/created` 监听器）：只读两个小文件——
 * 仓库级 `locira/config.json`（可能改索引目录 / 只读）与索引的 `meta.json`（含
 * fileCount）与 `invariants.json`（规则计数），从不读 `files.jsonl`（可能是几十 MB）。
 * 任何异常都归为「未初始化」，绝不抛给宿主。
 * @param {string} root - 仓库根（会话 cwd）。
 * @param {string} [defaultIndexDir] - 宿主配置的索引目录，默认 `.locira`。
 * @returns {{root:string,indexDir:string,indexed:boolean,files:number,builtAt:number,mode:'write'|'read-only',guardEnabled:boolean|null,guardMode:string|null,stats:object|null}}
 */
export function probeIndexSync(root, defaultIndexDir = '.locira') {
  const repoRoot = path.resolve(root || process.cwd())
  const baseDir = path.resolve(repoRoot, defaultIndexDir || '.locira')
  // 候选顺序与 loadRepoConfig 一致：<root>/locira/config.json，然后 <默认索引目录>/config.json
  let indexDir = baseDir
  let mode = 'write'
  let guardEnabled = null
  let guardMode = null
  for (const candidate of [path.join(repoRoot, 'locira', 'config.json'), path.join(baseDir, 'config.json')]) {
    let cfg = null
    try {
      cfg = JSON.parse(fs.readFileSync(candidate, 'utf8'))
    } catch {
      continue // 该候选缺失或不是可读 JSON → 下一个
    }
    if (cfg && typeof cfg.indexDir === 'string' && cfg.indexDir) indexDir = path.resolve(repoRoot, cfg.indexDir)
    if (cfg && cfg.mode === 'read-only') mode = 'read-only'
    const guard = cfg && cfg.guard && typeof cfg.guard === 'object' ? cfg.guard : {}
    if (typeof guard.enabled === 'boolean') guardEnabled = guard.enabled
    else if (typeof cfg.guardEnabled === 'boolean') guardEnabled = cfg.guardEnabled
    if (guard.mode === 'warn' || guard.mode === 'block' || guard.mode === 'deny') guardMode = guard.mode
    else if (cfg.guardMode === 'warn' || cfg.guardMode === 'block' || cfg.guardMode === 'deny') guardMode = cfg.guardMode
    break // 找到配置文件就按它（没有 indexDir 则用默认目录）
  }
  try {
    fs.accessSync(path.join(indexDir, 'files.jsonl'))
    const metaPath = path.join(indexDir, 'meta.json')
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
    const count = Number(meta && meta.fileCount)
    let builtAt = 0
    try { builtAt = fs.statSync(metaPath).mtimeMs } catch { builtAt = 0 }
    return {
      root: repoRoot,
      indexDir,
      indexed: true,
      files: Number.isFinite(count) && count >= 0 ? count : 0,
      builtAt,
      mode,
      guardEnabled,
      guardMode,
      stats: readIndexStats(indexDir),
    }
  } catch {
    return { root: repoRoot, indexDir, indexed: false, files: 0, builtAt: 0, mode, guardEnabled, guardMode, stats: null }
  }
}

/**
 * 增量刷新一个仓库的索引（只写 `.locira/`；不重新播种 skill）。
 * 未初始化时抛错，由调用方转成「先初始化」的可操作文案。
 * @param {{root?:string,indexDir?:string}} options - 仓库根与索引目录。
 * @returns {Promise<{root:string,indexDir:string,files:number,modules:number,ms:number,added:number,deleted:number}>}
 */
export async function refreshRepo({ root, indexDir } = {}) {
  const repoRoot = path.resolve(root || process.cwd())
  const outDir = path.resolve(indexDir || path.join(repoRoot, '.locira'))
  try {
    await fsp.access(path.join(outDir, 'files.jsonl'))
  } catch {
    throw new Error('本仓未初始化：先 /locira 初始化（或终端 locira init），再刷新')
  }
  const t0 = Date.now()
  const summary = await buildIndex({ repoRoot, outDir, incremental: true, writeSkill: false, quiet: true })
  const inc = (summary && summary.incremental) || {}
  return {
    root: repoRoot,
    indexDir: outDir,
    files: Number(summary && summary.files) || 0,
    modules: Number(summary && summary.modules) || 0,
    ms: Number(summary && summary.buildMs) || (Date.now() - t0),
    added: Number(inc.parsed) || 0,
    deleted: Number(inc.deleted) || 0,
  }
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
