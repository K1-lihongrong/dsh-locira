/** Locira CLI：与插件共享引擎，供 CI / headless / 不装插件的人使用。 */
import fsp from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadIndex, find, renderPlan, digest } from './engine/search.js'
import { buildIndex } from './engine/build.js'
import { loadInvariantsFile, evaluateDependencyRules, summarize } from './engine/invariants.js'
import { buildDependencyGraph, resolveSeeds, impact, aggregateByModule, renderImpact } from './engine/impact.js'
import { loadOrBuildGraph, graphStats, graphPath } from './engine/graphcache.js'
import { loadLedger, historyOf, historyWithArchive, foldLedger, saveLedger, serializeLedger, effectiveRows } from './engine/ledger.js'
import { buildProgress } from './engine/progress.js'
import { loadRulesFile, listRules, approveRule, createRule, removeRule, upsertRule, saveRulesFile, scaffoldFiles } from './engine/rules.js'
import { runDoctor } from './engine/doctor.js'
import { ejectArtifacts } from './engine/eject.js'
import { loadRepoConfig, setRepoConfig, isReadOnly, isWriteCommand } from './engine/config-file.js'
import { compareRuns } from './engine/cache-sim.js'
import { formatPrComment, ghPrCommentArgs } from './engine/pr-comment.js'
import { spawnSync } from 'node:child_process'
import { DEFAULTS, normalizeConfig } from './config.js'
import { C1_TEXT, C1_HASH } from './runtime/create.js'
import { loadDescriptors } from './engine/descriptors.js'
import { fileURLToPath } from 'node:url'

/** 语言描述符（与索引构建、C5 守卫同一份）。 */
const LANGS_DIR = fileURLToPath(new URL('./engine/languages/', import.meta.url))
let descriptorsPromise = null
const descriptors = () => {
  if (!descriptorsPromise) descriptorsPromise = loadDescriptors(LANGS_DIR).catch(() => null)
  return descriptorsPromise
}

const HELP = [
  'locira —— 仓库记忆 CLI',
  '用法：',
  '  locira init [--root <仓库>] [--out <目录>] [--with-graph]  构建/重建索引（默认 <仓库>/.locira）',
  '  locira refresh                                   同 init（M1 全量重建；M2 起增量）',
  '  locira find <问题> [--index <目录>] [--top N]   检索（默认目录 .locira）',
  '  locira status [--index <目录>]                   索引状态',
  '  locira impact <路径|模块> [--depth N] [--rank bfs|bestfirst] [--calls|--calls-all] [--json]  影响分析',
  '  locira graph [--rebuild] [--json]                      依赖图缓存统计（import + 调用边）',
  '  locira pr-comment [--target <路径>] [--dry-run|--post --repo <owner/name> --pr <N>]  生成/投递 PR 评论',
  '  locira ci                                         CI 门禁：无变化刷新零 diff + 约束校验（失败退出码 1）',
  '  locira sim [--turns N] [--steps-per-turn M] [--assist inline-b1|tool]  缓存安全仿真（C1 恒定/只追加/预算；非真宿主）',
  '  locira doctor                                    校验产物自洽（meta/digest/账本）',
  '  locira eject [--yes]                             干净退出：默认 dry-run；--yes 先备份再删除',
  '  locira config [get <键> | set <键> <值>]          仓库配置（mode/indexDir/assist/guard）',
  '  locira rules [--json]                            列出约束规则（状态/是否可硬拦）',
  '  locira rules approve <id> --by <你的名字>         审批规则（必须由人执行，Agent 不能批准）',
  '  locira rules add --id <id> --kind <kind> --from <glob> [--to <glob>]  新建 draft 规则（不能自批）',
  '  locira rules rm <id>                             删除规则',
  '  locira scaffold                                  生成 invariants.json / decisions.md 模板（不覆盖）',
  '  locira progress [--write]                        生成一页交接（投影层；--write 写 .locira/progress.md）',
  '  locira show <路径> [--history]                     查看记录与历史（折叠后指向归档）',
  '  locira compact [--keep N]                          世代折叠账本（不改变有效状态）',
  '  locira check [--gate]                             校验依赖约束（--gate：有 error 时退出码 1）',
  '  locira digest                                    输出 C1 文案与哈希（缓存断言用）',
  '  locira help                                      显示本帮助',
  '  locira help',
].join('\n')

