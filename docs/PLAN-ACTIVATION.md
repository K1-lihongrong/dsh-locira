# 下一步开发计划：会话启动 / 上下文压缩后主动调用 Locira（v0.42.0）

> 状态：**已确认、未开始开发**（2026-12-14 记录）。目标版本 **v0.42.0**。
> 本文件是这一项的唯一计划来源；实现时按这里的决策与验收执行。

## 1. 为什么做（证据）

按 DSH 会话日志（`~/.dsh/sessions`，解压后统计嵌套工具分发）核对的真实使用量：

| 范围 | 会话数 | 工具调用总数 | locira_* 调用 | 占比 |
|---|---:|---:|---:|---:|
| 本工作区 | 38 | 6,492 | 4 | **0.06%** |
| 插件仓库（含开发/测试） | 46 | 3,840 | 168 | 4.4% |

同一批会话里 `read` 1,423 次、`pwsh` 2,082 次、`edit` 838 次、`grep` 352 次。结论：**不是模型“不愿用”，而是没有在它需要的那一刻把工具递到手上**；只靠 L1 提示词不够，必须做成「静态契约 + 运行时状态机 + 可测指标」三层。

## 2. 契约与指标

**契约**：会话中第一条非 Locira 工具调用之前，必须调用一次 `locira_find`（索引可用时）；索引不可用时调用 `locira_status`。每次上下文压缩后的第一条工具调用前，同样重新定位一次。只要求一次，预算约 300–500 token。

| 指标 | 定义 | 现状基线 | 目标 |
|---|---|---|---|
| M1 启动达标率 | 有索引会话中，首工具前有 locira 调用的比例 | 3/38 ≈ 8% | ≥90% |
| M2 压缩后达标率 | 发生压缩的会话中，压缩后首工具前重新调用的比例 | 未测（≈0） | 方案 A 下 ≥90%；方案 C 下如实标注为尽力而为 |
| M3 调用产出率 | find 后 3 步内是否 read 了候选文件或编辑命中候选 | 未知，需埋点 | 先观测，不设硬指标 |
| M4 噪声预算 | 每会话注入卡片 ≤3 张、每张 ≤2 行 | — | 不超预算 |
| M5 额外成本 | 卡片约 80 token + find 约 300–500 token + 首次索引加载约 1s | — | 会话额外上下文 ≤0.3% |

## 3. 已确认决策（用户 2026-12-14 确认“都按你的想法来”）

1. **默认 soft**（只注入卡片），hard（拦截）作为可选项，默认关闭。
2. **接受方案 C 的概率性兜底**：压缩事件若无法精确检测，M2 是尽力而为，不承诺 100%，文档与指标要如实说明。
3. **启动卡让模型自己组织查询词**（从任务核心名词），不做“插件代猜查询并自动执行”。
4. **hard 模式只拦 `edit`/`write`**，不拦其他工具；且允许有限次提醒后放行，避免死锁。

非目标：不自动代跑 find（Plan B，仅当 soft 上线后 M1 仍低再评估）；不强制每次工具调用前都查；不改检索/图逻辑。

## 4. 方案（三层）

### 4.1 L1 静态契约（系统提示，压缩后仍在）

- 改写 `C1_TEXT`：写死两条规则（启动一次、压缩后一次）+ 何时用/何时不用 + 例子；强调“第一条工具调用前”。
- 工具描述（`locira_find` / `locira_status`）增加 STARTUP 说明与触发词（“不知道从哪下手 / 影响面 / 约束”）。
- `skills/locira/SKILL.md` 与 `.dsh/skills/locira/SKILL.md` 同步；两份必须字节一致（测试约束）。

### 4.2 L2 运行时状态机

每会话状态：`{ phase: 'start' | 'compacted', called: boolean, lastFindStep, cards }`。全部复用现有 `makeContextMessage` 通道（[create.js](../src/runtime/create.js) 第 184 行附近）。

| 时机 | 行为 |
|---|---|
| `agent/pre-step`（`step === 1` 且 `called === false`） | 注入启动卡；最多补发 1 次（如第 3 步仍未调用），之后不再提醒 |
| `tools/post-execute` | `exec.name` 以 `locira_` 开头 → `called = true`，记录 token/耗时 |
| 压缩结束（事件可用时） | `phase = 'compacted'`、`called = false`；下一次 pre-step 注入压缩卡 |
| `tools/pre-execute`（hard 模式） | epoch 内拦截第一个 `edit`/`write`，返回“先定位”的反馈；允许 N 次提醒后放行（N 可配，默认 2） |
| 会话恢复 | 从投影 usage 重建 `called`，已调用过则不重复要求 |
| 禁用 / 无索引 / 未初始化 | 不注入（沿用现有一致性判断） |

启动卡（≤2 行，模型可见全文，UI 折叠成 notice）：

```text
[locira] 启动定位：本会话还没用过 Locira。先用 locira_find 把任务里的核心名词提交一次（清单约 1KB），再决定读哪些文件。
```

压缩卡：

```text
[locira] 上下文已压缩：之前的定位结果可能已丢。先重新 locira_find 一次本任务的核心名词，再继续改代码。
```

配置项（`src/config.js`）：`activation: 'soft' | 'hard' | 'off'`（默认 `soft`）、`activation.maxReminders`、`activation.afterCompaction`。仓库级配置沿用现有 `locira/config.json` 机制，可单独覆盖。

