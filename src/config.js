/**
 * 配置：默认值与归一化。纯函数，不依赖宿主。
 * 中文对照见 docs/CONFIG-zh.md。
 */

export const DEFAULTS = Object.freeze({
  enabled: true,
  assist: 'tool',
  autoRefresh: 'on-post-write',
  inject: Object.freeze({ nudgeOncePerSession: true, stepBudgetTokens: 900 }),
  guard: Object.freeze({ enabled: false, mode: 'warn' }),
  commit: Object.freeze({ symbols: false }),
  telemetry: true,
  budget: Object.freeze({ listTokens: 300, sliceLines: 120 }),
  indexDir: '.locira',
})

const ASSIST = new Set(['tool', 'inline-b1', 'inline-b2'])
const AUTO_REFRESH = new Set(['on-post-write', 'off', 'manual'])
const GUARD_MODE = new Set(['warn', 'block', 'deny'])

/** 把任意输入归一化为合法配置；非法值回退默认并记录 warnings。 */
export function normalizeConfig(raw) {
  const warnings = []
  const pick = (v, d, allowed, name) => {
    if (v === undefined) return d
    if (allowed && !allowed.has(v)) { warnings.push(`${name}: 非法值 ${JSON.stringify(v)}，回退 ${d}`); return d }
    return v
  }
  const bool = (v, d, name) => {
    if (v === undefined) return d
    if (typeof v !== 'boolean') { warnings.push(`${name}: 需要布尔值，回退 ${d}`); return d }
    return v
  }
  const num = (v, d, name, min) => {
    if (v === undefined) return d
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) { warnings.push(`${name}: 需要 >= ${min} 的数字，回退 ${d}`); return d }
    return v
  }
  const r = raw && typeof raw === 'object' ? raw : {}
  const inj = r.inject && typeof r.inject === 'object' ? r.inject : {}
  const guard = r.guard && typeof r.guard === 'object' ? r.guard : {}
  const commit = r.commit && typeof r.commit === 'object' ? r.commit : {}
  const budget = r.budget && typeof r.budget === 'object' ? r.budget : {}
  return {
    enabled: bool(r.enabled, DEFAULTS.enabled, 'enabled'),
    assist: pick(r.assist, DEFAULTS.assist, ASSIST, 'assist'),
    autoRefresh: pick(r.autoRefresh, DEFAULTS.autoRefresh, AUTO_REFRESH, 'autoRefresh'),
    inject: {
      nudgeOncePerSession: bool(inj.nudgeOncePerSession, DEFAULTS.inject.nudgeOncePerSession, 'inject.nudgeOncePerSession'),
      stepBudgetTokens: num(inj.stepBudgetTokens, DEFAULTS.inject.stepBudgetTokens, 'inject.stepBudgetTokens', 0),
    },
    guard: {
      enabled: bool(guard.enabled, DEFAULTS.guard.enabled, 'guard.enabled'),
      mode: pick(guard.mode, DEFAULTS.guard.mode, GUARD_MODE, 'guard.mode'),
    },
    commit: { symbols: bool(commit.symbols, DEFAULTS.commit.symbols, 'commit.symbols') },
    telemetry: bool(r.telemetry, DEFAULTS.telemetry, 'telemetry'),
    budget: {
      listTokens: num(budget.listTokens, DEFAULTS.budget.listTokens, 'budget.listTokens', 50),
      sliceLines: num(budget.sliceLines, DEFAULTS.budget.sliceLines, 'budget.sliceLines', 10),
    },
    indexDir: typeof r.indexDir === 'string' && r.indexDir.length > 0 ? r.indexDir : DEFAULTS.indexDir,
    warnings,
  }
}

const DEFAULTS_SUMMARY = Object.freeze({
  enabled: '启用',
  assist: '注入模式',
  autoRefresh: '自动刷新',
  'inject.nudgeOncePerSession': '每会话一次引导',
  'inject.stepBudgetTokens': '每步注入预算',
  'guard.enabled': '拦截违规写入',
  'guard.mode': '拦截方式',
  'commit.symbols': '提交符号表',
  telemetry: '本机遥测',
  'budget.listTokens': '清单预算',
  'budget.sliceLines': '片段行数',
  indexDir: '索引目录',
})

/** 中文标签（设置页/命令共用）。 */
export function configLabel(key) {
  return DEFAULTS_SUMMARY[key] || key
}
