/**
 * Locira 运行时：纯工厂，宿主依赖（defineTool / createUserMessage）由入口注入，便于单测。
 * 缓存契约：C1 只注册一次、内容是静态常量，同会话不改字节。
 *
 * 索引目录按「agent 会话的工作目录」解析（ctx.workingDirectory.get(session)），
 * 因此多会话/多仓库时互不串味；无 agent 或无服务时回退到进程 cwd。
 */
import path from 'node:path'
import fsp from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../config.js'
import { loadIndex, find, renderPlan, digest } from '../engine/search.js'
import { loadInvariantsFile, evaluateDependencyRules, summarize } from '../engine/invariants.js'
import { buildDependencyGraph, resolveSeeds, impact, renderImpact, aggregateByModule } from '../engine/impact.js'
import { renderV0, renderV1, digest as renderDigest } from '../engine/render.js'
import { loadLedger, historyWithArchive } from '../engine/ledger.js'
import { checkEdit, guardMessage } from '../engine/guard.js'
import { loadDescriptors } from '../engine/descriptors.js'
import { loadRepoConfig } from '../engine/config-file.js'
import { UNINITIALIZED, UNINIT_HINT, NUDGE_TEXT, isUninitializedError, initializeRepo } from './init.js'

/** 语言描述符目录（与索引构建用的是同一份）。 */
const LANGS_DIR = fileURLToPath(new URL('../engine/languages/', import.meta.url))

/** C1：静态片段，零变量（无 revision/时间/统计）。改动会破坏前缀缓存。 */
export const C1_TEXT = '[locira] 已启用仓库记忆插件：本仓若有 .locira 索引，先用 locira_status / locira_find 再读代码；没有则 /locira 初始化。'
export const C1_HASH = digest(C1_TEXT)

