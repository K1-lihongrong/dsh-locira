# Locira 项目复盘与停止说明

> 日期：2026-12-14 ｜ 对象：`dsh-Locira` v0.41.0 ｜ 结论：**停止维护，不再发布新版本。**

## 1. 一句话结论

Locira 试图同时做四件事：仓库地图、低成本代码定位、影响面分析、约束与交接记忆。代码和证据表明，它把主要工程量投在了可从源码重建的商品化层（索引、符号、模块概览、图），而没有把唯一不可重建的层（约束、决策、审批证据）做成可靠产品。继续维护的边际收益为负。

## 2. 目标如何漂移

| 阶段 | 目标 | 结果 |
|---|---|---|
| v1 | 合并代码依赖图与架构契约，让 Agent“读一遍就懂系统” | 被项目自己的调研否定：Agent 能重读源码时，概览类上下文收益接近零甚至为负 |
| v2 | 把代码推不出的约束做成可执行、可校验、可 diff 的资产，在编辑点约束 Agent | 方向最接近正确，但没有落成可靠实现 |
| v3 / README | 渐进式仓库记忆：自然语言找文件 → 最小读取 → 可选约束；外加一页交接 | 实际交付的是词法索引 + 可选 import 规则；交接页是 write-only |
| 代码实际 | 静态文件/符号索引、依赖图、V0/V1 概览注入、CLI/Web chip | 主功能是 grep 的弱替代品；约束层默认关闭且存在多处断链 |

## 3. 关键发现

### 3.1 检索：中文失效，且没有证明比 grep 更好

- `src/engine/search.js` 的 `splitWords()` 只按 `[^A-Za-z0-9]+` 切词，中文查询全部被丢弃。实测 `登录超时在哪实现`、`仓库索引怎么构建`、`检索`、`规则守护` 的 `terms=[]`、命中 0；而 `skills/locira/SKILL.md` 的第一个示例就是中文自然语言查询。
- 项目自己的回归基准（`docs/RETRIEVAL-BENCH.md`）：v0.41 `find` 6/20，v0 工具 7/20；repo2 4/20，grep 5/20。
- `2–7% of grep` 的成本数字来自脚本化 harness：A 组是固定 grep+读大窗口，C 组是 `find + slice`，答案命中只是 `answer_key` 字符串出现；配对成本只覆盖双方都命中的 2 题；交付插件甚至没有 `slice` 工具。
- 精确标识符查询应直接 grep；语义错位查询词法索引无力（S 类 0/7）；多跳需要可靠 AST。纯词法 BM25 被夹在中间。

### 3.2 索引经济学不成立

- `loadIndex()` 会把 `files.jsonl` + `symbols.jsonl` 整份读入内存。21,278 文件索引实测约 3.06s、heap 246MB、RSS 337MB；默认 `tool` 模式的 L1 pre-step 仍会调用 `ensure()` 全量加载。
- 本地增量刷新依赖 `local/entries.jsonl`，整份重写 manifest/ledger；并发 `buildIndex` 使用模块级全局变量，实测两个并发构建互相串写：A 的汇总变成 B 的 5 个文件，A 根本没有 `files.jsonl`。
- `probeIndexSync()` 和 `locira_status` 不检查源码与索引是否一致；仓库自己的 `.locira` 索引 commit 为 `51998fc`，当前 HEAD 为 `225e465`，却仍被当作“已索引”。

### 3.3 21k dogfood 与体积口径

- 研究目录 `.locira/meta.json` 的 `repo` 是 `单工作目录的长任务编排的研究`，`fileCount=21278`；按路径聚合其中 18,913 行在 `实验/deepseek-harness` 下、1,882 行在 `实验/language-matrix` 下。它不是 Locira 自己的仓库；dsh-Locira 仓库当前索引只有 105 个文件。
- `.locira/` 实际约 101.7MB：files 20.79 + symbols 29.15 + local/entries 36.11 + ledger 7.43 + graph 5.61 + manifest 2.44 + meta 0.18。源码 `repoSourceBytes` 约 166MB。README 的 15.1% 只数了 files+modules+meta（22.4MB），把运行必需的 symbols 和全部本机产物排除在分母外。

### 3.4 图谱与调用边：指标被重复计数

- `src/engine/impact.js` 中默认强连接调用边要求 `adj.has(target)`，而 `adj` 就是已经进入 `forward` 的 import 邻接；因此强连接调用边永远只是重复边，`edges++` 和 `stats.callEdges++` 仍会累加。
- 本仓索引实测：唯一边 99，`stats.callEdges=151`，`edgeTypes` 只有 99 条 import，call 为 0。
- 21k 研究目录的 `graph.json`：实际唯一边 35,037（import 33,133 / call 1,894 / same_type 10），统计却写 `callEdges 12,534`、`callTyped 11,774`。被宣传的“11,774 条调用边”是命中次数，不是唯一边。
- 调用名从原始文本正则提取，不剥注释和字符串，每文件硬截断 80 个；类型感知调用不要求方法存在；图缓存 digest 不含 `descriptorVersion`/`packages`。

### 3.5 语言覆盖是符号 smoke test，不是语义通用

- 23 个描述符里只有 Rust 定义 `resolve`；C/C++、Java、Python 等大量绝对 import/include 被当外部依赖，内部图不成立。
- JS/TS 描述符不提取 class/object 方法；产品自己的 `src/client.js`（507 行 Web 客户端）在索引里声明数为 0。
- 语言矩阵 80/80 的做法是把精确符号名作为查询，检查 top-3 是否包含 GT 文件；它验证描述符能抓到符号，不验证自然语言检索、影响面或约束。

