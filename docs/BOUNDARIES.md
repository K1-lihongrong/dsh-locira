# 已知边界（v0.41.0）

> 检索（v0.41.0）：0.38 索引瘦身后 find 的检索层已修复（BM25 长度归一 + 词形还原 + 标题按 doc 计分）；同仓 20 题回归 6/20（v0 工具 7/20），见 docs/RETRIEVAL-BENCH.md。
> 依赖图（v0.41.0）：图默认按需构建（--with-graph 才在 init/refresh 建）；类型感知调用含返回类型推断（本仓 250 → 11,774 条）；包名/exports 解析 + 扩展回退 + 边置信度 + 调用边（默认强连接 + 类型感知；`--calls-all` 放宽）。内部 import 覆盖率：DSH **99.1%**、本工作区 **98.9%**、multiver 100%。调用边默认排除弱连接（抽样强 20/20、弱约 20% 可信）；图缓存 `.locira/graph.json`；tsconfig paths 别名；Lua/Bash/PowerShell 描述符；同名包跨目录同类类型互连。仍不覆盖：返回类型推断、框架接线、运行时 observed 边、~40 语言——详见 `docs/GRAPH-PARITY.md` §6。
>
> 索引格式（v0.38.0）：`files.jsonl` 不再内联声明，声明只在 `symbols.jsonl`（全部 14 万条，检索时按 path 合并）；文档类文件只留骨架。本仓实测 files 每文件 **623B**（目标 ≤1.5KB）、骨架 **393B**（目标 ≤400B），files+modules+meta 占源码 **8.2%**（改前 17.5%）。**面板只展示每文件成本与骨架成本，不再有任何比例型告警**；旧索引仍可读（缺 `symbols.jsonl` 时退回内联声明），跑一次 `/locira 刷新` 升级。
>
> 激活层（v0.37.0）：L2 chip 需重启 DSH 生效；面板只回答三问（能不能用 / 值不值得信 / 本会话帮上我了吗），静态指标收进「详情」；「初始化 / 立即刷新」直接走宿主命令 `session.command()`（**零模型调用**），旧宿主才降级为 prompt / 复制命令；会话中批准规则、或在终端刷新索引后，**当前会话立刻生效**（`ensureIndex` 按 mtime 失效，不依赖重启或注入模式）；`LOCIRA_DISABLED=1` 是真开关；面板的「本会话」计数由会话日志折叠（不依赖进程内存），重启/恢复后仍准确；插件注入的引导走 `source.kind='locira'`，在聊天里是一行可展开的「上下文注入」，不是用户气泡。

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
| C3 | 索引体积与入库 | **可执行口径**：`files.jsonl ≤1.5KB/文件`、骨架 `≤400B/文件`（v0.38 起；本仓 21,085 文件实测 **623B / 393B**）。**默认策略：索引是本机产物**（`locira init` 即重建），`.locira/` 默认不入库；`symbols.jsonl` 是本机派生（30MB 级，不提交），`local/entries.jsonl` 是本机增量缓存 |
| C4 | eject 有备份 | `--yes` 才执行；先复制到 `.locira-backup-<时间>` 再删除；删除后索引可由 `init` 重建，但 **F/S 语义层不可自动重建**（需模型重写） |
| C5 | 插件不写宿主配置 | 卸载即净；禁用（`LOCIRA_DISABLED=1`，v0.37.0 起真实生效）零注入、零工具 |
| C7 | 自动刷新仍是预留 | `autoRefresh` 配置项存在，但**当前不会自动写盘**（默认 `manual`）；索引保鲜靠面板「立即刷新」/ `/locira 刷新` / 终端 `locira refresh`。自动写盘需要后台 job + 显式授权，未实现 |
| C11 | 依赖图能力边界 | import 覆盖相对/包名/exports/tsconfig 别名；调用边默认**强连接**（调用方 import 目标）+ 类型消歧（注解/new/as + 返回类型推断），弱调用需 `--calls-all`；不覆盖框架接线、动态反射、运行时边、跨仓"同类型"以外的语义；语言覆盖 23 描述符。详见 `docs/GRAPH-PARITY.md` |
| C10 | 规则守护是 opt-in | 默认 `guard.enabled=false`（规则文件保留但不拦）。开启后只拦 `approved+E`；草稿永不拦。开关在面板按钮或 `/locira 开启规则｜硬拦规则｜关闭规则`（写仓库 `locira/config.json`，进 Git 团队共享）。草稿不会主动弹窗，Agent 只能提议，批准必须由人发 `/locira 批准 <id>`。派生护栏（生成物/索引产物）只提醒、不拦，也不需要批准 |
| C9 | 启动瞬间可能「尚未同步」 | 客户端投影基线由 Host 在打开会话时一次性给出；若插件注册晚一步，基线里没有 `locira` 键，要等下一次提交事件才会有推送。面板此时显示「尚未同步」并给「同步」按钮（`/locira 状态`，零模型调用）。恢复的旧会话已用 `cwd` 现场探测兜底，但这条注册竞态仍需一次事件才能自愈 |
| C8 | 刷新是同步写入 | `/locira 刷新` 在命令处理器里 await 增量构建（大仓可 20–30s），期间面板显示「刷新中…」；不并行、不后台化，避免与编辑竞争写 `.locira/` |

## C6 多会话/多仓库

| 项 | 说明 |
|---|---|
| 索引目录按会话解析 | 插件用 `ctx.workingDirectory.get(agent.session)` 取每个会话的 cwd，再拼 `indexDir`；多会话/多仓库互不串味；服务缺失时回退到进程 cwd |
| 索引缓存按目录隔离 | 每个目录独立缓存 index/modules/invariants 与 C4 基线；C3 的 V1 去重 key 含目录前缀 |
| 仓库配置被插件遵守 | 按 agent 的仓库根读 `locira/config.json`（mtime 缓存）：`indexDir`/`assist` 按仓库生效；`guard.enabled/mode` 也按仓库生效；宿主显式值仍作为默认 |

## D. 一致性说明

- 本文与 `DESIGN-v3.md` §11.2 的实现状态表、`ROADMAP.md`、`M0-STATUS.md` 应保持一致；改代码时同步更新。
- 测试：`node --test` 全绿（数量以运行输出为准，不再手写）；含文档漂移守卫 `test/docs-sync.test.js`、能力清单守卫 `test/capabilities.test.js` 与会话统计守卫 `test/alpha-log.test.js`；CLI 20 个子命令。