### 4.3 压缩检测：先探针，再三档回退

DSH 会话日志有 `compaction/start | summary | end | prune` 事件，但**插件能否通过 `ctx.on` 订阅到尚未验证**（宿主封装在 app.asar 里）。开发第一步先做 0.5 小时探针：临时监听候选事件并跑一次真实压缩，同时确认 `agent/pre-step` 的 payload 是否含消息列表/步数。

| 档位 | 条件 | 做法 | M2 口径 |
|---|---|---|---|
| A（首选） | 有明确压缩结束事件 | 精确重置 epoch 并注入压缩卡 | 可做实，目标 ≥90% |
| B | payload 能看到消息数/摘要标记 | 检测“历史骤缩/摘要标记”作为压缩信号 | 可做实（略粗） |
| C（保底） | 都不可用 | 每 20 步且距上次 Locira 调用 >10 步，注入一次“若已压缩则重新定位”轻提醒（每会话 ≤2 次）；同时依赖 L1 系统提示 | 概率性，如实标注 |

### 4.4 L3 度量

- 投影 `usage` 扩展：`startupCalls`、`compactionCalls`、`cardsInjected`、`findTokens`。
- 面板（`src/client.js`）加一行“启动定位 ✓/— · 压缩后 ✓/—”。
- 新增 `scripts/usage-audit.mjs`：按会话日志统计 M1–M5（复用本计划核数时用的 zstd 解压 + `tool/ptc-dispatch` 统计口径）。
- 上线前后用同一口径对比；观察 7 天，按结果调文案/阈值。

## 5. 实施计划（约 3 天 + 7 天观察）

| 阶段 | 任务 | 产出 |
|---|---|---|
| Day 1 上午 | 压缩事件探针（0.5h）；确认 pre-step payload 字段 | 探针结论写入本文件或 PR |
| Day 1 | L2 状态机 + 启动卡（soft）+ 单测（首步注入、调用后不再注入、无索引不注入、恢复会话不重复） | 启动链路可测 |
| Day 2 | 压缩层（按探针档位 A/B/C）+ 投影/面板指标 + `usage-audit.mjs` | 压缩链路 + 度量 |
| Day 2 尾 | hard 模式（opt-in，只拦 edit/write，有限次放行）+ 配置/文档/SKILL | hard 可选 |
| Day 3 | 全量测试 + mock e2e（含启动卡断言）+ 文档（BOUNDARIES、CONFIG-zh、README、CHANGELOG）+ 发布 v0.42.0 | 上线 |
| Day 4–10 | 按 `usage-audit.mjs` 观察 M1–M5；必要时微调文案与阈值 | 周报数据 |

涉及文件：`src/runtime/create.js`（状态机/注入）、`src/config.js`（activation 配置）、`src/client.js`（面板指标）、`test/*`（新断言 + capabilities/docs-sync）、`scripts/usage-audit.mjs`、`skills/locira/SKILL.md`、`.dsh/skills/locira/SKILL.md`、`docs/BOUNDARIES.md`、`docs/CONFIG-zh.md`、`docs/QUICKSTART.md`、`README.md`、`CHANGELOG.md`。

## 6. 验收标准（DoD）

1. 有索引的 fresh 会话：首工具前出现启动卡，且调用一次 locira 工具后不再出现（单测 + mock e2e 断言）。
2. 压缩后（按探针落地的档位）：下一次 pre-step 出现重新定位卡；方案 C 下在文档中明确标注为尽力而为。
3. 恢复会话 / 禁用 / 无索引：不注入，不重复要求。
4. 每会话卡片 ≤3 张；启动卡与现有“一次性引导”合并，不重复说同一件事。
5. `node --test` 全绿（新增状态机/压缩/配置断言）；`npm run check`、`git diff --check`、mock e2e 通过。
6. 文档同步：BOUNDARIES 版本号、CHANGELOG 条目、CONFIG-zh 配置说明、SKILL 两份字节一致。
7. `usage-audit.mjs` 能从会话日志算出 M1–M5；上线后一周用同一口径给出对比（基线：38 会话 / 0.06%）。
8. 无回归：检索命中与索引时间不明显变差（参考 RETRIEVAL-BENCH / GRAPH-PARITY §7）。

## 7. 风险与回退

- **形式主义调用**（调了但没用）：M3 产出率监控；若 find 后 3 步内既不 read 候选也不命中编辑，评估把卡片改成“直接给第 1 名候选文件+行号”。
- **噪声**：每会话 ≤3 张卡；与现有一次性引导合并；hard 默认关闭。
- **延迟**：首次 `locira_find` 约 1s（索引加载），之后进程内缓存；不强制每次工具调用。
- **压缩不可检测**：走方案 C，并在文档/指标中如实标注，不宣称 100%。
- **Plan B（仅当 soft 上线后 M1 仍低）**：插件在启动时用首条用户消息代跑一次 `locira_find` 并把结果作为卡片注入（100% 触发，但查询可能猜错）；需单独评审后再做。

## 8. 明确不做

- 不无条件在每次工具调用前强制 Locira；
- 不自动代猜查询并代跑（Plan B 仅作为失败后的备选）；
- 不改检索打分/依赖图（v0.41 已收口，另有 RETRIEVAL-BENCH 记录剩余差距）；
- 不引入新的外部依赖或网络调用。