### 3.6 约束与守卫：唯一有价值的方向没有做成产品

- 默认 `guard.enabled=false`；Agent 提议的规则只写 draft，批准后默认 `severity` 仍为 `warn`，CI `check --gate` 只在 errorCount>0 时失败。
- `createRule()` 保存 `evidence`，但 `validateRule()` 不返回该字段；第一次重载后 evidence 丢失，`listRules()` 也不返回它，审批人看不到证据。
- `approveRule()` 自动把 `conf: I/U` 升为 `E`，使“approved+E 才能硬拦”的置信度维度名存实亡。
- “只能由人批准”仅靠工具面不提供 approve；有 shell 的 Agent 可直接运行 CLI，`verified_by` 是自填字符串或 OS 用户名，不是权限边界。
- `state.session`（含 `injected`、`tokens`、`pendingGuard`、`pendingDerived`、`genWarned`、`baselines`）是进程级单例：实测 session A 的 V1 会抑制 session B；Agent A 的违规会让 Agent B 的合法 edit 返回 `kind: block`。
- `write` 新建文件在 `fs/edit-intent` 里会生成 `pendingGuard`，但 post-execute 只在 `exec.name === 'edit'` 时消费；自定义 `indexDir` 时 `path.relative(path.dirname(loaded.dir), abs)` 得到错误相对路径。

### 3.7 交接与记忆：write-only

- `decisions.md` 只在 `progress.md` 渲染时被原样嵌入；运行时从不解析、不注入、不参与 `find/status`。
- `progress.md` 不被插件读取；`recentChanges()` 把所有 `rev>1` 的文件按路径字典序取前 10，不是最近变更。
- DSH 已有 goal/todo/team/session projections；重新生成一份 progress 是重复造轮子。研究自己指出唯一缺口是“不可重建的决策台账 + 注入”，而 Locira 没有实现它。

### 3.8 为什么“全绿测试”不能救它

- 175/175 单测通过；但它们主要验证确定性纯函数和自建 fake harness。`cache.test.js` 的 10 步稳定性只是反复对同一个常量 `C1_TEXT` 取哈希；缓存仿真验证的是自己 fake ctx 里的冻结数组。
- `scripts/mock-llm-server.mjs` 是硬编码：第一次永远调用 `locira_find`，第二次永远返回固定句子；它验证线缆，不验证 Agent 是否愿用、是否变好。
- `scripts/e2e-real.mjs` 的 prompt 只是依次读 5 个文件并总结，不触发任何 Locira 工具；每臂单次运行，总 prompt token +5.0%，96.62%→96.78% 的差在噪声内，却被列为“缓存零破坏已验证”。
- 语言矩阵是精确符号探针；检索基准是小样本脚本；没有真实任务对照，没有 alpha-log。
- 文档漂移守卫只检查工具名/环境变量/版本号/BOUNDARIES 头部；无法发现含义错误。其他漂移实例：`.gitignore` 忽略整个 `.locira/`，README 却写“可读资产进 Git”；`BOUNDARIES.md` 同一段既说“含返回类型推断”又说“仍不覆盖返回类型推断”；`telemetry` 配置从未写 `events.jsonl`；`budget.sliceLines` 从未被消费；`ADOPTION.md` 说 `locira check` 报 stale，但输出没有该字段。

## 4. 为什么不继续

1. 代码定位是商品化层：grep、LSP、IDE、宿主工具和专门的代码图产品都更强；Locira 自己的证据最多是“更便宜”，且只在窄的英文关键词查询上成立。
2. 真正有差异化的方向是不可重建的约束/决策，但那需要换一个产品：小数据模型、真实权限与审批、可靠求值、编辑点注入、真实任务评测。这不是继续修 Locira 的索引能得到的。
3. 继续修补（中文、隔离、懒加载、并发）只会让一个价值未验证的原型更工程化，不会让它变得值得存在。

## 5. 保留的资产

- 设计与边界：`docs/DESIGN-v3.md`、`docs/BOUNDARIES.md`、`docs/GRAPH-PARITY.md`、`CHANGELOG.md`。
- 可复用的工程经验：DSH 插件/投影/注入契约、prefix cache 的静态 C1 与 append-only 原则、账本 rev/fold 的不变量证明、增量 manifest/schema 失效思路。
- 反面教材（同样有价值）：全局 session 状态、模块级 builder 全局、重复计数的图指标、自证式测试、精确符号探针冒充自然语言评测、自动晋升置信度。
- 研究材料在仓库外：AOCI-CODE、Graphify、DSH 环境、记忆方案调研与六轮实验记录。

## 6. 如果未来重启，最小可行假设

不要从索引开始。先找一个真实用户和一个真实任务，验证：

> 在会话启动与编辑文件前，按路径 scope 注入一小段“代码里读不出的约束/决策”，能否减少重复提问、减少违规或减少返工？

最小实现只包含：决策/规则账本（append-only、带证据、scope、status、审批人、supersedes）、一个可靠的求值器（优先复用现有 linter/AST/LSP/CI）、一个按 session 隔离的注入与守卫钩子。不要模块概览、不要 23 语言、不要图、不要 progress.md。两周内达不到预先写死的指标就停止。
