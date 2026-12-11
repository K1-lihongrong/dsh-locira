# 配置中文对照

`locira/config.json`（仓库级、进 Git）使用英文键（机器可读）；本表是中文对照。
`/locira 设置` 与设置页表单使用中文标签；命令也接受中文键。

| 键 | 中文 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `enabled` | 启用 | 开关 | true | 关掉 = 零注入、零工具 |
| `assist` | 注入模式 | 下拉 | `tool` | `tool` 静默工具型 / `inline-b1` 每 turn 一次 / `inline-b2` 工作集变化时 |
| `autoRefresh` | 自动刷新 | 下拉 | `manual` | **预留：当前不自动写盘**；刷新用面板「立即刷新」或 `/locira 刷新`（`on-post-write` / `off` / `manual` 保留给后续实现） |
| `inject.nudgeOncePerSession` | 每会话一次引导 | 开关 | true | 整个会话最多一条引导；注入为可折叠的「上下文注入」行（不是用户气泡）；设为 false 则一条都不发 |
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
  "autoRefresh": "manual",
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

## 仓库配置（locira/config.json）

进 Git、团队共享；用命令改：`locira config set <键> <值>`。

| 键 | 中文 | 取值 | 现状 |
|---|---|---|---|
| `mode` | 读写模式 | `write` / `read-only` | CLI 全部写命令遵守；**只读时仍允许把 mode 改回 write**（逃生口） |
| `indexDir` | 索引目录 | 相对路径 | CLI 默认索引目录 |
| `assist` | 注入模式 | `tool` / `inline-b1` / `inline-b2` | `locira sim --assist` 使用；插件目前只认宿主 Config |
| `guard.enabled` / `guard.mode` | 规则守护 | `true/false`、`warn/block/deny` | **插件优先读仓库配置**（其次宿主配置）；默认 false = 规则不参与预检 |

### 规则守护开关（默认关，一键开启）

规则守护是 opt-in：默认 `guard.enabled=false`，规则文件保留但不拦任何编辑。开启方式（都会写 `locira/config.json`，团队共享、可审计）：

- 面板「详情」里的 **启用规则守护** 按钮（`/locira 开启规则`，零模型调用）；
- 输入框命令：`/locira 开启规则`（warn）/ `/locira 硬拦规则`（deny）/ `/locira 关闭规则`；
- 终端：`locira config set guard.enabled true`。

```powershell
locira config                                  # 查看生效配置 + 取值来源
locira config get mode
locira config set mode read-only
locira config set indexDir .locira
locira config set mode write                   # 只读模式下的逃生口
```
