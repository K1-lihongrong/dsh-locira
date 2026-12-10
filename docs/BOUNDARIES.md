# 已知边界（v0.36.0）

> 激活层（v0.36.0）：L2 chip 需重启 DSH 生效；会话首步前显示「检测中」；「一键初始化」通过 Agent 回合执行（会消耗一次模型调用），不是纯宿主 RPC；拿不到 sessions 服务时退化为复制命令（B5）。

> 这份文档存在的目的：不让"测试全绿"被误读成"什么都能做"。
> 每条都写清「边界是什么、为什么、怎么解除」。

## A. 未验证（环境阻塞，不是代码问题）

| # | 边界 | 现状 | 解除方式 |
|---|---|---|---|
| A1 | **真实 provider 缓存 A/B** | ✅ **已验证**（2026-12-10）：同 prompt 跑 baseline vs 装插件，稳态缓存命中率 96.62% → 96.78%，system 消息均 1 条；代价 +2k prompt token/会话（C1+工具 schema+引导，大部分被缓存抵消） | 仍建议在真实仓库做首周 alpha 观察 |
| A2 | **PR 评论投递** | ✅ **已验证**（2026-12-10）：用已登录的 gh 向 K1-lihongrong/dsh-locira PR #1 成功投递 417 字节评论（issuecomment-7586053512）；显式 --post 才发，默认 dry-run。DSH forge 层的 submitReview 仍未接线，当前用 gh CLI 作为通道 | 若要走 DSH forge，需 provider + PR ref（未做） |
| A3 | **真实任务中断续跑试点未做** | 交接 pilot 因三臂互相越界读取而无效（见实验记录）；一页 progress 的"省多少 token"没有真实数据 | 在真实任务中断点写 `progress.md`，换会话继续并记录 |

## B. 能力边界（设计如此）

| # | 边界 | 说明 |
|---|---|---|
| B1 | C5 guard 只看「新增文本里出现的 import」 | 0.31.0 起：抽取 = **描述符提取器 ∪ 通用正则**（并集，不丢召回）；路径解析与 `check`/`impact` 共用 `src/engine/importpath.js`，语言知识全部来自描述符 `resolve` 块。**仍然**：只看 edit 的 `new_string`，不重算全图、不做语义分析、不剥离注释/字符串，**fail-open**（不确定就放行），默认关。实测（dsh-multiver 77 个 `.rs`、322 个 (文件,说明符) 对）：能落到仓库内路径的说明符 91 → **158**（新增 67，丢失 0）；自身 `src/` 21 个 JS 文件 116 个说明符零变化。**真宿主已验证**：deny 拦截、warn 放行并提醒（mock e2e） |
| B2 | Rust 索引是声明级 | `impl` 的 trait 归属、`#[derive(...)]` 列表、`#[tauri::command]`、`generate_handler![]`、`extern "C"` 块、宏体分支**不索引**。`crate::` 解析 0.31.0 起由描述符 `resolve` + 索引里的 `Cargo.toml` marker 定位（**已废弃**"最近 src 目录"启发式：多 crate 仓库里它会把路径指错，而指错比指不到更糟）；找不到 marker 就不猜 |
| B3 | Vue 只索引 `<script>` | template 里的组件/事件/标签不索引 |
| B4 | 语义层默认关闭 | 端到端实验两次为负（6→4/20），只作为研究资产；开启也只允许影响清单召回，不得影响切片排序 |
| B5 | 不承诺"读懂系统" | 只做结构化事实（模块/符号/关系）与约束；概览叙事类收益已被论文否定 |
| B6 | 交叉语言能力 = 解析成熟度 | 8 语言探针 100%，但 Rust/Java/C# 有已知边界；新增语言 = 加描述符，不改引擎 |
| B7 | 跨仓库命中不稳定 | 成本稳定（6–7% of grep）；repo2 命中 4/20（弱于 grep 5/20）；归因于索引成熟度 × 仓库规模 × 语言错位，未完全分离 |

## C. 运维边界

| # | 边界 | 说明 |
|---|---|---|
| C1 | 增量刷新依赖本机 manifest | `.locira/local/manifest.json` 不提交；克隆后首次 `refresh` 自动全量 |
| C2 | 折叠不改有效状态 | `locira compact` 只动账本与 archive；`.locira/files.jsonl` / `context.md` / `progress.md` 的 digest 必须不变（有断言）。`show --history` 会跨归档展开（rev 1–3 来自 archive，rev 4 来自 ledger） |
| C3 | 索引体积与入库 | 18,866 文件全量 32MB；files+modules+meta = **15.1% of source tokens**（大仓实测）；小仓库因 per-file 固定开销比例更高（本仓 91 文件实测 **24.5%**，工具自身预算规则是 3%，故 `meta.budget.exceedsCap = true`）。**默认策略：索引是本机产物**（`locira init` 即重建），`.locira/` 默认不入库；原因是 `meta.json` 含本机绝对路径 `repoRoot`、`commit` 为构建时 HEAD、`ledger` 为本机追加状态——要入库需先做可移植化（见 HANDOFF 决策 #7 / §4.5） |
| C4 | eject 有备份 | `--yes` 才执行；先复制到 `.locira-backup-<时间>` 再删除；删除后索引可由 `init` 重建，但 **F/S 语义层不可自动重建**（需模型重写） |
| C5 | 插件不写宿主配置 | 卸载即净；禁用（`LOCIRA_DISABLED=1`）零注入、零工具 |

## C6 多会话/多仓库

| 项 | 说明 |
|---|---|
| 索引目录按会话解析 | 插件用 `ctx.workingDirectory.get(agent.session)` 取每个会话的 cwd，再拼 `indexDir`；多会话/多仓库互不串味；服务缺失时回退到进程 cwd |
| 索引缓存按目录隔离 | 每个目录独立缓存 index/modules/invariants 与 C4 基线；C3 的 V1 去重 key 含目录前缀 |
| 仓库配置被插件遵守 | 按 agent 的仓库根读 `locira/config.json`（mtime 缓存）：`indexDir`/`assist` 按仓库生效；`guard.enabled/mode` 也按仓库生效；宿主显式值仍作为默认 |

## D. 一致性说明

- 本文与 `DESIGN-v3.md` §11.2 的实现状态表、`ROADMAP.md`、`M0-STATUS.md` 应保持一致；改代码时同步更新。
- 测试数字：**115** 项（`node --test`，含 3 项文档漂移守卫 `test/docs-sync.test.js` 与 3 项会话统计守卫 `test/alpha-log.test.js`）；CLI 19 个子命令。
