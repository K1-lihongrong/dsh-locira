# 已知边界（v0.30.0）

> 这份文档存在的目的：不让"测试全绿"被误读成"什么都能做"。
> 每条都写清「边界是什么、为什么、怎么解除」。

## A. 未验证（环境阻塞，不是代码问题）

| # | 边界 | 现状 | 解除方式 |
|---|---|---|---|
| A1 | **真实 provider 的缓存命中未验证** | ✅ 宿主契约已验：`npm run e2e:mock`（本地 mock LLM）在真宿主跑通多步会话——C1 只出现一次、system 消息仅 1 条、工具调用成功、注入只追加。**仍缺**：真实 provider 的 KV 缓存命中率（需要 `DEEPSEEK_API_KEY`） | 设 `DEEPSEEK_API_KEY` 后 `npm run e2e` |
| A2 | **forge PR 投递未接线** | `locira pr-comment` 生成器已测。`ctx.forge` 提供 `submitReview(ref, request)` / `writeReview(ref, write)`（可发 review 评论）；缺的两块：① 当前变更请求 `ChangeRequestRef` 的来源（需 `dsh-experimental-forge-session` 的会话绑定）② GitHub provider 凭据 | 接入 provider + 拿到 PR ref 后，把 `formatPrComment` 的输出作为 review body 提交 |
| A3 | **真实任务中断续跑试点未做** | 交接 pilot 因三臂互相越界读取而无效（见实验记录）；一页 progress 的"省多少 token"没有真实数据 | 在真实任务中断点写 `progress.md`，换会话继续并记录 |

## B. 能力边界（设计如此）

| # | 边界 | 说明 |
|---|---|---|
| B1 | C5 guard 只做 import 文本启发式 | 只看 edit 的 `new_string` 里出现的 import；不重算全图、不做语义分析；**fail-open**（不确定就放行）；默认关。**真宿主已验证**：deny 拦截、warn 放行并提醒（mock e2e） |
| B2 | Rust 索引是声明级 | `impl` 的 trait 归属、`#[derive(...)]` 列表、`#[tauri::command]`、`generate_handler![]`、`extern "C"` 块、宏体分支**不索引**；`crate::` 解析用"最近 src 目录"启发式 |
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
| C3 | 索引体积 | 18,866 文件全量 32MB；**只提交 files+modules+meta = 15.1% of source tokens**；小仓库因 per-file 固定开销比例更高（实测 37–59%） |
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
- 测试数字：90 项（`node --test`）；CLI 19 个子命令。