function parseArgs(argv) {
  const opts = { index: DEFAULTS.indexDir, top: 5, root: process.cwd(), gate: false, depth: 2, rank: 'bfs', json: false, history: false, keep: 2, by: '', yes: false, readOnly: false, noSkill: false, calls: false, callsAll: false, rebuild: false, withGraph: false }
  const pos = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--index') { opts.index = argv[++i]; opts.indexGiven = true; continue }
    if (a === '--top') { opts.top = Number(argv[++i]); continue }
    if (a === '--root') { opts.root = argv[++i]; opts.rootGiven = true; continue }
    if (a === '--out') { opts.out = argv[++i]; continue }
    if (a === '--gate') { opts.gate = true; continue }
    if (a === '--depth') { opts.depth = Number(argv[++i]); continue }
    if (a === '--rank') { opts.rank = argv[++i]; continue }
    if (a === '--calls') { opts.calls = true; continue }
    if (a === '--calls-all') { opts.calls = true; opts.callsAll = true; continue }
    if (a === '--rebuild') { opts.rebuild = true; continue }
    if (a === '--with-graph') { opts.withGraph = true; continue }
    if (a === '--json') { opts.json = true; continue }
    if (a === '--history') { opts.history = true; continue }
    if (a === '--keep') { opts.keep = Number(argv[++i]); continue }
    if (a === '--by') { opts.by = argv[++i]; continue }
    if (a === '--from') { (opts.from ||= []).push(argv[++i]); continue }
    if (a === '--to') { (opts.to ||= []).push(argv[++i]); continue }
    if (a === '--kind') { opts.kind = argv[++i]; continue }
    if (a === '--rule-id') { opts.ruleId = argv[++i]; continue }
    if (a === '--conf') { opts.conf = argv[++i]; continue }
    if (a === '--severity') { opts.severity = argv[++i]; continue }
    if (a === '--reason') { opts.reason = argv[++i]; continue }
    if (a === '--yes') { opts.yes = true; continue }
    if (a === '--read-only') { opts.readOnly = true; continue }
    if (a === '--no-skill') { opts.noSkill = true; continue }
    if (a === '--post') { opts.post = true; continue }
    if (a === '--dry-run') { opts.dryRun = true; continue }
    if (a === '--repo') { opts.repo = argv[++i]; continue }
    if (a === '--pr') { opts.pr = Number(argv[++i]); continue }
    if (a === '--steps') { opts.steps = Number(argv[++i]); continue }
    if (a === '--turns') { opts.turns = Number(argv[++i]); continue }
    if (a === '--steps-per-turn') { opts.stepsPerTurn = Number(argv[++i]); continue }
    if (a === '--with-change') { opts.withChange = true; continue }
    if (a === '--assist') { opts.assist = argv[++i]; continue }
    if (a === '--index' && argv[i + 1]) { opts.index = argv[++i]; continue }
    if (a.startsWith('--')) continue
    pos.push(a)
  }
  return { opts, pos }
}

function fsExists(p) {
  try { return requireExists(p) } catch { return false }
}
function requireExists(p) {
  const st = fsSync.statSync(p)
  return st.isFile()
}

