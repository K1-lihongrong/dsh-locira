/**
 * Locira 运行时：纯工厂，宿主依赖（defineTool / createUserMessage）由入口注入，便于单测。
 * 缓存契约：C1 只注册一次、内容是静态常量，同会话不改字节。
 *
 * 索引目录按「agent 会话的工作目录」解析（ctx.workingDirectory.get(session)），
 * 因此多会话/多仓库时互不串味；无 agent 或无服务时回退到进程 cwd。
 */
import path from 'node:path'
import os from 'node:os'
import fsSync from 'node:fs'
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
import { loadRulesFile, listRules, createRule, upsertRule, saveRulesFile, approveRule } from '../engine/rules.js'
import { loadOrBuildGraph, graphStats } from '../engine/graphcache.js'
import { loadRepoConfig, setRepoConfig } from '../engine/config-file.js'
import { UNINITIALIZED, UNINIT_HINT, NUDGE_TEXT, isUninitializedError, initializeRepo, refreshRepo, probeIndexSync } from './init.js'

/** 语言描述符目录（与索引构建用的是同一份）。 */
const LANGS_DIR = fileURLToPath(new URL('../engine/languages/', import.meta.url))

/** C1：静态片段，零变量（无 revision/时间/统计）。改动会破坏前缀缓存。 */
export const C1_TEXT = '[locira] 已启用仓库记忆插件：本仓若有 .locira 索引，先用 locira_status / locira_find 再读代码；没有则 /locira 初始化。'
export const C1_HASH = digest(C1_TEXT)

/** 投影的「还不知道」值：模块级常量，view 反复返回同一引用，registry 的 Object.is 不会重复发布。 */
const LOCIRA_UNKNOWN_VIEW = Object.freeze({ known: false })

/** 插件被禁用时的值：chip 说「已禁用」，而不是永远 pending 或谎称会自动上报。 */
const LOCIRA_DISABLED_VIEW = Object.freeze({
  known: true,
  enabled: false,
  root: '',
  indexed: false,
  files: 0,
  builtAt: 0,
  mode: 'write',
  stats: null,
  session: Object.freeze({ finds: 0, tokens: 0, guards: 0, edits: 0, refreshedAt: 0 }),
})

/** 只读仓库的统一拒绝文案（与 CLI 语义一致）。 */
const READONLY_TEXT = '仓库为只读模式（locira/config.json mode: read-only），未执行写操作'

/** 面板「本会话」计数的零值（冻结，避免共享可变对象）。 */
const EMPTY_USAGE = Object.freeze({ finds: 0, tokens: 0, guards: 0, edits: 0, refreshedAt: 0 })

/** 注入文本的粗略 token（与仓库其它预算口径一致：UTF-8 字节 / 3.5）。 */
const estimateTokens = (text) => Math.max(1, Math.round(Buffer.byteLength(String(text || ''), 'utf8') / 3.5))

/** 内容块数组里的纯文本（用于估算模型读到的字节）。 */
function contentText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

/** 工具参数既可能是对象也可能是 JSON 串；解析失败返回 null。 */
function parseArguments(value) {
  if (!value) return null
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}

/**
 * 从会话事件折叠面板的「本会话」计数（纯函数，与宿主内存无关）。
 *
 * 这样计数是**日志事实**而不是进程内状态：重启 DSH、恢复旧会话后依然能算出
 * 同一次会话里用过几次、注入了多少 token——不会再出现「用上了但没测到」。
 * 只处理与 Locira 有关的事件，其余事件原样返回（引用不变 → 零下游工作）。
 * @param {object} state - 当前投影状态（含 usage / pending / cwd）。
 * @param {object} event - 一个已提交的会话事件。
 * @returns {object} 新状态（无相关事件时返回原引用）。
 */
function foldUsage(state, event) {
  const usage = state.usage || EMPTY_USAGE
  let pending = state.pending || {}
  let finds = Number(usage.finds) || 0
  let tokens = Number(usage.tokens) || 0
  let guards = Number(usage.guards) || 0
  let edits = Number(usage.edits) || 0
  let refreshedAt = Number(usage.refreshedAt) || 0
  let changed = false
  const type = event && event.type
  const data = (event && event.data) || {}
  const cwd = state.cwd || ''

  if (type === 'tool/call') {
    const name = String(data.name || '')
    if (name.startsWith('locira_')) {
      const callId = String(data.callId || '')
      if (callId) pending = { ...pending, [callId]: name }
      changed = true
      if (name === 'locira_find') finds += 1
      if (name === 'locira_refresh' || name === 'locira_init') {
        edits = 0
        refreshedAt = Number(event.time) || refreshedAt
      }
    } else if (name === 'edit' || name === 'write') {
      const args = parseArguments(data.arguments)
      if (args && insideRepo(cwd, String(args.file_path || args.path || args.filePath || ''))) {
        edits += 1
        changed = true
      }
    }
  } else if (type === 'tool/result') {
    const message = data.message || {}
    const callId = String(message.toolCallId || (message.source && message.source.callId) || '')
    const name = callId ? pending[callId] : undefined
    if (name) {
      const text = contentText(message.content)
      tokens += estimateTokens(text)
      if (message.isError && text.includes('违反约束')) guards += 1
      const copy = { ...pending }
      delete copy[callId]
      pending = copy
      changed = true
    }
  } else if (type === 'tool/ptc-dispatch') {
    const name = String(data.name || '')
    if (name.startsWith('locira_')) {
      if (name === 'locira_find') finds += 1
      if (name === 'locira_refresh' || name === 'locira_init') {
        edits = 0
        refreshedAt = Number(event.time) || refreshedAt
      }
      const text = contentText(data.content)
      tokens += estimateTokens(text)
      if (data.isError && text.includes('违反约束')) guards += 1
      changed = true
    } else if (name === 'edit' || name === 'write') {
      const args = parseArguments(data.arguments)
      if (args && insideRepo(cwd, String(args.file_path || args.path || args.filePath || ''))) {
        edits += 1
        changed = true
      }
    }
  } else if (type === 'user/message') {
    const source = data.source || {}
    if (source.kind === 'locira') {
      const text = contentText(data.content)
      tokens += estimateTokens(text)
      if (String(source.summary || '').includes('约束提醒')) guards += 1
      changed = true
    }
  } else if (type === 'command/run') {
    const name = String(data.name || '')
    const args = String(data.args || '').trim()
    if (name === 'locira' && (args.startsWith('初始化') || args.startsWith('刷新'))) {
      edits = 0
      refreshedAt = Number(event.time) || refreshedAt
      changed = true
    }
  }

  if (!changed) return state
  return { ...state, usage: { finds, tokens, guards, edits, refreshedAt }, pending }
}

