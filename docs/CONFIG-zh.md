# 配置中文对照

`locira/config.json`（仓库级、进 Git）使用英文键（机器可读）；本表是中文对照。
`/locira 设置` 与设置页表单使用中文标签；命令也接受中文键。

| 键 | 中文 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `enabled` | 启用 | 开关 | true | 关掉 = 零注入、零工具 |
| `assist` | 注入模式 | 下拉 | `tool` | `tool` 静默工具型 / `inline-b1` 每 turn 一次 / `inline-b2` 工作集变化时 |
| `autoRefresh` | 自动刷新 | 下拉 | `on-post-write` | `on-post-write`（2s 去抖）/ `off` / `manual` |
| `inject.nudgeOncePerSession` | 每会话一次引导 | 开关 | true | 整个会话最多一条引导消息 |
| `inject.stepBudgetTokens` | 每步注入预算 | 数字 | 900 | 所有注入通道合计上限 |
| `guard.enabled` | 拦截违规写入 | 开关 | false | 开启后只拦 `approved` 且 `E` 级规则 |
| `guard.mode` | 拦截方式 | 下拉 | `warn` | `warn` / `block` / `deny` |
| `commit.symbols` | 提交符号表 | 开关 | false | 派生文件，默认不提交（省 7pp 体积） |
| `telemetry` | 本机遥测 | 开关 | true | 写 `.locira/local/events.jsonl`（gitignored） |
| `languages.extra` | 额外语言描述符 | 数组 | `[]` | 指向自定义 `*.json` 描述符 |
| `budget.listTokens` | 清单预算 | 数字 | 300 | 第一层候选清单上限 |

## 示例

```json
{
  "enabled": true,
  "assist": "tool",
  "autoRefresh": "on-post-write",
  "inject": { "nudgeOncePerSession": true, "stepBudgetTokens": 900 },
  "guard": { "enabled": false, "mode": "warn" },
  "commit": { "symbols": false },
  "telemetry": true,
  "budget": { "listTokens": 300 }
}
```

## 关掉它的三种方式

1. 设置页：插件设置 → Locira → 「启用」关；
2. 命令：`/locira 设置 启用 否`；
3. 环境变量：`LOCIRA_DISABLED=1`（临时、最高优先级）。