export async function main(argv) {
  const { opts, pos } = parseArgs(argv)
  const cmd = pos[0] || 'help'
  const indexArg = path.resolve(opts.index)
  // 根目录：--root > --index 的父目录 > cwd
  const root = opts.rootGiven ? path.resolve(opts.root) : (opts.indexGiven ? path.dirname(indexArg) : process.cwd())
  // 先读仓库配置（它可能带 indexDir），再确定索引目录
  const repoConfig = await loadRepoConfig(root, opts.indexGiven ? indexArg : path.join(root, DEFAULTS.indexDir)).catch(() => ({ mode: 'write' }))
  const indexDir = opts.indexGiven ? indexArg : path.resolve(root, repoConfig.indexDir || DEFAULTS.indexDir)
  try {
    if (cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return 0 }
    if (isReadOnly(repoConfig, opts) && isWriteCommand(cmd, pos, opts)) {
      console.error('[locira] 只读模式：拒绝写操作（' + cmd + '）。恢复：删除 locira/config.json 的 mode=read-only，或去掉 --read-only。')
      return 3
    }
    if (cmd === 'config') {
      const sub = pos[1] || 'list'
      if (sub === 'get') {
        const key = pos[2]
        if (!key) { console.error('用法：locira config get <键>'); return 2 }
        console.log(JSON.stringify({ key, value: repoConfig[key] ?? null, path: repoConfig.path }, null, 2))
        return 0
      }
      if (sub === 'set') {
        const key = pos[2]
        const raw = pos[3]
        if (!key || raw === undefined) { console.error('用法：locira config set <键> <值>'); return 2 }
        const allowed = { mode: ['write', 'read-only'], assist: ['tool', 'inline-b1', 'inline-b2'], guardMode: ['warn', 'block', 'deny'], guardEnabled: ['true', 'false'] }
        let value = raw
        if (key === 'guardEnabled') value = raw === 'true'
        else if (allowed[key] && !allowed[key].includes(String(raw))) { console.error('非法值：' + raw + '（允许：' + allowed[key].join(' / ') + '）'); return 2 }
        const patch = {}
        if (key === 'mode' || key === 'indexDir' || key === 'assist') patch[key] = String(value)
        else if (key === 'guardEnabled') patch.guardEnabled = value === true || value === 'true'
        else if (key === 'guardMode') patch.guardMode = String(value)
        else { console.error('未知键：' + key + '（可用：mode/indexDir/assist/guardEnabled/guardMode）'); return 2 }
        const result = await setRepoConfig(root, patch)
        console.log(JSON.stringify({ ok: true, path: result.path, config: result.config }, null, 2))
        return 0
      }
      console.log(JSON.stringify({
        path: repoConfig.path,
        exists: repoConfig.exists,
        config: repoConfig,
        defaults: { mode: 'write', indexDir: '.locira' },
        honoredBy: { mode: 'CLI 全部写命令', indexDir: 'CLI 默认索引目录', assist: 'locira sim --assist（插件目前只认宿主 Config）', guardEnabled: '插件配置（本文件仅记录团队约定）' },
      }, null, 2))
      return 0
    }
    if (cmd === 'digest') {
      console.log(JSON.stringify({ c1: C1_TEXT, hash: C1_HASH, static: !/\d{4}-\d{2}-\d{2}/.test(C1_TEXT) }, null, 2))
      return 0
    }
    if (cmd === 'init' || cmd === 'refresh') {
      const outDir = path.resolve(opts.out || indexDir)
      const summary = await buildIndex({ repoRoot: root, outDir, incremental: cmd === 'refresh', writeSkill: !opts.noSkill, graph: opts.withGraph })
      const filesHash = digest(await fsp.readFile(path.join(outDir, 'files.jsonl'), 'utf8'))
      console.log(JSON.stringify({
        ok: true,
        root,
        outDir,
        files: summary.files,
        symbols: summary.symbols,
        modules: summary.modules,
        declsByLang: summary.declsByLang,
        langTiers: summary.langTiers,
        indexBytes: summary.indexBytes,
        estIndexTokens: summary.estIndexTokens,
        filesJsonlDigest: filesHash,
        contextDigest: summary.contextDigest,
        incremental: summary.incremental,
        skill: summary.skill?.[0] ?? summary.skill,
        buildMs: summary.buildMs,
      }, null, 2))
      return 0
    }
    if (cmd === 'pr-comment') {
      const idx = await loadIndex(indexDir)
      const inv = await loadInvariantsFile(indexDir)
      const meta = await readJson(path.join(indexDir, 'meta.json')).catch(() => ({}))
      const { violations, stats } = evaluateDependencyRules({ files: idx.files, rules: inv.rules, descriptors: await descriptors(), packages: idx.packages, aliases: idx.tsconfigs })
      const graph = buildDependencyGraph(idx.files, await descriptors(), idx.packages, { aliases: idx.tsconfigs })
      const check = { ...summarize({ violations, stats, rules: inv.rules }), violations, graphEdges: graph.edges, graphUnresolved: graph.unresolved }
      const target = pos.slice(1).join(' ').trim()
      let imp = null
      if (target) {
        const seeds = resolveSeeds(idx.files, target)
        imp = { query: target, ...impact(graph, { files: idx.files, seeds, depth: 2, rank: 'bfs', top: 40, query: target }) }
      }
      const body = formatPrComment({ check, impact: imp, meta })
      if (opts.post || opts.dryRun) {
        let args
        try { args = ghPrCommentArgs({ repo: opts.repo, pr: opts.pr }) } catch (err) { console.error('投递参数错误：' + err.message); return 2 }
        const cmdline = 'gh ' + args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')
        if (opts.dryRun && !opts.post) {
          console.log(JSON.stringify({ ok: true, dryRun: true, repo: opts.repo, pr: opts.pr, command: cmdline, bodyBytes: Buffer.byteLength(body, 'utf8'), body }, null, 2))
          return 0
        }
        const r = spawnSync('gh', args, { input: body, encoding: 'utf8' })
        if (r.error) { console.error('投递失败：' + r.error.message); return 1 }
        if (r.status !== 0) { console.error('投递失败（gh exit ' + r.status + '）：' + (r.stderr || r.stdout || '').slice(0, 800)); return 1 }
        console.log(JSON.stringify({ ok: true, posted: true, repo: opts.repo, pr: opts.pr, url: String(r.stdout || '').trim(), bodyBytes: Buffer.byteLength(body, 'utf8') }, null, 2))
        return 0
      }
      console.log(body)
      return 0
    }
    if (cmd === 'sim') {
      let simIndex = indexDir
      let simChanges = []
      let cleanup = null
      let reset = null
      if (opts.withChange) {
        // 复制索引到临时目录，中途改约束（验证 C4）；第二次跑前从 pristine 复位
        const pristine = await fsp.mkdtemp(path.join(os.tmpdir(), 'locira-sim-pristine-'))
        simIndex = await fsp.mkdtemp(path.join(os.tmpdir(), 'locira-sim-work-'))
        await fsp.cp(indexDir, pristine, { recursive: true })
        await fsp.cp(pristine, simIndex, { recursive: true })
        reset = async () => { await fsp.rm(simIndex, { recursive: true, force: true }); await fsp.cp(pristine, simIndex, { recursive: true }) }
        simChanges = [{ atStep: 3, apply: async (dir) => {
          const p = path.join(dir, 'invariants.json')
          const rules = [{ id: 'inv_sim_change', kind: 'forbidden_dependency', from: ['src/a/**'], to: ['src/b/**'], severity: 'warn', conf: 'I', status: 'draft' }]
          await fsp.writeFile(p, JSON.stringify({ version: 1, rules }, null, 2) + '\n', 'utf8')
        } }]
        cleanup = { pristine, work: simIndex }
      }
      const report = await compareRuns({ config: { indexDir: simIndex, assist: opts.assist || 'inline-b1' }, steps: opts.steps || 10, turns: opts.turns || 1, stepsPerTurn: opts.stepsPerTurn, changes: simChanges, reset })
      if (cleanup) { await fsp.rm(cleanup.work, { recursive: true, force: true }); await fsp.rm(cleanup.pristine, { recursive: true, force: true }) }
      const summary = {
        ok: report.sameChain && report.sameLog && report.sameC1 && report.a.c1.stable,
        c1: { count: report.a.c1.count, stable: report.a.c1.stable, hash: report.a.c1.hashes[0] },
        steps: report.a.steps,
        turns: report.a.turns,
        stepsPerTurn: report.a.stepsPerTurn,
        injectedMessages: report.a.injectedMessages,
        injectedTokens: report.a.injectedTokens,
        changeNotices: report.a.changeNotices,
        maxStepTokens: report.a.maxStepTokens,
        deterministic: { chain: report.sameChain, log: report.sameLog, c1: report.sameC1 },
      }
      if (opts.json) console.log(JSON.stringify({ ...summary, log: report.a.log }, null, 2))
      else console.log(JSON.stringify(summary, null, 2))
      return summary.ok ? 0 : 1
    }
    if (cmd === 'doctor') {
      const report = await runDoctor(indexDir)
      console.log(JSON.stringify({ indexDir, ...report }, null, 2))
      return report.ok ? 0 : 1
    }
    if (cmd === 'eject') {
      const result = await ejectArtifacts({ root: opts.root, indexDir, confirm: opts.yes })
      console.log(JSON.stringify({ indexDir, ...result, note: opts.yes ? '已删除（备份见 backup）' : 'dry-run：确认后加 --yes' }, null, 2))
      return opts.yes ? 0 : 2
    }
    if (cmd === 'rules') {
      const loadedRules = await loadRulesFile(indexDir)
      const sub = pos[1]
      if (sub === 'add') {
        const rid = pos[2] || opts.ruleId
        try {
          const rule = createRule({ id: rid, kind: opts.kind, from: opts.from || [], to: opts.to || [], conf: opts.conf, severity: opts.severity, reason: opts.reason })
          const next = upsertRule(loadedRules.rules, rule)
          await saveRulesFile(indexDir, next, loadedRules.version || 1)
          console.log(JSON.stringify({ ok: true, rule: listRules([rule])[0], status: 'draft', note: '已写入 draft；要可硬拦需人工 locira rules approve --by <名字>' }, null, 2))
          return 0
        } catch (err) {
          console.error('新建规则失败：' + err.message)
          return 2
        }
      }
      if (sub === 'rm' || sub === 'remove') {
        const rid = pos[2]
        if (!rid) { console.error('用法：locira rules rm <id>'); return 2 }
        try {
          const next = removeRule(loadedRules.rules, rid)
          await saveRulesFile(indexDir, next, loadedRules.version || 1)
          console.log(JSON.stringify({ ok: true, removed: rid, remaining: next.length }, null, 2))
          return 0
        } catch (err) {
          console.error('删除失败：' + err.message)
          return 2
        }
      }
      if (sub === 'approve') {
        const id = pos[2]
        if (!id) { console.error('用法：locira rules approve <id> --by <你的名字>'); return 2 }
        if (!opts.by) {
          console.error('审批被拒绝：必须提供 --by <你的名字>。审批只能由人执行；Agent 不能批准规则。')
          return 2
        }
        if (!loadedRules.exists) { console.error('没有 invariants.json，先跑 locira scaffold'); return 2 }
        const result = approveRule(loadedRules.rules, id, { by: opts.by })
        await saveRulesFile(indexDir, result.rules, loadedRules.version || 1)
        console.log(JSON.stringify({ ok: true, rule: listRules([result.rule])[0], path: loadedRules.path }, null, 2))
        return 0
      }
      const rows = listRules(loadedRules.rules)
      if (opts.json) { console.log(JSON.stringify({ exists: loadedRules.exists, rules: rows }, null, 2)); return 0 }
      console.log('locira rules（' + rows.length + ' 条）')
      for (const r of rows) {
        console.log('- ' + r.id + ' [' + r.status + '/' + r.conf + '] ' + (r.enforceable ? '可硬拦' : '仅提示') + '  ' + (r.from || []).join(',') + (r.to && r.to.length ? ' → ' + r.to.join(',') : '') + (r.reason ? '（' + r.reason + '）' : ''))
      }
      if (!loadedRules.exists) console.error('[locira] 没有 invariants.json；用 locira scaffold 生成模板')
      return 0
    }
    if (cmd === 'scaffold') {
      const tpl = scaffoldFiles()
      const invPath = path.join(indexDir, 'invariants.json')
      const decPath = path.join(indexDir, 'decisions.md')
      await fsp.mkdir(indexDir, { recursive: true })
      const created = []
      if (!fsExists(invPath)) { await fsp.writeFile(invPath, JSON.stringify(tpl.invariants, null, 2) + '\n', 'utf8'); created.push(invPath) }
      if (!fsExists(decPath)) { await fsp.writeFile(decPath, tpl.decisions, 'utf8'); created.push(decPath) }
      console.log(JSON.stringify({ ok: true, created, skipped: created.length < 2 ? '已存在的不覆盖' : null }, null, 2))
      return 0
    }
    if (cmd === 'ci') {
      const outDir = path.resolve(opts.out || indexDir)
      const metaBefore = await readJson(path.join(outDir, 'meta.json'))
      const filesBefore = digest(await fsp.readFile(path.join(outDir, 'files.jsonl'), 'utf8'))
      const summary = await buildIndex({ repoRoot: root, outDir, incremental: true, quiet: true })
      const filesAfter = digest(await fsp.readFile(path.join(outDir, 'files.jsonl'), 'utf8'))
      const metaAfter = await readJson(path.join(outDir, 'meta.json'))
      const drift = filesBefore !== filesAfter
        || metaBefore.contextDigest !== metaAfter.contextDigest
        || metaBefore.progressDigest !== metaAfter.progressDigest
      const idx = await loadIndex(outDir)
      const inv = await loadInvariantsFile(outDir)
      const { violations, stats } = evaluateDependencyRules({ files: idx.files, rules: inv.rules, descriptors: await descriptors(), packages: idx.packages, aliases: idx.tsconfigs })
      const s = summarize({ violations, stats, rules: inv.rules })
      const report = {
        ok: !drift && s.ok,
        drift,
        filesDigest: filesAfter,
        contextDigest: metaAfter.contextDigest ?? null,
        progressDigest: metaAfter.progressDigest ?? null,
        incremental: summary.incremental,
        invariants: { exists: inv.exists, ruleCount: s.ruleCount, violationCount: s.violationCount, errorCount: s.errorCount },
        violations: violations.slice(0, 10),
      }
      console.log(JSON.stringify(report, null, 2))
      return report.ok ? 0 : 1
    }
    if (cmd === 'progress') {
      const idx = await loadIndex(indexDir)
      const meta = await readJson(path.join(indexDir, 'meta.json')).catch(() => ({}))
      const modules = (await readJson(path.join(indexDir, 'modules.json')).catch(() => ({ modules: [] }))).modules || []
      const inv = await loadInvariantsFile(indexDir)
      const ledger = await loadLedger(indexDir)
      const rendered = await buildProgress({ indexDir, meta, modules, invariants: inv, ledgerRows: ledger.rows })
      if (opts.write || pos.includes('--write')) {
        await fsp.writeFile(path.join(indexDir, 'progress.md'), rendered.text, 'utf8')
        console.log(JSON.stringify({ ok: true, written: path.join(indexDir, 'progress.md'), digest: rendered.digest, tokens: rendered.tokens, bytes: rendered.bytes }, null, 2))
      } else {
        console.log(rendered.text)
        console.error(`[locira] progress: ${rendered.tokens} token / ${rendered.bytes} bytes（--write 可写入 .locira/progress.md）`)
      }
      return 0
    }
    if (cmd === 'show') {
      const target = pos.slice(1).join(' ').trim()
      if (!target) { console.error('用法：locira show <路径> [--history]'); return 2 }
      const idx = await loadIndex(indexDir)
      const entry = idx.files.find((f) => f.path === target)
      const ledger = await loadLedger(indexDir)
      const histResult = await historyWithArchive(indexDir, ledger.rows, target)
      const hist = histResult.rows
      const out = {
        path: target,
        found: Boolean(entry),
        record: entry ? { module: entry.module, doc: entry.doc, decls: (entry.decls || []).length, exports: (entry.exports || []).map((d) => d.name), imports: entry.imports } : null,
        history: hist,
        historyErrors: histResult.errors,
      }
      if (pos.includes('--history') || opts.history) console.log(JSON.stringify(out, null, 2))
      else console.log(JSON.stringify({ ...out, history: hist.slice(-3) }, null, 2))
      return entry ? 0 : 1
    }
    if (cmd === 'compact') {
      const ledger = await loadLedger(indexDir)
      const meta0 = await readJson(path.join(indexDir, 'meta.json')).catch(() => ({}))
      const filesDigest0 = digest(await fsp.readFile(path.join(indexDir, 'files.jsonl'), 'utf8'))
      const existing = await listArchive(indexDir)
      const gen = existing.length + 1
      const effBefore = effectiveRows(ledger.rows)
      const folded = foldLedger(ledger.rows, { keep: opts.keep ?? 2, gen })
      const effAfter = effectiveRows(folded.rows)
      const contextBefore = digest(await fsp.readFile(path.join(indexDir, 'context.md'), 'utf8'))
      const foldedCopy = { ...folded }
      if (folded.archivedCount > 0) {
        await fsp.mkdir(path.join(indexDir, 'archive'), { recursive: true })
        await fsp.writeFile(path.join(indexDir, folded.archiveFile), serializeLedger(folded.archiveRows), 'utf8')
        await saveLedger(indexDir, folded.rows)
      }
      const filesDigest1 = digest(await fsp.readFile(path.join(indexDir, 'files.jsonl'), 'utf8'))
      const contextAfter = digest(await fsp.readFile(path.join(indexDir, 'context.md'), 'utf8'))
      let maxRevPreserved = true
      for (const [id, r] of effBefore) {
        const a = effAfter.get(id)
        if (!a || a.rev !== r.rev) maxRevPreserved = false
      }
      console.log(JSON.stringify({
        ok: true, gen, archived: folded.archivedCount, foldedIds: folded.foldedIds,
        ledgerRowsBefore: ledger.rows.length, ledgerRowsAfter: folded.rows.length,
        filesDigestUnchanged: filesDigest0 === filesDigest1,
        contextDigestUnchanged: contextBefore === contextAfter,
        contextDigest: meta0.contextDigest ?? null,
        effectiveBefore: effBefore.size,
        effectiveAfter: effAfter.size,
        maxRevPreserved,
        archiveFile: folded.archivedCount > 0 ? folded.archiveFile : null,
      }, null, 2))
      return 0
    }
    if (cmd === 'graph') {
      const idx = await loadIndex(indexDir)
      const { graph, cached, file } = await loadOrBuildGraph(indexDir, idx, await descriptors(), { rebuild: opts.rebuild })
      const s = graphStats(graph)
      if (opts.json) {
        console.log(JSON.stringify({ indexDir, cached, file, ...s }, null, 2))
      } else {
        const st = s.engine || {}
        console.log('locira graph（' + (cached ? '缓存命中' : '已重建') + '）')
        console.log('- 节点: ' + s.files + '｜唯一边对: ' + s.edges + '｜内部未解析 import: ' + s.unresolved)
        console.log('- import: EXTRACTED ' + (st.extracted || 0) + ' / INFERRED ' + (st.inferred || 0) + ' / AMBIGUOUS 跳过 ' + (st.ambiguous || 0))
        console.log('- call: ' + ((st.callEdges || 0) + (st.callTyped || 0)) + '（类型感知 ' + (st.callTyped || 0) + '｜弱跳过 ' + (st.callWeakSkipped || 0) + '｜AMBIGUOUS ' + (st.callAmbiguous || 0) + '）')
        console.log('- 跨仓同类型边: ' + (st.sameType || 0))
        console.log('- 缓存: ' + (file || graphPath(indexDir)))
      }
      return 0
    }
    if (cmd === 'impact') {
      const query = pos.slice(1).join(' ').trim()
      if (!query) { console.error('用法：locira impact <路径|模块> [--depth N] [--rank bfs|bestfirst]'); return 2 }
      const idx = await loadIndex(indexDir)
      const graph = opts.calls
        ? (await loadOrBuildGraph(indexDir, idx, await descriptors(), { callMode: opts.callsAll ? 'all' : 'strong', rebuild: opts.rebuild })).graph
        : buildDependencyGraph(idx.files, await descriptors(), idx.packages, { aliases: idx.tsconfigs })
      const seeds = resolveSeeds(idx.files, query)
      const res = impact(graph, { files: idx.files, seeds, depth: opts.depth, rank: opts.rank === 'bestfirst' ? 'bestfirst' : 'bfs', top: 60, query })
      if (opts.json) {
        console.log(JSON.stringify({ query, ...res, byModule: aggregateByModule(res, idx.files), graph: { edges: graph.edges, unresolved: graph.unresolved, stats: graph.stats } }, null, 2))
      } else {
        console.log(renderImpact(res, { query }))
        const agg = aggregateByModule(res, idx.files)
        if (agg.length) console.log('按模块：' + agg.slice(0, 8).map((a) => a.module + '×' + a.count).join('、'))
        const es = graph.stats || {}
        console.log(`（图：${graph.edges} 条边 = import EXTRACTED ${es.extracted || 0} + INFERRED ${es.inferred || 0} + call ${es.callEdges || 0}（类型感知 ${es.callTyped || 0}）；AMBIGUOUS 跳过 ${(es.ambiguous || 0) + (es.callAmbiguous || 0)}；弱调用跳过 ${es.callWeakSkipped || 0}；内部未解析 ${graph.unresolved}）`)
      }
      return 0
    }
    if (cmd === 'check') {
      const idx = await loadIndex(indexDir)
      const inv = await loadInvariantsFile(indexDir)
      const meta = await readJson(path.join(indexDir, 'meta.json')).catch(() => ({}))
      const { violations, stats } = evaluateDependencyRules({ files: idx.files, rules: inv.rules, descriptors: await descriptors(), packages: idx.packages, aliases: idx.tsconfigs })
      const summary = summarize({ violations, stats, rules: inv.rules })
      const graph = buildDependencyGraph(idx.files, await descriptors(), idx.packages, { aliases: idx.tsconfigs })
      const report = {
        ...summary,
        graphEdges: graph.edges,
        graphUnresolved: graph.unresolved,
        indexDir,
        contextDigest: meta.contextDigest ?? null,
        invariants: { exists: inv.exists, path: inv.path, warnings: inv.warnings },
        violations: violations.slice(0, 20),
      }
      console.log(JSON.stringify(report, null, 2))
      if (!inv.exists) console.error('[locira] 没有 invariants.json；只报告空规则（可用 /locira 规则 起草）')
      if (opts.gate && summary.errorCount > 0) return 1
      return 0
    }
    if (cmd === 'find') {
      const query = pos.slice(1).join(' ').trim()
      if (!query) { console.error('缺少查询。用法：locira find <问题>'); return 2 }
      const idx = await loadIndex(indexDir)
      const res = find(idx, query, { top: opts.top, budgetTokens: 300 })
      console.log(renderPlan(res))
      return 0
    }
    if (cmd === 'status') {
      const idx = await loadIndex(indexDir)
      const meta = await readJson(path.join(indexDir, 'meta.json')).catch(() => ({}))
      console.log(JSON.stringify({
        indexDir,
        files: idx.n,
        indexBytes: meta.indexBytes ?? null,
        buildMs: meta.buildMs ?? null,
        descriptorVersion: meta.descriptorVersion ?? null,
        c1Hash: C1_HASH,
      }, null, 2))
      return 0
    }
    console.error('未知命令：' + cmd + '\n' + HELP)
    return 2
  } catch (err) {
    console.error('[locira] ' + (err && err.message ? err.message : String(err)))
    return 1
  }
}

async function listArchive(indexDir) {
  try {
    return (await fsp.readdir(path.join(indexDir, 'archive'))).filter((f) => f.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

async function readJson(p) {
  return JSON.parse(await fsp.readFile(p, 'utf8'))
}

export { normalizeConfig }
