/** Locira 的宿主入口：只做宿主依赖注入与 Config 声明，逻辑在 runtime/create.js。 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { createRuntime } from './runtime/create.js'
import { DEFAULTS } from './config.js'

export const Config = z.object({
  enabled: z.boolean().default(DEFAULTS.enabled).description('启用 Locira（关闭后不注入、不注册工具）'),
  assist: z.string().default(DEFAULTS.assist).description('注入模式：tool 静默工具型 / inline-b1 每对话一次 / inline-b2 工作集变化时'),
  autoRefresh: z.string().default(DEFAULTS.autoRefresh).description('自动刷新：预留（当前不自动写盘）；刷新请用面板或 /locira 刷新'),
  inject: z.object({
    nudgeOncePerSession: z.boolean().default(DEFAULTS.inject.nudgeOncePerSession).description('每会话一次引导'),
    stepBudgetTokens: z.number().default(DEFAULTS.inject.stepBudgetTokens).description('每步注入预算（token）'),
  }).description('注入'),
  guard: z.object({
    enabled: z.boolean().default(DEFAULTS.guard.enabled).description('拦截违规写入（仅 approved + E 级）'),
    mode: z.string().default(DEFAULTS.guard.mode).description('拦截方式：warn / block / deny'),
  }).description('约束执行'),
  commit: z.object({
    symbols: z.boolean().default(DEFAULTS.commit.symbols).description('提交派生符号表（默认不提交，省体积）'),
  }).description('提交'),
  telemetry: z.boolean().default(DEFAULTS.telemetry).description('本机遥测（.locira/local/events.jsonl）'),
  budget: z.object({
    listTokens: z.number().default(DEFAULTS.budget.listTokens).description('清单预算（token）'),
    sliceLines: z.number().default(DEFAULTS.budget.sliceLines).description('片段行数上限'),
  }).description('预算'),
  indexDir: z.string().default(DEFAULTS.indexDir).description('索引目录（相对仓库根）'),
}).description('Locira 仓库记忆')

const runtime = createRuntime({ defineTool, createUserMessage })

export const name = runtime.name
export const inject = runtime.inject
export const apply = (ctx, config) => runtime.apply(ctx, config)
