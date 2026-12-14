# dsh-Locira

> **状态：已停止维护 / 归档研究原型（2026-12-14）**
>
> 本项目不再开发，也不再发布新版本。**不推荐安装，不应用于生产环境。**
> 它是一次关于“编码 Agent 的仓库上下文、代码检索与约束记忆”的探索。为什么停止，见 [POSTMORTEM.md](./POSTMORTEM.md)。

## 它曾经想做什么

给 DeepSeek Harness 的编码 Agent 提供“渐进式仓库记忆”：低成本定位 → 最小读取 → 可选约束执行。最终目标是把可读的仓库资产、分层检索接口和架构约束放进同一个插件。

## 为什么停止

1. **主战场是商品化的。** 代码地图可以从源码重建；Agent 本来就能 read/grep，宿主与 IDE 也有 LSP。把检索做成一门独立生意，必须稳定地比 grep 更准或更省，但项目自己的基准没有证明这一点。
2. **唯一有护城河的方向没有做成。** 代码里读不出来的约束、决策与审批证据，是研究得出的真缺口；但守卫默认关闭、`evidence` 在重载时丢失、审批自动把 `I/U` 升为 `E`、多会话状态相互污染，CI 与编辑期语义也不一致。
3. **没有真实使用证据。** 仓库中没有 `docs/alpha-log.jsonl`，也没有 `.locira/local/events.jsonl`；真实 provider 的 A/B 脚本只读 5 个小文件、没有调用任何 Locira 工具。175 个测试全绿，主要验证的是自洽，不是产品收益。
4. **继续投入的边际收益为负。** 每增加一个版本，就增加索引、图谱、语言描述符、客户端和文档的维护成本，而价值假设没有被验证。

## 审计结论摘要

| 项目 | 实测 / 核查结果 |
|---|---|
| 中文自然语言检索 | `splitWords()` 只保留 ASCII 字母数字；`登录超时在哪实现`、`仓库索引怎么构建`、`检索`、`规则守护` 均解析为 `terms=[]`、命中 0 |
| 检索效果 | v0.41 在项目自己的 20 题回归中 6/20，v0 工具 7/20；repo2 为 4/20，弱于 grep 的 5/20；所谓 2–7% 成本来自脚本化 harness，且交付物没有实验中的 slice 工具 |
| 索引加载成本 | 21,278 文件索引：`loadIndex()` 约 3.06s、heap 246MB、RSS 337MB；默认 `tool` 模式的第一次 pre-step 就会全量加载 |
| Dogfood 数字 | 21k “本仓”索引实际是研究目录：21,278 行中 18,913 行在 `实验/deepseek-harness` 下；Locira 仓库自身为 105 个索引文件，且本地索引落后于 HEAD |
| 索引体积 | 研究目录 `.locira/` 共约 101.7MB（源码 `repoSourceBytes` 约 166MB）；README 的 15.1% 只统计了 files+modules+meta，未计 symbols、entries、ledger、graph |
| 调用边统计 | 本仓索引实测 99 条唯一边，`stats.callEdges=151`；强连接调用边按定义只能连到已 import 的目标，不增加文件级新边；dogfood 图实际 call-only 边 1,894，而统计写成 `callEdges 12,534 + callTyped 11,774` |
| 多会话 / 并发 | `state.session` 和 `pendingGuard` 为进程级单例：实测 session A 注入会抑制 session B；Agent A 的违规会让 Agent B 的合法编辑返回 `block`；并发 `buildIndex` 实测 A 的产物消失、结果被写到 B |
| 约束规则 | `validateRule()` 不保留 `evidence`；`approveRule()` 自动将 `conf` 升为 `E`；默认守护关闭；`write` 新建文件的 `pendingGuard` 在 post-execute 未被消费；自定义 `indexDir` 时守卫相对路径计算错误 |
| 交接 / 记忆 | `decisions.md` 只被 `progress.md` 嵌入，运行时不解析、不注入；`progress.md` 不被插件读取；其“最近变更”按路径字典序取前 10，不是最近 |
| 语言覆盖 | 语言矩阵 80/80 是精确符号名探针，不是自然语言检索；23 个描述符中只有 Rust 有专用 `resolve`；JS/TS 描述符不提取 class/object 方法，`src/client.js` 声明数为 0 |

完整证据与复盘见 [POSTMORTEM.md](./POSTMORTEM.md)。

## 保留什么

- `src/`、`test/`：作为研究原型保留，不再维护。
- `docs/DESIGN-v3.md`、`docs/BOUNDARIES.md`、`CHANGELOG.md`：记录设计演进与已承认的边界。
- `.locira/`：本地派生索引，默认不入 Git；不要把它当事实源。
- 研究材料（仓库外）：关于 AOCI-CODE、Graphify、DSH 环境与记忆方案的调研。

## 如果以后还要继续这个方向

不要再把“仓库索引/图谱”作为主产品。更合适的假设是：只做代码里读不出的约束与决策，在会话启动和编辑点按作用域小剂量注入，并用现有 AST/LSP/linter/CI 做可靠求值。先找真实用户和真实任务，再写代码。

## 许可

MIT，见 [LICENSE](./LICENSE)。
