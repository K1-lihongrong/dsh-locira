/**
 * Locira 运行时：纯工厂，宿主依赖（defineTool）由入口注入，便于单测。
 * 缓存契约：C1 只注册一次、内容是静态常量，同会话不改字节。
 */
import path from 'node:path'
import fsp from 'node:fs/promises'
import { normalizeConfig } from '../config.js'
import { loadIndex, find, renderPlan, digest } from '../engine/search.js'
import { loadInvariantsFile, evaluateDependencyRules, summarize } from '../engine/invariants.js'
import { buildDependencyGraph, resolveSeeds, impact, renderImpact, aggregateByModule } from '../engine/impact.js'
import { renderV0, renderV1, digest as renderDigest } from '../engine/render.js'
import { loadLedger, historyWithArchive } from '../engine/ledger.js'
import { checkEdit, guardMessage } from '../engine/guard.js'

/** C1：静态片段，零变量（无 revision/时间/统计）。改动会破坏前缀缓存。 */
export const C1_TEXT = '[locira] 本仓有仓库记忆：模块与约束索引在 .locira/（先查再改）。命令：/locira 看｜影响｜检查｜刷新。'
export const C1_HASH = digest(C1_TEXT)

export function createRuntime({ defineTool, createUserMessage }) {
  return {
    name: 'locira',
    inject: ['tools', 'systemPrompt', 'commands'],
    apply(ctx, rawConfig) {
      const config = normalizeConfig(rawConfig)
      const makeUserMessage = (text) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      const state = {
        config,
        promptHash: C1_HASH,
        promptChangeCount: 0,
        preSteps: 0,
        index: null,
        indexError: null,
        loadPromise: null,
        modules: null,
        invariants: null,
        session: { nudged: false, injected: new Map(), tokens: 0, pendingGuard: [] },
      }

      // 命令始终注册：即便禁用，也要能告诉用户"已禁用"以及怎么恢复。
      ctx.commands.register({
        name: 'locira',
        description: '仓库记忆：查看/检索/影响分析/检查/刷新（中文子命令）',
        handler: (inv) => handleCommand(inv, state, config),
      })

      // 注意：cordis 的 apply 不得返回非 disposer 值（会被当成 effect 报 Invalid effect）。
      if (!config.enabled) return

      // C1：唯一的前缀层注入，静态文案，只注册一次。
      ctx.systemPrompt.section({ name: 'locira', order: 60, text: C1_TEXT })

      // C5：预编辑守卫（只对 approved+E；deny 直接抛错，warn/block 进 post-execute）
      if (config.guard.enabled) {
        ctx.on('fs/edit-intent', async (target, actor, next) => {
          try {
            const loaded = await ensureIndex(state, config);
            if (loaded.error) return next();
            const args = actor && actor.args ? actor.args : {};
            const abs = target && (target.displayPath || target.path) ? String(target.displayPath || target.path) : ''
            const rel = abs ? path.relative(path.dirname(path.resolve(config.indexDir)), abs).replace(/\\/g, '/') : String(args.file_path || '').replace(/\\/g, '/')
            const added = String(args.new_string || '')
            const violation = checkEdit({ rules: state.invariants?.rules || [], filePath: rel, addedText: added })
            if (!violation) return next();
            if (config.guard.mode === 'deny') throw new Error(guardMessage(violation));
            state.session.pendingGuard.push({ mode: config.guard.mode, violation });
            return next();
          } catch (err) {
            if (err && /违反约束/.test(String(err.message))) throw err;
            return next(); // fail-open
          }
        });
      }

      // C2：inline-b1 模式下，每 turn 首步（step===1）注入 V0（≤240 token；hash 去重，最多每 3 个 turn 重注一次）
      if (config.assist === 'inline-b1') {
        ctx.on('agent/pre-step', async (payload, next) => {
          const decision = await next();
          if (!decision || decision.kind === 'reject') return decision;
          if (payload && payload.step === 1) state.session.turns = (state.session.turns || 0) + 1;
          const loaded = await ensureIndex(state, config);
          if (loaded.error) return decision;
          const v0 = capToTokens(renderV0({ modules: state.modules || [], rules: state.invariants?.rules || [] }), 240);
          const h = renderDigest(v0);
          const lastTurn = state.session.v0Turn ?? -99;
          const changed = h !== state.session.v0Hash;
          const stale = (state.session.turns || 0) - lastTurn >= 3;
          if (!changed && !stale) return decision;
          state.session.v0Hash = h;
          state.session.v0Turn = state.session.turns || 0;
          return { ...decision, messages: [...(decision.messages || []), makeUserMessage('[locira] 模块概览（V0，自动；来自 .locira/modules.json）\n' + v0)] };
        });
      }

      // C4：契约/索引变更提醒（只 append 一次；基线在首个 pre-step 建立）
      if (config.assist !== 'tool') {
        ctx.on('agent/pre-step', async (_payload, next) => {
          const decision = await next();
          const notice = await detectChange(state, config);
          if (!notice) return decision;
          return { ...decision, messages: [...(decision.messages || []), makeUserMessage(notice)] };
        });
      }

      // C3：读/编辑后被读文件的模块 V1（追加通道，内容 hash 去重，预算 ≤200 token）
      // C2 的「一次性引导」也走追加通道（比 pre-step 更简单且缓存安全）。
      if (config.assist !== 'tool' || config.inject.nudgeOncePerSession) {
        ctx.on('tools/post-execute', async (exec, _result, next) => {
          const decision = await next();
          if (!config.enabled) return decision;
          const extras = [];
          const loaded = await ensureIndex(state, config);
          if (loaded.error) return decision;
          // 一次性引导：只在非 tool 模式且配置开启时发一次
          if (!state.session.nudged && config.inject.nudgeOncePerSession) {
            state.session.nudged = true;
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
          const touched = touchedPath(exec);
          if (config.assist !== 'tool' && touched && state.modules) {
            const entry = loaded.index.files.find((f) => f.path === touched)
            if (entry && !entry.module) entry.module = String(entry.path).split('/')[0] || 'root'
            if (entry) {
              const mod = state.modules.find((m) => m.id === entry.module)
              const rules = state.invariants?.rules || []
              const v1 = renderV1({ module: mod || { id: entry.module, files: 1, dirs: [entry.dir], entry: '', topExports: [] }, rules })
              const h = renderDigest(v1)
              const est = Math.round(Buffer.byteLength(v1, 'utf8') / 3.5)
              if (h !== state.session.injected.get(entry.module) && est <= 200 && state.session.tokens + est <= config.inject.stepBudgetTokens) {
                state.session.injected.set(entry.module, h)
                state.session.tokens += est
                extras.push(makeUserMessage('[locira] 模块 ' + entry.module + ' 摘要（自动，来自索引）\n' + v1))
              }
            }
          }
          if (extras.length === 0) return decision;
          return { ...decision, additionalContexts: [...(decision.additionalContexts || []), ...extras] };
        });
      }

      // 只观察、不注入：用于缓存可观测性（promptHash / promptChangeCount）。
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
        async execute(args) {
          const loaded = await ensureIndex(state, config)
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
        async execute() {
          const loaded = await ensureIndex(state, config)
          const lines = [
            'locira 状态',
            '- 启用: 是',
            `- 注入模式: ${config.assist}`,
            `- 索引: ${loaded.error ? '不可用（' + loaded.error + '）' : loaded.index.n + ' 个文件（' + path.resolve(config.indexDir) + '）'}`,
            `- 缓存: promptHash=${state.promptHash} promptChangeCount=${state.promptChangeCount} preSteps=${state.preSteps}`,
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

/** 检测约束文件/索引是否在会话中途变化；变化时返回一条提醒（并更新基线）。 */
async function detectChange(state, config) {
  const dir = path.resolve(config.indexDir);
  const invText = await fsp.readFile(path.join(dir, 'invariants.json'), 'utf8').catch(() => '');
  const invDigest = renderDigest(invText);
  const meta = await readJsonSafe(path.join(dir, 'meta.json'));
  const filesDigest = (meta && meta.filesJsonlDigest) || '';
  if (!state.session.baseline) {
    state.session.baseline = { invDigest, filesDigest };
    return null;
  }
  const b = state.session.baseline;
  const parts = [];
  if (invDigest !== b.invDigest) parts.push('约束文件 invariants.json 已变化');
  if (filesDigest !== b.filesDigest) parts.push('索引已刷新（filesJsonlDigest ' + (b.filesDigest || '—') + ' → ' + (filesDigest || '—') + '）');
  if (parts.length === 0) return null;
  state.session.baseline = { invDigest, filesDigest };
  return '[locira] ' + parts.join('；') + '。若正在按旧约束/旧索引工作，请重新核对（locira check / locira_find）。';
}

const READ_TOOLS = new Set(['read', 'edit', 'write'])

/** 从工具调用里取出被读/被编辑的文件路径（相对 cwd 或仓库）。 */
function touchedPath(exec) {
  const name = String(exec?.name || exec?.tool?.name || '')
  if (!READ_TOOLS.has(name)) return ''
  const args = exec?.args || {}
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

async function ensureIndex(state, config) {
  if (state.index) return { index: state.index }
  if (state.indexError) return { error: state.indexError }
  if (!state.loadPromise) {
    state.loadPromise = Promise.all([
      loadIndex(path.resolve(config.indexDir)),
      loadInvariantsFile(path.resolve(config.indexDir)),
      readJsonSafe(path.join(path.resolve(config.indexDir), 'modules.json')),
    ])
      .then(([idx, inv, mods]) => {
        state.index = idx
        state.invariants = inv
        state.modules = (mods && mods.modules) || []
        return { index: idx }
      })
      .catch((err) => { state.indexError = err && err.message ? err.message : String(err); return { error: state.indexError } })
  }
  return state.loadPromise
}

const SUBCOMMAND_ALIASES = {
  状态: 'status', 查看: 'show', 看: 'show', 检索: 'find', 找: 'find',
  影响: 'impact', 检查: 'check', 刷新: 'refresh', 设置: 'config', 帮助: 'help',
  status: 'status', show: 'show', find: 'find', impact: 'impact',
  check: 'check', refresh: 'refresh', config: 'config', help: 'help',
}

async function handleCommand(inv, state, config) {
  const raw = String(inv.rawInput || '').trim()
  const [first, ...rest] = raw.split(/\s+/)
  const sub = SUBCOMMAND_ALIASES[first] || (first ? 'unknown' : 'help')
  const arg = rest.join(' ').trim()
  if (!config.enabled && sub !== 'status' && sub !== 'help') {
    return { kind: 'success', text: 'locira 已禁用。恢复：/locira 设置 启用 是，或设置页打开「启用」。' }
  }
  switch (sub) {
    case 'status': {
      const loaded = await ensureIndex(state, config)
      return { kind: 'success', text: [
        'locira 状态',
        `- 启用: ${config.enabled ? '是' : '否'}`,
        `- 注入模式: ${config.assist}`,
        `- 索引: ${loaded.error ? '不可用（' + loaded.error + '）' : loaded.index.n + ' 个文件'}`,
        `- 缓存: promptHash=${state.promptHash} promptChangeCount=${state.promptChangeCount}`,
      ].join('\n') }
    }
    case 'find': {
      if (!arg) return { kind: 'success', text: '用法：/locira 找 <自然语言问题>' }
      const loaded = await ensureIndex(state, config)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const res = find(loaded.index, arg, { top: 5, budgetTokens: config.budget.listTokens })
      return { kind: 'success', text: renderPlan(res) }
    }
    case 'show': {
      if (!arg) return { kind: 'success', text: '用法：/locira 看 <路径或模块>' }
      const loaded = await ensureIndex(state, config)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const files = loaded.index.files
      const hit = files.find((f) => f.path === arg) || files.find((f) => f.path.startsWith(arg + '/')) || files.find((f) => f.path.includes(arg))
      if (!hit) return { kind: 'success', text: '没有找到：' + arg }
      const ledger = await loadLedger(path.resolve(config.indexDir))
      const hist = (await historyWithArchive(path.resolve(config.indexDir), ledger.rows, hit.path)).rows.slice(-5)
      const lines = [
        `${hit.path}`,
        `- 模块：${hit.module}｜行数：${hit.lines}`,
        hit.doc ? `- 说明：${hit.doc}` : '',
        `- 声明：${(hit.decls || []).length} 个｜导出：${(hit.exports || []).slice(0, 8).map((d) => d.name).join(', ') || '—'}`,
        `- 历史：${hist.length ? hist.map((r) => r.op === 'fold' ? `fold(gen${r.gen})` : `rev${r.rev}${r.deleted ? '(删除)' : ''}`).join('、') : '（无账本记录）'}`,
      ]
      return { kind: 'success', text: lines.filter(Boolean).join('\n') }
    }
    case 'impact': {
      if (!arg) return { kind: 'success', text: '用法：/locira 影响 <路径或模块>' }
      const loaded = await ensureIndex(state, config)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const graph = buildDependencyGraph(loaded.index.files)
      const seeds = resolveSeeds(loaded.index.files, arg)
      const res = impact(graph, { files: loaded.index.files, seeds, depth: 2, rank: 'bfs', top: 60, query: arg })
      const agg = aggregateByModule(res, loaded.index.files)
      const text = [renderImpact(res, { query: arg }), agg.length ? '按模块：' + agg.slice(0, 8).map((a) => a.module + '×' + a.count).join('、') : ''].filter(Boolean).join('\n')
      return { kind: 'success', text }
    }
    case 'check': {
      const loaded = await ensureIndex(state, config)
      if (loaded.error) return { kind: 'success', text: '索引不可用：' + loaded.error }
      const invs = await loadInvariantsFile(path.resolve(config.indexDir))
      const { violations, stats } = evaluateDependencyRules({ files: loaded.index.files, rules: invs.rules })
      const s = summarize({ violations, stats, rules: invs.rules })
      const lines = [
        'locira 检查',
        `- 规则：${s.ruleCount} 条（生效 ${s.activeRuleCount}，可硬拦 ${s.enforceableRuleCount}）`,
        `- 依赖边检查：${s.edgesChecked}｜违规：${s.violationCount}（error ${s.errorCount}）`,
      ]
      if (!invs.exists) lines.push('- 提示：本仓没有 .locira/invariants.json，可先起草规则')
      for (const v of violations.slice(0, 10)) lines.push(`  · [${v.severity}] ${v.ruleId}: ${v.from} → ${v.to}`)
      if (violations.length > 10) lines.push(`  … 另有 ${violations.length - 10} 条`)
      return { kind: 'success', text: lines.join('\n') }
    }
    case 'refresh':
      return { kind: 'success', text: '还没实现（M1）：/locira 刷新' }
    case 'config':
      return { kind: 'success', text: [
        'locira 配置（可在设置页或 locira/config.json 修改）',
        `- 启用: ${config.enabled}`,
        `- 注入模式: ${config.assist}`,
        `- 自动刷新: ${config.autoRefresh}`,
        `- 拦截: ${config.guard.enabled}（${config.guard.mode}）`,
      ].join('\n') }
    case 'unknown':
      return { kind: 'success', text: '未知子命令。可用：/locira 看｜影响｜检查｜刷新｜状态｜设置｜帮助' }
    default:
      return { kind: 'success', text: [
        'locira —— 仓库记忆',
        '用法：',
        '  /locira 找 <问题>      检索（也可以直接说"检查一下仓库记忆"）',
        '  /locira 看 <模块>       查看模块记录（M1）',
        '  /locira 影响 <路径>     影响分析（M2）',
        '  /locira 检查            校验索引与约束（M1）',
        '  /locira 刷新            增量刷新（M1）',
        '  /locira 状态            索引与缓存状态',
        '  /locira 设置            查看配置',
      ].join('\n') }
  }
}