export function createRuntime({ defineTool, createUserMessage }) {
  return {
    name: 'locira',
    inject: ['tools', 'systemPrompt', 'commands'],
    apply(ctx, rawConfig) {
      const config = normalizeConfig(rawConfig)
      const makeUserMessage = (text) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      // L2：客户端 chip 的数据源（sessionId → { root, indexed, files }）；投影 wire 读取它。
      const activationViews = new Map()
      const state = {
        config,
        promptHash: C1_HASH,
        promptChangeCount: 0,
        preSteps: 0,
        indexes: new Map(), // dir → { index, modules, invariants, error, promise }
        repoConfigs: new Map(), // root → { config, mtimeMs }
        nudgedRoots: new Set(),
        session: { nudged: false, injected: new Map(), tokens: 0, pendingGuard: [], baselines: new Map() },
      }
      /** C5 用的描述符：与索引同一份提取器；加载失败 → null（守卫退回通用正则）。 */
      let descriptorPromise = null
      const descriptorsFor = () => {
        if (!descriptorPromise) descriptorPromise = loadDescriptors(LANGS_DIR).catch(() => null)
        return descriptorPromise
      }
      /** 某个 agent 的仓库根（会话工作目录；服务缺失回退进程 cwd）。 */
      const rootFor = (agent) => {
        try {
          const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : null
          if (wd && typeof wd.get === 'function' && agent && agent.session) {
            const root = wd.get(agent.session)
            if (root) return path.resolve(root)
          }
        } catch {
          /* 服务缺失 → 回退 */
        }
        return process.cwd()
      }
      /** 读仓库级配置（locira/config.json），按 mtime 缓存。 */
      const repoConfigFor = async (root) => {
        const file = path.join(root, 'locira', 'config.json')
        let mtimeMs = 0
        try { mtimeMs = (await fsp.stat(file)).mtimeMs } catch { mtimeMs = 0 }
        const cached = state.repoConfigs.get(root)
        if (cached && cached.mtimeMs === mtimeMs) return cached.config
        const cfg = await loadRepoConfig(root, path.join(root, config.indexDir)).catch(() => ({ mode: 'write' }))
        state.repoConfigs.set(root, { config: cfg, mtimeMs })
        return cfg
      }
      /** 按 agent 计算的生效配置（仓库配置优先于宿主默认）。 */
      const cfgFor = async (agent) => {
        const root = rootFor(agent)
        const repo = await repoConfigFor(root)
        return {
          root,
          indexDir: path.resolve(root, repo.indexDir || config.indexDir),
          assist: repo.assist || config.assist,
          guardEnabled: repo.guardEnabled ?? config.guard.enabled,
          guardMode: repo.guardMode || config.guard.mode,
        }
      }
      const ensure = async (agent) => {
        const cfg = await cfgFor(agent)
        return { ...(await ensureIndex(state, cfg.indexDir, config)), cfg }
      }

      // 命令始终注册：即便禁用，也要能告诉用户"已禁用"以及怎么恢复。
      ctx.commands.register({
        name: 'locira',
        description: '仓库记忆：查看/检索/影响分析/检查/刷新（中文子命令）',
        handler: (inv) => handleCommand(inv, state, config, ensure, cfgFor, descriptorsFor),
      })

      // 注意：cordis 的 apply 不得返回非 disposer 值（会被当成 effect 报 Invalid effect）。
      if (!config.enabled) return

      // C1：唯一的前缀层注入，静态文案，只注册一次。
      ctx.systemPrompt.section({ name: 'locira', order: 60, text: C1_TEXT })

      // C5：预编辑守卫（只对 approved+E；按 agent 的仓库配置决定开关与模式）
      {
        ctx.on('fs/edit-intent', async (target, actor, next) => {
          try {
            const loaded = await ensure(actor && actor.agent)
            if (!loaded.cfg.guardEnabled) return next()
            if (loaded.error) return next()
            const args = actor && (actor.arguments ?? actor.args) ? (actor.arguments ?? actor.args) : {}
            const abs = target && (target.displayPath || target.path) ? String(target.displayPath || target.path) : ''
            const rel = abs ? path.relative(path.dirname(loaded.dir), abs).replace(/\\/g, '/') : String(args.file_path || '').replace(/\\/g, '/')
            const added = String(args.new_string || '')
            // 描述符驱动：与索引同一份 import 提取器 + 描述符声明的路径解析（如 crate:: → src/）
            const ds = await descriptorsFor()
            const violation = checkEdit({
              rules: loaded.invariants?.rules || [],
              filePath: rel,
              addedText: added,
              descriptors: ds,
              files: loaded.index?.files || null,
            })
            if (!violation) return next()
            if (loaded.cfg.guardMode === 'deny') throw new Error(guardMessage(violation))
            state.session.pendingGuard.push({ mode: loaded.cfg.guardMode, violation })
            return next()
          } catch (err) {
            if (err && /违反约束/.test(String(err.message))) throw err
            return next() // fail-open
          }
        })
      }

      // C2：inline-b1，每 turn 首步（step===1）注入 V0（≤240 token；hash 去重 + 每 3 turn 重注）
      {
        ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next()
          if (!decision || decision.kind === 'reject') return decision
          if (payload && payload.step === 1) state.session.turns = (state.session.turns || 0) + 1
          const loaded = await ensure(payload && payload.agent)
          if (loaded.error || loaded.cfg.assist !== 'inline-b1') return decision
          const v0 = capToTokens(renderV0({ modules: loaded.modules || [], rules: loaded.invariants?.rules || [] }), 240)
          const h = renderDigest(v0)
          const vkey = loaded.dir + '#v0'
          const lastTurn = state.session['v0Turn:' + vkey] ?? -99
          const changed = h !== state.session['v0Hash:' + vkey]
          const stale = (state.session.turns || 0) - lastTurn >= 3
          if (!changed && !stale) return decision
          state.session['v0Hash:' + vkey] = h
          state.session['v0Turn:' + vkey] = state.session.turns || 0
          return { ...decision, messages: [...(decision.messages || []), makeUserMessage('[locira] 模块概览（V0，自动；来自 .locira/modules.json）\n' + v0)] }
        })
      }

      // C4：契约/索引变更提醒（每个索引目录各自一条基线；只 append 一次）
      {
        ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next()
          const cfg = await cfgFor(payload && payload.agent)
          if (cfg.assist === 'tool') return decision
          const notice = await detectChange(state, cfg.indexDir)
          if (!notice) return decision
          return { ...decision, messages: [...(decision.messages || []), makeUserMessage(notice)] }
        })
      }

      // L2：注册 locira 投影（客户端 composer chip 用）；服务缺失时静默降级，不影响插件本体。
      if (typeof ctx.inject === 'function') {
        ctx.inject(['sessionProjections'], (pctx) => {
          const service = pctx && pctx.sessionProjections
          if (!service || typeof service.register !== 'function') return
          const passthrough = { parse: (v) => v }
          try {
            service.register({
              key: 'locira',
              stateVersion: 1,
              stateSchema: { parse: (v) => { if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('locira projection state'); return v } },
              init: (header) => ({ sessionId: header && header.sessionId ? String(header.sessionId) : '' }),
              apply: (prev) => ({ sessionId: prev && prev.sessionId ? prev.sessionId : '' }),
              wire: {
                viewSchema: passthrough,
                view: (prev) => {
                  const v = prev && prev.sessionId ? activationViews.get(prev.sessionId) : null
                  return v ? { known: true, root: v.root, indexed: v.indexed, files: v.files } : { known: false }
                },
              },
            })
          } catch {
            /* 投影注册失败只影响 chip，不影响 C1/C3/C5 */
          }
        })
      }

      // L1：未初始化仓库的一次性引导（append-only；每个仓库根一次；不自动初始化）
      {
        ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next()
          if (!decision || decision.kind === 'reject') return decision
          const loaded = await ensure(payload && payload.agent)
          const sessId = payload && payload.agent && payload.agent.session && (payload.agent.session.id || payload.agent.session.sessionId)
          if (sessId) activationViews.set(String(sessId), { root: loaded.cfg.root, indexed: loaded.error === null, files: loaded.index ? loaded.index.n : 0 })
          if (loaded.error !== UNINITIALIZED) return decision
          const root = loaded.cfg.root
          if (state.nudgedRoots.has(root)) return decision
          state.nudgedRoots.add(root)
          return { ...decision, messages: [...(decision.messages || []), makeUserMessage(NUDGE_TEXT)] }
        })
      }

      // C3：读/编辑后被读文件的模块 V1（追加通道，hash 去重，≤200 token）+ 一次性引导 + C5 后置
      {
        ctx.on('tools/post-execute', async (exec, _result, next) => {
          const decision = await next()
          if (!config.enabled) return decision
          const extras = []
          const loaded = await ensure(exec && exec.agent)
          if (loaded.error) return decision
          // 一次性引导（每个仓库根一次）
          if (config.inject.nudgeOncePerSession && !state.nudgedRoots.has(loaded.cfg.root)) {
            state.nudgedRoots.add(loaded.cfg.root)
            extras.push(makeUserMessage('[locira] 本仓有仓库记忆：可用 locira_find 定位（清单 ≈1KB），locira_status 看索引状态；规则见 .locira/invariants.json。'))
          }
          // C5 后置：warn 追加提醒 / block 标失败并给纠正反馈
          const guardNote = exec && exec.name === 'edit' && state.session.pendingGuard.length > 0 ? state.session.pendingGuard.shift() : null
          if (guardNote && config.guard.enabled) {
            const text = guardMessage(guardNote.violation)
            if (guardNote.mode === 'block') {
              return { kind: 'block', feedback: [{ type: 'text', text: text + '；本次编辑已执行但被标记失败，请撤销或改用合规实现。' }], additionalContexts: decision.additionalContexts || [] }
            }
            extras.push(makeUserMessage(text))
          }
          // 读后注入 V1
          const touched = touchedPath(exec)
          if (loaded.cfg.assist !== 'tool' && touched && loaded.modules) {
            const entry = loaded.index.files.find((f) => f.path === touched)
            if (entry && !entry.module) entry.module = String(entry.path).split('/')[0] || 'root'
            if (entry) {
              const mod = loaded.modules.find((m) => m.id === entry.module)
              const v1 = renderV1({ module: mod || { id: entry.module, files: 1, dirs: [entry.dir], entry: '', topExports: [] }, rules: loaded.invariants?.rules || [] })
              const h = renderDigest(v1)
              const est = Math.round(Buffer.byteLength(v1, 'utf8') / 3.5)
              const key = loaded.dir + '#' + entry.module
              if (h !== state.session.injected.get(key) && est <= 200 && state.session.tokens + est <= config.inject.stepBudgetTokens) {
                state.session.injected.set(key, h)
                state.session.tokens += est
                extras.push(makeUserMessage('[locira] 模块 ' + entry.module + ' 摘要（自动，来自索引）\n' + v1))
              }
            }
          }
          if (extras.length === 0) return decision
          return { ...decision, additionalContexts: [...(decision.additionalContexts || []), ...extras] }
        })
      }

      // 只观察、不注入：缓存可观测性（promptHash / promptChangeCount）。
      if (typeof ctx.on === 'function') {
        ctx.on('agent/pre-step', async (_payload, next) => {
          state.preSteps++
          const h = digest(C1_TEXT)
          if (h !== state.promptHash) {
            state.promptHash = h
            state.promptChangeCount++
          }
          return typeof next === 'function' ? next() : undefined
        })
      }

      ctx.tools.register(defineTool({
        name: 'locira_init',
        description: '初始化本仓库的 Locira 索引（scaffold + buildIndex；只写 .locira/ 与 .dsh/skills/）。用于未初始化仓库，完成后再用 locira_find 定位。',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(_args, exec) {
          const cfg = await cfgFor(exec && exec.agent)
          const res = await initializeRepo({ root: cfg.root, indexDir: cfg.indexDir })
          state.indexes.delete(cfg.indexDir)
          state.repoConfigs.delete(cfg.root)
          state.nudgedRoots.add(cfg.root)
          return { text: 'locira 初始化完成：' + res.files + ' 文件、' + res.modules + ' 模块（' + res.ms + 'ms，' + res.indexDir + '）' }
        },
      }))

      ctx.tools.register(defineTool({
        name: 'locira_find',
        description: '仓库记忆检索：用自然语言找位置。返回候选文件与行区间（比 grep + 读整文件省上下文）；知道确切标识符时直接用 grep。',
        parameters: {
          query: { type: 'string', required: true, description: '自然语言问题，例如「登录超时在哪实现」' },
          top: { type: 'number', description: '候选数量（默认 5）' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              tokens: { type: 'integer', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(args, exec) {
          const loaded = await ensure(exec && exec.agent)
          if (loaded.error === UNINITIALIZED) return { text: UNINIT_HINT, tokens: 0 }
          if (loaded.error) return { text: loaded.error, tokens: 0 }
          const res = find(loaded.index, String(args.query || ''), {
            top: typeof args.top === 'number' ? args.top : 5,
            budgetTokens: config.budget.listTokens,
          })
          return { text: renderPlan(res), tokens: res.tokens }
        },
      }))

      ctx.tools.register(defineTool({
        name: 'locira_status',
        description: '报告 Locira 自身状态：是否启用、索引是否可读、缓存指标（promptHash / promptChangeCount）。',
        parameters: {},
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              promptChangeCount: { type: 'integer', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(_args, exec) {
          const loaded = await ensure(exec && exec.agent)
          const lines = [
            'locira 状态',
            '- 启用: 是',
            '- 注入模式: ' + config.assist,
            '- 索引: ' + (loaded.error === UNINITIALIZED ? '未初始化（发送 /locira 初始化）' : loaded.error ? '不可用（' + loaded.error + '）' : loaded.index.n + ' 个文件（' + loaded.dir + '）'),
            '- 缓存: promptHash=' + state.promptHash + ' promptChangeCount=' + state.promptChangeCount + ' preSteps=' + state.preSteps,
          ]
          return { text: lines.join('\n'), promptChangeCount: state.promptChangeCount }
        },
      }))
    },
  }
}

/** 按 token 预算截断多行文本（保留行边界）。 */
function capToTokens(text, maxTokens) {
  const lines = String(text).split('\n')
  const out = []
  let bytes = 0
  for (const line of lines) {
    const b = Buffer.byteLength(line, 'utf8') + 1
    if ((bytes + b) / 3.5 > maxTokens && out.length > 0) break
    out.push(line)
    bytes += b
  }
  return out.join('\n')
}

/** 检测某个索引目录的约束/索引是否在会话中途变化（每个目录独立基线）。 */
async function detectChange(state, dir) {
  const invText = await fsp.readFile(path.join(dir, 'invariants.json'), 'utf8').catch(() => '')
  const invDigest = renderDigest(invText)
  const meta = await readJsonSafe(path.join(dir, 'meta.json'))
  const filesDigest = (meta && meta.filesJsonlDigest) || ''
  const prev = state.session.baselines.get(dir)
  if (!prev) {
    state.session.baselines.set(dir, { invDigest, filesDigest })
    return null
  }
  const parts = []
  if (invDigest !== prev.invDigest) parts.push('约束文件 invariants.json 已变化')
  if (filesDigest !== prev.filesDigest) parts.push('索引已刷新（filesJsonlDigest ' + (prev.filesDigest || '—') + ' → ' + (filesDigest || '—') + '）')
  if (parts.length === 0) return null
  state.session.baselines.set(dir, { invDigest, filesDigest })
  return '[locira] ' + parts.join('；') + '。若正在按旧约束/旧索引工作，请重新核对（locira check / locira_find）。'
}

const READ_TOOLS = new Set(['read', 'edit', 'write'])

/** 从工具调用里取出被读/被编辑的文件路径（相对 cwd 或仓库）。 */
function touchedPath(exec) {
  const name = String(exec?.name || exec?.tool?.name || '')
  if (!READ_TOOLS.has(name)) return ''
  const args = exec?.arguments ?? exec?.args ?? {}
  const raw = args.file_path || args.path || args.filePath || ''
  if (typeof raw !== 'string' || !raw) return ''
  return raw.replace(/\\/g, '/').replace(/^\.\//, '')
}

async function readJsonSafe(p) {
  try {
    return JSON.parse(await fsp.readFile(p, 'utf8'))
  } catch {
    return null
  }
}

/** 读取并缓存某个目录的索引（每个目录独立，多会话/多仓库互不串味）。 */
async function ensureIndex(state, dir, config) {
  let entry = state.indexes.get(dir)
  if (!entry) {
    entry = { dir, index: null, modules: null, invariants: null, error: null, promise: null }
    state.indexes.set(dir, entry)
  }
  if (entry.index) return entry
  if (entry.error) return { error: entry.error, dir }
  if (!entry.promise) {
    entry.promise = Promise.all([loadIndex(dir), loadInvariantsFile(dir), readJsonSafe(path.join(dir, 'modules.json'))])
      .then(([idx, inv, mods]) => {
        entry.index = idx
        entry.invariants = inv
        entry.modules = (mods && mods.modules) || []
        return entry
      })
      .catch((err) => {
        entry.error = isUninitializedError(err) ? UNINITIALIZED : (err && err.message ? err.message : String(err))
        return { error: entry.error, dir }
      })
  }
  return entry.promise
}

const SUBCOMMAND_ALIASES = {
  状态: 'status', 查看: 'show', 看: 'show', 检索: 'find', 找: 'find',
  影响: 'impact', 检查: 'check', 刷新: 'refresh', 设置: 'config', 帮助: 'help', 初始化: 'init', 初始化仓库: 'init',
  status: 'status', show: 'show', find: 'find', impact: 'impact',
  check: 'check', refresh: 'refresh', config: 'config', help: 'help', init: 'init',
}

async function handleCommand(inv, state, config, ensure, cfgFor, descriptorsFor) {
  const raw = String(inv.rawInput || '').trim()
  const [first, ...rest] = raw.split(/\s+/)
  const sub = SUBCOMMAND_ALIASES[first] || (first ? 'unknown' : 'help')
  const arg = rest.join(' ').trim()
  const agent = inv && inv.agent
  if (!config.enabled && sub !== 'status' && sub !== 'help') {
    return { kind: 'success', text: 'locira 已禁用。恢复：/locira 设置 启用 是，或设置页打开「启用」。' }
  }
  switch (sub) {
    case 'status': {
      const loaded = await ensure(agent)
      return { kind: 'success', text: [
        'locira 状态',
        '- 启用: ' + (config.enabled ? '是' : '否'),
        '- 注入模式: ' + config.assist,
        '- 索引: ' + (loaded.error === UNINITIALIZED ? '未初始化（发送 /locira 初始化）' : loaded.error ? '不可用（' + loaded.error + '）' : loaded.index.n + ' 个文件（' + loaded.dir + '）'),
        '- 缓存: promptHash=' + state.promptHash + ' promptChangeCount=' + state.promptChangeCount,
      ].join('\n') }
    }
    case 'init': {
      const cfg = await cfgFor(agent)
      const res = await initializeRepo({ root: cfg.root, indexDir: cfg.indexDir })
      state.indexes.delete(cfg.indexDir)
      state.repoConfigs.delete(cfg.root)
      state.nudgedRoots.add(cfg.root)
      return { kind: 'success', text: [
        'locira 初始化完成',
        '- 根: ' + res.root,
        '- 索引: ' + res.indexDir,
        '- 文件: ' + res.files + '｜模块: ' + res.modules,
        '- 用时: ' + res.ms + 'ms',
        '- 下一步: /locira 检查；或在对话里直接用 locira_find 定位',
      ].join('\n') }
    }
    case 'find': {
      if (!arg) return { kind: 'success', text: '用法：/locira 找 <自然语言问题>' }
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const res = find(loaded.index, arg, { top: 5, budgetTokens: config.budget.listTokens })
      return { kind: 'success', text: renderPlan(res) }
    }
    case 'show': {
      if (!arg) return { kind: 'success', text: '用法：/locira 看 <路径或模块>' }
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const files = loaded.index.files
      const hit = files.find((f) => f.path === arg) || files.find((f) => f.path.startsWith(arg + '/')) || files.find((f) => f.path.includes(arg))
      if (!hit) return { kind: 'success', text: '没有找到：' + arg }
      const ledger = await loadLedger(loaded.dir)
      const hist = (await historyWithArchive(loaded.dir, ledger.rows, hit.path)).rows.slice(-5)
      const lines = [
        hit.path,
        '- 模块：' + hit.module + '｜行数：' + hit.lines,
        hit.doc ? '- 说明：' + hit.doc : '',
        '- 声明：' + (hit.decls || []).length + ' 个｜导出：' + ((hit.exports || []).slice(0, 8).map((d) => d.name).join(', ') || '—'),
        '- 历史：' + (hist.length ? hist.map((r) => r.op === 'fold' ? 'fold(gen' + r.gen + ')' : 'rev' + r.rev + (r.deleted ? '(删除)' : '')).join('、') : '（无账本记录）'),
      ]
      return { kind: 'success', text: lines.filter(Boolean).join('\n') }
    }
    case 'impact': {
      if (!arg) return { kind: 'success', text: '用法：/locira 影响 <路径或模块>' }
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const graph = buildDependencyGraph(loaded.index.files, await descriptorsFor())
      const seeds = resolveSeeds(loaded.index.files, arg)
      const res = impact(graph, { files: loaded.index.files, seeds, depth: 2, rank: 'bfs', top: 60, query: arg })
      const agg = aggregateByModule(res, loaded.index.files)
      const text = [renderImpact(res, { query: arg }), agg.length ? '按模块：' + agg.slice(0, 8).map((a) => a.module + '×' + a.count).join('、') : ''].filter(Boolean).join('\n')
      return { kind: 'success', text }
    }
    case 'check': {
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const invs = loaded.invariants || (await loadInvariantsFile(loaded.dir))
      const { violations, stats } = evaluateDependencyRules({ files: loaded.index.files, rules: invs.rules, descriptors: await descriptorsFor() })
      const s = summarize({ violations, stats, rules: invs.rules })
      const lines = [
        'locira 检查',
        '- 规则：' + s.ruleCount + ' 条（生效 ' + s.activeRuleCount + '，可硬拦 ' + s.enforceableRuleCount + '）',
        '- 依赖边检查：' + s.edgesChecked + '｜违规：' + s.violationCount + '（error ' + s.errorCount + '）',
      ]
      if (!invs.exists) lines.push('- 提示：本仓没有 .locira/invariants.json，可先起草规则')
      for (const v of violations.slice(0, 10)) lines.push('  · [' + v.severity + '] ' + v.ruleId + ': ' + v.from + ' → ' + v.to)
      if (violations.length > 10) lines.push('  … 另有 ' + (violations.length - 10) + ' 条')
      return { kind: 'success', text: lines.join('\n') }
    }
    case 'refresh':
      return { kind: 'success', text: '索引刷新请在终端跑：locira refresh（插件不自动写盘）' }
    case 'config': {
      const cfg = await cfgFor(agent)
      return { kind: 'success', text: [
        'locira 配置（仓库级 locira/config.json 优先，其次宿主配置）',
        '- 启用: ' + config.enabled,
        '- 注入模式: ' + cfg.assist,
        '- 自动刷新: ' + config.autoRefresh,
        '- 拦截: ' + cfg.guardEnabled + '（' + cfg.guardMode + '）',
        '- 索引目录: ' + cfg.indexDir,
      ].join('\n') }
    }
    case 'unknown':
      return { kind: 'success', text: '未知子命令。可用：/locira 看｜影响｜检查｜刷新｜状态｜设置｜帮助' }
    default:
      return { kind: 'success', text: [
        'locira —— 仓库记忆',
        '用法：',
        '  /locira 找 <问题>      检索',
        '  /locira 看 <路径>       查看记录与历史',
        '  /locira 影响 <路径>     影响分析',
        '  /locira 检查            校验索引与约束',
        '  /locira 刷新            提示用终端 locira refresh',
        '  /locira 状态            索引与缓存状态',
        '  /locira 设置            查看配置',
      ].join('\n') }
  }
}