export function createRuntime({ defineTool, createUserMessage }) {
  return {
    name: 'locira',
    inject: ['tools', 'systemPrompt', 'commands'],
    apply(ctx, rawConfig) {
      const config = normalizeConfig(rawConfig)
      // 真开关：LOCIRA_DISABLED=1 等价于「禁用」（只保留 /locira 状态｜帮助）。
      if (process.env.LOCIRA_DISABLED === '1') config.enabled = false
      // 注入来源：source.kind 不是 'user' —— 聊天把它渲染成一行折叠的「上下文注入 · locira」，
      // 而不是用户气泡。form:'notice' 让宿主用 notice 版式：折叠行只显示一句 summary，展开才看全文。
      const makeContextMessage = (text, summary) => createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'locira', form: 'notice', summary: String(summary).slice(0, 120) },
      })
      // ---- L2 客户端 chip / 面板的数据源 ----
      // 两件事分开，避免「用上了却没测到」：
      // 1) 「索引可用吗 / 构建于何时 / 规模」是文件系统事实 → knownBySession（可同步探测）；
      // 2) 「本会话用了几次 / 注入了多少」是日志事实 → 投影 apply 折叠会话事件（持久、重启可重建）。
      // view 在每个提交事件边界重新组装；值不变时复用冻结引用，registry 的 Object.is 抑制推送。
      const knownBySession = new Map() // id → { root, indexed, files, builtAt, mode, stats }
      const views = new Map() // id → frozen view
      const editBaselines = new Map() // id → { builtAt, edits }：索引重建那一刻的编辑基线
      /** agent → 会话 id（Session.id 来自 header.id）；拿不到时返回空串。 */
      const sessionIdOf = (agent) => {
        const session = agent && agent.session
        if (!session) return ''
        const id = session.id || session.sessionId
        return id ? String(id) : ''
      }
      /** 写入一次索引快照（不直接发视图；视图在下一次投影求值时组装）。 */
      const setKnown = (sessionId, snapshot, cfg) => {
        const id = String(sessionId)
        if (!snapshot) return
        knownBySession.set(id, {
          root: String(snapshot.root || (cfg && cfg.root) || ''),
          indexed: snapshot.indexed === true,
          files: Number.isFinite(Number(snapshot.files)) ? Number(snapshot.files) : 0,
          builtAt: Number(snapshot.builtAt) || 0,
          mode: (cfg && cfg.mode) || snapshot.mode || 'write',
          guardEnabled: typeof snapshot.guardEnabled === 'boolean' ? snapshot.guardEnabled : null,
          guardMode: snapshot.guardMode || null,
          stats: snapshot.stats || null,
        })
      }
      /** 把一次真实加载结果写进快照（索引/规则在会话中被改过时，mtime 探测让它自愈）。 */
      const publishLoaded = (agent, loaded) => {
        if (!loaded) return
        const id = sessionIdOf(agent)
        if (!id) return
        const cfg = loaded.cfg || { root: loaded.dir || '', indexDir: loaded.dir || '' }
        const snapshot = probeIndexSync(cfg.root, cfg.indexDir || config.indexDir)
        setKnown(id, {
          ...snapshot,
          indexed: loaded.error === null || loaded.error === undefined,
          files: loaded.index && Number.isFinite(loaded.index.n) ? loaded.index.n : snapshot.files,
        }, cfg)
      }
      /** 刚写过盘（init/refresh）：直接按磁盘快照刷新，不强迫加载整份索引。 */
      const publishFromProbe = (agent, cfg) => {
        const id = sessionIdOf(agent)
        if (!id || !cfg) return
        setKnown(id, probeIndexSync(cfg.root, cfg.indexDir || config.indexDir), cfg)
      }
      const forgetSession = (sessionId) => {
        const id = String(sessionId)
        knownBySession.delete(id)
        views.delete(id)
        editBaselines.delete(id)
      }
      const state = {
        config,
        promptHash: C1_HASH,
        promptChangeCount: 0,
        preSteps: 0,
        indexes: new Map(), // dir → { index, modules, invariants, error, promise }
        repoConfigs: new Map(), // root → { config, mtimeMs }
        nudgedRoots: new Set(),
        session: { nudged: false, injected: new Map(), tokens: 0, pendingGuard: [], pendingDerived: [], genWarned: new Set(), baselines: new Map() },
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
          mode: repo.mode || 'write',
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
        handler: (inv) => handleCommand(inv, state, config, ensure, cfgFor, descriptorsFor, publishLoaded, publishFromProbe),
      })

      // L2：注册 locira 投影（客户端 composer chip 用）；服务缺失时静默降级，不影响插件本体。
      // 放在 enabled 早退之前：禁用时 chip 仍要能说「已禁用」，而不是永远 pending 并谎称会自动上报。
      if (typeof ctx.inject === 'function') {
        ctx.inject(['sessionProjections'], (pctx) => {
          const service = pctx && pctx.sessionProjections
          if (!service || typeof service.register !== 'function') return
          const passthrough = { parse: (v) => v }
          const onRejected = (error) => {
            console.error('[locira] 投影注册失败：' + (error && error.message ? error.message : String(error)))
          }
          try {
            // register 返回 Promise<ProjectionHandle>：注册归属调用 fiber，必须等它完成
            // 才能对外发布，失败也只能降级到 chip（C1/C3/C5 不受影响）。
            const registered = service.register({
              key: 'locira',
              stateVersion: 4,
              stateSchema: { parse: (v) => { if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('locira projection state'); return v } },
              // 会话标识在 SessionHeader 上是 `id`（不是 sessionId）：读错字段会让
              // 状态永远停在「检测中」——v0.36.0 的 chip 一直如此就是这里。
              // cwd 一并存进 state：恢复的旧会话不会发 session/created，view 需要靠它现场探测。
              init: (header) => ({
                sessionId: header && header.id ? String(header.id) : '',
                cwd: header && header.cwd ? String(header.cwd) : '',
                rev: 0,
                usage: { finds: 0, tokens: 0, guards: 0, edits: 0, refreshedAt: 0 },
                pending: {},
              }),
              // 每个提交事件推进 rev；同时折叠「本会话用量」——计数来自日志，不来自进程内存，
              // 因此重启、恢复旧会话后仍然算得对。无关键事件时 usage 不变，view 复用旧引用。
              apply: (prev, event) => {
                const next = {
                  sessionId: prev && prev.sessionId ? prev.sessionId : '',
                  cwd: prev && prev.cwd ? prev.cwd : '',
                  rev: ((prev && prev.rev) | 0) + 1,
                  usage: prev && prev.usage ? prev.usage : EMPTY_USAGE,
                  pending: prev && prev.pending ? prev.pending : {},
                }
                return foldUsage(next, event)
              },
              wire: {
                viewSchema: passthrough,
                // chip 是装饰性读数，不进 Session 摘要（列表行不必背这个字段）。
                summary: false,
                view: (state) => {
                  if (!config.enabled) return LOCIRA_DISABLED_VIEW
                  const id = state && state.sessionId ? String(state.sessionId) : ''
                  if (!id) return LOCIRA_UNKNOWN_VIEW
                  let known = knownBySession.get(id)
                  if (!known && state.cwd) {
                    // 恢复的旧会话不会触发 session/created（不会重新公告），首帧也没有 pre-step：
                    // 用 init 带进来的 cwd 同步探测一次，打开旧会话就能看到真实状态。
                    try {
                      setKnown(id, probeIndexSync(state.cwd, config.indexDir))
                    } catch {
                      /* 探测失败保留 unknown，等下一次 pre-step/工具刷新 */
                    }
                    known = knownBySession.get(id)
                  }
                  if (!known) return LOCIRA_UNKNOWN_VIEW
                  const usage = state.usage || EMPTY_USAGE
                  const builtAt = Number(known.builtAt) || 0
                  // 索引被重建（含终端 refresh）后，重建前的编辑不该再算「落后」：
                  // 以 builtAt 为界记一条编辑基线，只显示基线之后的编辑数。
                  let baseline = editBaselines.get(id)
                  if (!baseline || baseline.builtAt !== builtAt) {
                    baseline = { builtAt, edits: Number(usage.edits) || 0 }
                    editBaselines.set(id, baseline)
                  }
                  const edits = Math.max(0, (Number(usage.edits) || 0) - baseline.edits)
                  const refreshedAt = Math.max(Number(usage.refreshedAt) || 0, builtAt)
                  const next = {
                    known: true,
                    enabled: true,
                    root: known.root,
                    indexed: known.indexed,
                    files: known.files,
                    builtAt,
                    mode: known.mode,
                    guard: {
                      enabled: typeof known.guardEnabled === 'boolean' ? known.guardEnabled : !!config.guard.enabled,
                      mode: known.guardMode || config.guard.mode,
                    },
                    stats: known.stats,
                    session: {
                      finds: Number(usage.finds) || 0,
                      tokens: Number(usage.tokens) || 0,
                      guards: Number(usage.guards) || 0,
                      edits,
                      refreshedAt,
                    },
                  }
                  const prev = views.get(id)
                  if (prev && JSON.stringify(prev) === JSON.stringify(next)) return prev
                  const frozen = Object.freeze(next)
                  views.set(id, frozen)
                  return frozen
                },
              },
            })
            if (registered && typeof registered.catch === 'function') registered.catch(onRejected)
          } catch (error) {
            onRejected(error)
          }
        })
      }

      // 注意：cordis 的 apply 不得返回非 disposer 值（会被当成 effect 报 Invalid effect）。
      if (!config.enabled) return

      // C1：唯一的前缀层注入，静态文案，只注册一次。
      ctx.systemPrompt.section({ name: 'locira', order: 60, text: C1_TEXT })

      // C5：预编辑守卫（只对 approved+E；按 agent 的仓库配置决定开关与模式）
      {
        ctx.on('fs/edit-intent', async (target, actor, next) => {
          try {
            const loaded = await ensure(actor && actor.agent)
            if (loaded.error) return next()
            const args = actor && (actor.arguments ?? actor.args) ? (actor.arguments ?? actor.args) : {}
            const abs = target && (target.displayPath || target.path) ? String(target.displayPath || target.path) : ''
            const rel = abs ? path.relative(path.dirname(loaded.dir), abs).replace(/\\/g, '/') : String(args.file_path || '').replace(/\\/g, '/')
            // 派生护栏（不需要人工批准，warn 不拦）：生成物 / .locira 产物被直接编辑时，
            // 在编辑完成后提醒一次——这条对 Agent 是「别在会被覆盖的文件上白干」。
            const derived = derivedEditNote(loaded, rel)
            if (derived && !state.session.genWarned.has(derived.key)) {
              state.session.genWarned.add(derived.key)
              state.session.pendingDerived.push(derived)
            }
            if (!loaded.cfg.guardEnabled) return next()
            // new_string 是 edit 的增量；write 只有在**新建文件**时才整份都算新增
            // （覆盖已有文件无法区分增删，宁可放过也不误拦）。
            let added = String(args.new_string || '')
            if (!added && args.content) {
              const absPath = abs || (rel ? path.resolve(loaded.cfg.root, rel) : '')
              let exists = true
              try { exists = absPath ? fsSync.existsSync(absPath) : true } catch { exists = true }
              if (!exists) added = String(args.content)
            }
            // 描述符驱动：与索引同一份 import 提取器 + 描述符声明的路径解析（如 crate:: → src/）
            const ds = await descriptorsFor()
            const violation = checkEdit({
              rules: loaded.invariants?.rules || [],
              filePath: rel,
              addedText: added,
              descriptors: ds,
              files: loaded.index?.files || null,
              packages: loaded.index?.packages || null,
              aliases: loaded.index?.tsconfigs || null,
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
          const text = '[locira] 模块概览（V0，自动；来自 .locira/modules.json）\n' + v0
          return { ...decision, messages: [...(decision.messages || []), makeContextMessage(text, '模块概览（V0）')] }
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
          return { ...decision, messages: [...(decision.messages || []), makeContextMessage(notice, '索引/约束已变化')] }
        })
      }

      // L2 首帧：会话进入 store 时同步探测一次（只读两个小文件，不阻塞会话）。
      if (typeof ctx.on === 'function') {
        ctx.on('session/created', (session) => {
          try {
            const id = session && session.id
            const cwd = session && session.header && session.header.cwd
            if (id && cwd) setKnown(id, probeIndexSync(cwd, config.indexDir))
          } catch {
            /* chip 数据失败不影响会话本身 */
          }
        })
        ctx.on('session/disposed', (session) => {
          const id = session && session.id
          if (id) forgetSession(id)
        })
      }

      // L1：未初始化仓库的一次性引导（append-only；每个仓库根一次；不自动初始化）
      {
        ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next()
          if (!decision || decision.kind === 'reject') return decision
          const loaded = await ensure(payload && payload.agent)
          publishLoaded(payload && payload.agent, loaded)
          // 配置里的 nudgeOncePerSession 同时管这条引导：关掉就一条都不发（v0.36.1 补齐，
          // 之前它只门控 C3 的那条，关不掉这里）。
          if (!config.inject.nudgeOncePerSession) return decision
          if (loaded.error !== UNINITIALIZED) return decision
          const root = loaded.cfg.root
          if (state.nudgedRoots.has(root)) return decision
          state.nudgedRoots.add(root)
          return { ...decision, messages: [...(decision.messages || []), makeContextMessage(NUDGE_TEXT, '本仓还没有 .locira 索引')] }
        })
      }

      // C3：读/编辑后被读文件的模块 V1（追加通道，hash 去重，≤200 token）+ 一次性引导 + C5 后置
      {
        ctx.on('tools/post-execute', async (exec, _result, next) => {
          const decision = await next()
          if (!config.enabled) return decision
          const extras = []
          const loaded = await ensure(exec && exec.agent)
          // 任何工具活动都顺带刷新一次视图（外部 refresh 后不必等一整轮）。
          publishLoaded(exec && exec.agent, loaded)
          if (loaded.error) return decision
          // 一次性引导（每个仓库根一次）
          if (config.inject.nudgeOncePerSession && !state.nudgedRoots.has(loaded.cfg.root)) {
            state.nudgedRoots.add(loaded.cfg.root)
            const nudge = '[locira] 本仓有仓库记忆：可用 locira_find 定位（清单 ≈1KB），locira_status 看索引状态；规则见 .locira/invariants.json。'
            extras.push(makeContextMessage(nudge, '本仓有仓库记忆'))
          }
          // 派生护栏提醒（生成物 / 索引产物；独立于规则守卫，只提醒不拦）
          const derivedNote = state.session.pendingDerived.length > 0 ? state.session.pendingDerived.shift() : null
          if (derivedNote) extras.push(makeContextMessage(derivedNoteText(derivedNote), derivedNote.kind === 'generated' ? '生成物提醒' : '索引产物提醒'))
          // C5 后置：warn 追加提醒 / block 标失败并给纠正反馈
          const guardNote = exec && exec.name === 'edit' && state.session.pendingGuard.length > 0 ? state.session.pendingGuard.shift() : null
          // 仓库级开关优先（opt-in 可能只在本仓开启，宿主配置仍是默认关）。
          if (guardNote && loaded.cfg.guardEnabled) {
            const text = guardMessage(guardNote.violation)
            if (guardNote.mode === 'block') {
              return { kind: 'block', feedback: [{ type: 'text', text: text + '；本次编辑已执行但被标记失败，请撤销或改用合规实现。' }], additionalContexts: decision.additionalContexts || [] }
            }
            extras.push(makeContextMessage(text, '约束提醒'))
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
                extras.push(makeContextMessage('[locira] 模块 ' + entry.module + ' 摘要（自动，来自索引）\n' + v1, '模块 ' + entry.module))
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
          if (cfg.mode === 'read-only') return { text: READONLY_TEXT }
          const res = await initializeRepo({ root: cfg.root, indexDir: cfg.indexDir })
          state.indexes.delete(cfg.indexDir)
          state.repoConfigs.delete(cfg.root)
          state.nudgedRoots.add(cfg.root)
          publishFromProbe(exec && exec.agent, cfg)
          return { text: 'locira 初始化完成：' + res.files + ' 文件、' + res.modules + ' 模块（' + res.ms + 'ms，' + res.indexDir + '）' }
        },
      }))

      ctx.tools.register(defineTool({
        name: 'locira_refresh',
        description: '增量刷新本仓库的 Locira 索引（只写 .locira/；受仓库只读配置约束）。索引陈旧、或刚改过大量文件后使用；未初始化时先用 locira_init。',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(_args, exec) {
          const cfg = await cfgFor(exec && exec.agent)
          if (cfg.mode === 'read-only') return { text: READONLY_TEXT }
          try {
            const res = await refreshRepo({ root: cfg.root, indexDir: cfg.indexDir })
            state.indexes.delete(cfg.indexDir)
            state.repoConfigs.delete(cfg.root)
            publishFromProbe(exec && exec.agent, cfg)
            return { text: 'locira 刷新完成：+' + res.added + ' 文件 / -' + res.deleted + ' 删除（共 ' + res.files + ' 文件，' + res.ms + 'ms）' }
          } catch (err) {
            return { text: String((err && err.message) || err) }
          }
        },
      }))

      ctx.tools.register(defineTool({
        name: 'locira_propose_rule',
        description: '把一条候选约束记为 draft 规则（只创建草稿，永远不会批准、不会拦编辑）。必须在用户明确同意后才调用；之后请用户在输入框发 /locira 批准 <id>（或终端 locira rules approve）才会生效。',
        parameters: {
          from: { type: 'array', items: { type: 'string' }, required: true, description: '源 glob，例如 ["src/auth/**"]' },
          to: { type: 'array', items: { type: 'string' }, required: true, description: '目标 glob，例如 ["src/pay/**"]' },
          reason: { type: 'string', required: true, description: '一句话说明为什么禁止（给批准的人看）' },
          kind: { type: 'string', description: '规则类型：forbidden_dependency / layer_direction（默认前者）' },
          evidence: { type: 'string', description: '证据：对话出处、文件:行、违规样例' },
          id: { type: 'string', description: '可选规则 id；默认按 from/to 生成' },
        },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(args, exec) {
          const cfg = await cfgFor(exec && exec.agent)
          if (cfg.mode === 'read-only') return { text: READONLY_TEXT }
          try {
            const from = Array.isArray(args.from) ? args.from.map(String) : []
            const to = Array.isArray(args.to) ? args.to.map(String) : []
            const loadedRules = await loadRulesFile(cfg.indexDir)
            const id = String(args.id || '').trim() || ('inv_auto_' + digest(from.join('|') + '→' + to.join('|')).slice(0, 8))
            const existing = (loadedRules.rules || []).find((r) => r.id === id)
            if (existing) return { text: '已存在规则 ' + id + '（状态 ' + existing.status + '）；批准用 /locira 批准 ' + id }
            const rule = createRule({
              id,
              kind: String(args.kind || 'forbidden_dependency'),
              from,
              to,
              reason: String(args.reason || ''),
              evidence: String(args.evidence || ''),
              origin: { session: sessionIdOf(exec && exec.agent), at: new Date().toISOString() },
            })
            await saveRulesFile(cfg.indexDir, upsertRule(loadedRules.rules || [], rule), loadedRules.version || 1)
            state.indexes.delete(cfg.indexDir)
            state.repoConfigs.delete(cfg.root)
            publishFromProbe(exec && exec.agent, cfg)
            const enabledHint = cfg.guardEnabled === true ? '' : '（规则守护当前未启用，批准后还需 /locira 开启规则）'
            return { text: '已记录草稿 ' + id + '（不会拦任何编辑）' + enabledHint + '。请让用户在输入框发 /locira 批准 ' + id + ' 才会生效。' }
          } catch (err) {
            return { text: String((err && err.message) || err) }
          }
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
          publishLoaded(exec && exec.agent, loaded)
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
  // 提醒的同时让缓存失效：批准规则/终端刷新后，下一步就按新数据工作（不依赖重启或 mode）。
  state.indexes.delete(dir)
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

// 生成目录：这些目录通常被索引排除（扫描时剪枝），所以护栏必须按路径判断，
// 不能只查索引条目——Agent 恰恰最容易在这些「不在索引里」的地方乱改。
// 不含 bin/：本项目 bin/ 放的是手写入口。
const GEN_DIRS = new Set(['dist', 'build', 'out', 'generated', '__generated__', 'third_party', 'third-party', 'vendor', 'coverage', '.next', '.nuxt', '.output', '.svelte-kit'])

/** 派生护栏：要被编辑的文件是不是生成物 / .locira 产物。 */
function derivedEditNote(loaded, rel) {
  if (!rel || rel.startsWith('..')) return null
  if (rel === '.locira' || rel.startsWith('.locira/')) return { key: 'index:' + rel, kind: 'index-artifact', path: rel }
  const parts = rel.split('/')
  if (parts.some((p) => GEN_DIRS.has(p))) return { key: 'gen-path:' + rel, kind: 'generated', path: rel }
  const files = loaded && loaded.index && Array.isArray(loaded.index.files) ? loaded.index.files : []
  const entry = files.find((f) => f.path === rel)
  if (entry && entry.gen) return { key: 'gen-file:' + rel, kind: 'generated', path: rel }
  return null
}

/** 派生护栏的提醒文案：说清「为什么提醒 + 应该改哪里」，不吓人。 */
function derivedNoteText(note) {
  if (note.kind === 'generated') {
    return '[locira] 你刚改了生成物：' + note.path + '。它通常由构建产出（dist/generated/vendor 或带 @generated 头），下次构建会被覆盖；优先改源头，确实要手改请在提交说明里写明。'
  }
  return '[locira] 不要手改 .locira/ 产物：' + note.path + '。索引用 /locira 刷新 重建；规则用 /locira 规则 查看、/locira 批准 <id> 批准。'
}

/** 相对/绝对路径是否落在仓库根内（只用于统计「本会话改过几个文件」）。 */
function insideRepo(root, rawPath) {
  const resolved = path.isAbsolute(rawPath) ? rawPath : path.resolve(root, rawPath)
  const rel = path.relative(root, resolved)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** 索引与规则文件的 mtime：变了就说明该目录需要重载（外部 refresh / 规则批准 / 重建索引）。 */
async function indexStamps(dir) {
  const stamps = { invMtimeMs: 0, metaMtimeMs: 0 }
  try { stamps.invMtimeMs = (await fsp.stat(path.join(dir, 'invariants.json'))).mtimeMs } catch { stamps.invMtimeMs = 0 }
  try { stamps.metaMtimeMs = (await fsp.stat(path.join(dir, 'meta.json'))).mtimeMs } catch { stamps.metaMtimeMs = 0 }
  return stamps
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
  const stamps = await indexStamps(dir)
  let entry = state.indexes.get(dir)
  // 索引或规则在会话中被重建/修改：立刻丢弃缓存，让下一次读取拿到新数据。
  // 这条是「变更即时生效」的核心——不依赖 C4 提醒，也不依赖注入模式。
  if (entry && (entry.invMtimeMs !== stamps.invMtimeMs || entry.metaMtimeMs !== stamps.metaMtimeMs)) {
    state.indexes.delete(dir)
    entry = undefined
  }
  if (!entry) {
    entry = {
      dir, index: null, modules: null, invariants: null, error: null, promise: null,
      invMtimeMs: stamps.invMtimeMs, metaMtimeMs: stamps.metaMtimeMs,
    }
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
  规则: 'rules', 批准: 'approve', 开启规则: 'rules-on', 关闭规则: 'rules-off', 硬拦规则: 'rules-hard', 图: 'graph',
  'rules-on': 'rules-on', 'rules-off': 'rules-off', 'rules-hard': 'rules-hard',
  status: 'status', show: 'show', find: 'find', impact: 'impact', graph: 'graph',
  check: 'check', refresh: 'refresh', config: 'config', help: 'help', init: 'init',
  rules: 'rules', approve: 'approve',
}

async function handleCommand(inv, state, config, ensure, cfgFor, descriptorsFor, publishLoaded, publishFromProbe) {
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
      if (publishLoaded) publishLoaded(agent, loaded)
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
      if (cfg.mode === 'read-only') return { kind: 'success', text: READONLY_TEXT }
      const res = await initializeRepo({ root: cfg.root, indexDir: cfg.indexDir })
      state.indexes.delete(cfg.indexDir)
      state.repoConfigs.delete(cfg.root)
      state.nudgedRoots.add(cfg.root)
      if (publishFromProbe) publishFromProbe(agent, cfg)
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
      const wantsCalls = /--calls(-all)?\b/.test(arg)
      const callsAll = /--calls-all\b/.test(arg)
      const query = arg.replace(/--calls(-all)?\b/g, '').trim()
      if (!query) return { kind: 'success', text: '用法：/locira 影响 <路径或模块> [--calls]' }
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const graph = wantsCalls
        ? (await loadOrBuildGraph(loaded.dir, loaded.index, await descriptorsFor(), { callMode: callsAll ? 'all' : 'strong' })).graph
        : buildDependencyGraph(loaded.index.files, await descriptorsFor(), loaded.index.packages, { aliases: loaded.index.tsconfigs })
      const seeds = resolveSeeds(loaded.index.files, query)
      const res = impact(graph, { files: loaded.index.files, seeds, depth: 2, rank: 'bfs', top: 60, query })
      const agg = aggregateByModule(res, loaded.index.files)
      const es = graph.stats || {}
      const edgeLine = '边：import EXTRACTED ' + (es.extracted || 0) + ' / INFERRED ' + (es.inferred || 0) + (wantsCalls ? ' / call ' + (es.callEdges || 0) + '（类型感知 ' + (es.callTyped || 0) + '，弱调用跳过 ' + (es.callWeakSkipped || 0) + '）' : '') + ' / AMBIGUOUS 跳过 ' + ((es.ambiguous || 0) + (es.callAmbiguous || 0)) + ' / 内部未解析 ' + (es.internalUnresolved || 0)
      const text = [renderImpact(res, { query }), agg.length ? '按模块：' + agg.slice(0, 8).map((a) => a.module + '×' + a.count).join('、') : '', edgeLine, wantsCalls ? '' : '（加 --calls 可把调用关系也纳入影响面）'].filter(Boolean).join('\n')
      return { kind: 'success', text }
    }
    case 'graph': {
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const { graph, cached, file } = await loadOrBuildGraph(loaded.dir, loaded.index, await descriptorsFor(), {})
      const s = graphStats(graph)
      const st = s.engine || {}
      return { kind: 'success', text: [
        'locira 图（' + (cached ? '缓存命中' : '已重建') + '）',
        '- 节点: ' + s.files + '｜唯一边对: ' + s.edges + '｜内部未解析 import: ' + s.unresolved,
        '- import: EXTRACTED ' + (st.extracted || 0) + ' / INFERRED ' + (st.inferred || 0) + ' / AMBIGUOUS 跳过 ' + (st.ambiguous || 0),
        '- call: ' + ((st.callEdges || 0) + (st.callTyped || 0)) + '（类型感知 ' + (st.callTyped || 0) + '｜弱跳过 ' + (st.callWeakSkipped || 0) + '｜AMBIGUOUS ' + (st.callAmbiguous || 0) + '）',
        '- 跨仓同类型边: ' + (st.sameType || 0),
        '- 缓存: ' + (file || '（未写入）'),
      ].join('\n') }
    }
    case 'check': {
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const invs = loaded.invariants || (await loadInvariantsFile(loaded.dir))
      const { violations, stats } = evaluateDependencyRules({ files: loaded.index.files, rules: invs.rules, descriptors: await descriptorsFor(), packages: loaded.index.packages, aliases: loaded.index.tsconfigs })
      const s = summarize({ violations, stats, rules: invs.rules })
      const lines = [
        'locira 检查',
        '- 规则：' + s.ruleCount + ' 条（生效 ' + s.activeRuleCount + '，可硬拦 ' + s.enforceableRuleCount + '）',
        '- 依赖边检查：' + s.edgesChecked + '（EXTRACTED ' + (s.extracted || 0) + ' / INFERRED ' + (s.inferred || 0) + ' / AMBIGUOUS 跳过 ' + (s.ambiguous || 0) + ' / 内部未解析 ' + (s.internalUnresolved || 0) + '）｜违规：' + s.violationCount + '（error ' + s.errorCount + '）',
      ]
      if (!invs.exists) lines.push('- 提示：本仓没有 .locira/invariants.json，可先起草规则')
      for (const v of violations.slice(0, 10)) lines.push('  · [' + v.severity + '] ' + v.ruleId + ': ' + v.from + ' → ' + v.to)
      if (violations.length > 10) lines.push('  … 另有 ' + (violations.length - 10) + ' 条')
      return { kind: 'success', text: lines.join('\n') }
    }
    case 'rules': {
      const loaded = await ensure(agent)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const inv = loaded.invariants || (await loadInvariantsFile(loaded.dir))
      const rows = listRules(inv.rules)
      const lines = ['locira 规则（草稿不拦；只有 approved + E 会在编辑前硬拦）']
      const guardOn = loaded.cfg.guardEnabled === true
      lines.push('- 守护：' + (guardOn ? '已启用（模式 ' + loaded.cfg.guardMode + '）' : '未启用 —— /locira 开启规则（warn）或 /locira 硬拦规则（deny）'))
      if (rows.length === 0) lines.push('- 还没有规则。规则由人批准后才生效；可让 Agent 提议（只生成草稿）。')
      for (const r of rows) {
        lines.push('  · ' + r.id + ' [' + r.status + (r.enforceable ? '，会拦' : '，不拦') + '] ' + (r.from.join(', ') || '?') + ' → ' + (r.to.join(', ') || '?') + (r.reason ? '（' + r.reason + '）' : ''))
        if (r.evidence) lines.push('    证据：' + String(r.evidence).slice(0, 160))
      }
      if (rows.some((r) => !r.enforceable)) lines.push('- 批准（只能由人）：在输入框发 /locira 批准 <id>')
      return { kind: 'success', text: lines.join('\n') }
    }
    case 'rules-on':
    case 'rules-off':
    case 'rules-hard': {
      const cfg = await cfgFor(agent)
      if (cfg.mode === 'read-only') return { kind: 'success', text: READONLY_TEXT }
      const enabled = sub !== 'rules-off'
      const mode = sub === 'rules-hard' ? 'deny' : 'warn'
      try {
        await setRepoConfig(cfg.root, { guardEnabled: enabled, guardMode: mode })
      } catch (err) {
        return { kind: 'success', text: '写入仓库配置失败：' + String((err && err.message) || err) }
      }
      state.repoConfigs.delete(cfg.root)
      state.indexes.delete(cfg.indexDir)
      if (publishFromProbe) publishFromProbe(agent, cfg)
      return {
        kind: 'success',
        text: enabled
          ? '已启用规则守护（' + mode + '，写入 locira/config.json）：只有 approved+E 的规则会生效，草稿仍不拦。关闭：/locira 关闭规则'
          : '已关闭规则守护：规则保留但不再参与预检。重新开启：/locira 开启规则',
      }
    }
    case 'approve': {
      if (!arg) return { kind: 'success', text: '用法：/locira 批准 <规则 id>（批准只能由人执行；先 /locira 规则 查看）' }
      const cfg = await cfgFor(agent)
      if (cfg.mode === 'read-only') return { kind: 'success', text: READONLY_TEXT }
      try {
        const loadedRules = await loadRulesFile(cfg.indexDir)
        if (!loadedRules.exists) return { kind: 'success', text: '本仓没有 .locira/invariants.json；先 /locira 初始化。' }
        let by = 'user'
        try { by = os.userInfo().username || by } catch { /* 保持 user */ }
        const result = approveRule(loadedRules.rules, arg, { by })
        await saveRulesFile(cfg.indexDir, result.rules, loadedRules.version || 1)
        state.indexes.delete(cfg.indexDir)
        state.repoConfigs.delete(cfg.root)
        if (publishFromProbe) publishFromProbe(agent, cfg)
        return { kind: 'success', text: '已批准 ' + result.rule.id + '（by ' + by + '）：' + (result.rule.from.join(', ') || '?') + ' → ' + (result.rule.to.join(', ') || '?') + ' 现在会在预检硬拦。' }
      } catch (err) {
        return { kind: 'success', text: String((err && err.message) || err) }
      }
    }
    case 'refresh': {
      const cfg = await cfgFor(agent)
      if (cfg.mode === 'read-only') return { kind: 'success', text: READONLY_TEXT }
      try {
        const res = await refreshRepo({ root: cfg.root, indexDir: cfg.indexDir })
        state.indexes.delete(cfg.indexDir)
        state.repoConfigs.delete(cfg.root)
        if (publishFromProbe) publishFromProbe(agent, cfg)
        return { kind: 'success', text: 'locira 刷新完成：+' + res.added + ' 文件 / -' + res.deleted + ' 删除（共 ' + res.files + ' 文件，' + res.ms + 'ms）' }
      } catch (err) {
        return { kind: 'success', text: String((err && err.message) || err) }
      }
    }
    case 'config': {
      const cfg = await cfgFor(agent)
      return { kind: 'success', text: [
        'locira 配置（仓库级 locira/config.json 优先，其次宿主配置）',
        '- 启用: ' + config.enabled,
        '- 注入模式: ' + cfg.assist,
        '- 自动刷新: ' + config.autoRefresh + '（预留；刷新用 /locira 刷新 或面板）',
        '- 仓库模式: ' + cfg.mode,
        '- 拦截: ' + cfg.guardEnabled + '（' + cfg.guardMode + '）',
        '- 索引目录: ' + cfg.indexDir,
      ].join('\n') }
    }
    case 'unknown':
      return { kind: 'success', text: '未知子命令。可用：/locira 找｜看｜影响｜检查｜规则｜图｜刷新｜状态｜设置｜帮助' }
    default:
      return { kind: 'success', text: [
        'locira —— 仓库记忆',
        '用法：',
        '  /locira 找 <问题>      检索',
        '  /locira 看 <路径>       查看记录与历史',
        '  /locira 影响 <路径>     影响分析（加 --calls 含强调用边；--calls-all 放宽）',
        '  /locira 图              依赖图缓存统计（import + 调用边）',
        '  /locira 检查            校验索引与约束',
        '  /locira 规则            列出规则（草稿/生效）',
        '  /locira 批准 <id>       批准一条草稿规则（只能由人执行）',
        '  /locira 刷新            增量刷新索引（只写 .locira/）',
        '  /locira 状态            索引与缓存状态',
        '  /locira 设置            查看配置',
      ].join('\n') }
  }
}
