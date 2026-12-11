# Locira 整体设计规划 v3（定稿草案）

> 2026-12-10 ｜ 取代 v2（`Locira 插件整体设计规划 v2（重审后）.md`），v2 保留作对照。
> 本文所有关键结论标注状态：**✅ 已实测** ｜ **🟡 已设计、未验证** ｜ **❓ 未决**。
> 证据来源：`实验/RESULTS.md`~`RESULTS-6.md`、`ROUND3-PREREG.md`、`LANGUAGE-PLAN.md`、`实验/language-matrix/MATRIX*.md`。

## 0. 一页结论

**Locira 是给编码 Agent 的「渐进式仓库记忆」**：用尽可能少的上下文，拿到当前这一步真正需要的仓库信息。它由三部分组成：**可读的仓库资产（进 Git）** + **分层的检索接口（清单 → 片段）** + **可选的约束执行（不变量）**。

**六轮实测后，能承诺与不能承诺的**：

| 能承诺（已验证） | 不能承诺（已证伪/未验证） |
|---|---|
| 定位成本是 grep 的 **2–7%**；失败也只花 **6–7%** | 命中率显著超过 grep（最好持平或 +1 题） |
| 第一层清单 ≈1KB 即可答出约 1/4 的问题 | 语义层提升端到端命中（两轮为负，已降级为可选） |
| 语言通用：8 语言探针 **hit@3 100%**，未知语言不崩 | 跨仓库命中率一致（repo2 只有 4/20，弱于 repo1） |
| 索引可只提交 15.1% of source tokens | 「让 Agent 读懂系统」（概览叙事已被论文否定） |
| 缓存可做到零破坏（设计 + 验收项，待插件验证） | 交接文档的实际收益（pilot 被污染，未验证） |

## 1. 目标与边界

### 1.1 三个场景（①②优先，③一页纸）

| # | 场景 | 交付 | 状态 |
|---|---|---|---|
| ① | **找路**：自然语言 → 文件 + 行区间 + 理由 | 清单（符号 + 文件:行 + why） | ✅ 接口与成本已验证 |
| ② | **读法**：最小读取集 + 精确片段 | 按排序切 top-1 | ✅ N=1 是拐点 |
| ③ | **交接**：跨会话知道做到哪 | 一页 `progress`（≤1.5k token，投影 + 半事实源） | 🟡 机制安全，价值未验证 |

### 1.2 不做什么（反目标，实测支撑）

| 不做 | 依据 |
|---|---|
| 不做对话/个人记忆 | 与仓库事实无关；记忆框架的指标都在对话基准上 |
| 不做向量库 / 语义检索 | MGMem：dense 主路径 hit@1 0.638→0.398 |
| 不做全量索引注入 | DSH 实测清单 1KB 就够；AOCI 全量 30 万 token 量级 |
| 不做常驻服务 / 必须装 MCP | 产物必须「不装插件也能读」 |
| 不承诺语义理解 | 语义层端到端两轮为负（RESULTS-2/3/5） |
| 不做完整文档血缘树 | 过度设计；只保留 `origin/supersedes` 轻量字段 |
| 系统提示零动态内容 | 前缀缓存：字节一变全废（§4.1） |

## 2. 实测基线（六轮数据的浓缩）

### 2.1 接口与成本（repo1：deepseek-harness，20 题，K7/S7/M6）

| 配置 | C 命中 | 清单字节 | C 总字节 | 占 grep | 失败题均成本 |
|---|---:|---:|---:|---:|---:|
| N=0 只给清单 | 5/20 | 1,007 | 1,007 | **2%** | 1,007 |
| **N=1 清单 + top1（推荐）** | **6/20** | 1,007 | **2,941** | **6%** | **3,643** |
| N=2 清单 + top2 | 6/20 | 1,007 | 4,663 | 9% | 5,665 |
| grep 基线 | 6/20 | — | 51,437 | 100% | 47,134 |

**结论**：命中数与 grep 持平，成本 6%；**失败只花 grep 的 6.7%**，所以「先试索引、不中再 grep」最坏多花约 7%。

### 2.2 语义层（已判负）

`find` 的 top-5 召回确实从 9/20 提升到 12/20（双语 user_terms 后），但端到端 answerHit 两次为负（6→4）、一次持平。**降级为可选增强，默认关闭，不作为卖点。**

### 2.3 语言通用性（已达成）

| 阶段 | hit@3 | hit@5 |
|---|---:|---:|
| 每语言手写解析（重构前） | 26/80 = 32.5% | — |
| 描述符驱动 v1 | 73/80 = 91.3% | 91.3% |
| **描述符驱动 v2（4 缺陷修复）** | **80/80 = 100%** | **80/80 = 100%** |

- 8 语言：Python/Go/Java/C/C#/PHP/Ruby/Kotlin；
- 未知语言（Lua）降级 tier=b：不崩、9/10 文件级命中；
- 索引：892 行引擎（**零语言名**）+ 20 个描述符（1,648 行 JSON）；
- 回归：DSH 18,866 文件 / 60,649 符号；multiver 206 文件，零退化。

### 2.4 跨仓库（部分泛化）

repo2（dsh-multiver，Rust/JS）：成本 **7% of grep**（与 repo1 一致），但命中 **4/20 vs grep 5/20**；K 1/7、M 0/6、S 3/7。
→ **成本可迁移，命中率是「索引成熟度 × 仓库规模」的函数**，不是机制的常数。

### 2.5 索引体积

| 口径 | DSH（18,866 文件） | 小仓库（≤1,000 文件） |
|---|---:|---:|
| 全部产物（含派生 `symbols.jsonl`） | 22.3% of source tokens | 37–59% |
| **只提交 files+modules+meta** | **15.1%** ✅ | — |

**决策**：只提交 `files.jsonl` + `modules.json` + `meta.json`；符号表加载时派生。构建 22.7s / 18,866 文件。

**v0.41**：检索层修复（BM25 长度归一/词形还原/标题按 doc 计分，基准 6/20）；依赖图默认按需构建（`--with-graph`）；返回类型推断使类型感知调用从 250 → 11,774。检索基准见 `docs/RETRIEVAL-BENCH.md`。
**v0.40 依赖图**：调用边默认强连接（调用方 import 目标）+ 类型感知消歧，弱调用 `--calls-all`；图缓存 `.locira/graph.json`；tsconfig 别名；新增 Lua/Bash/PowerShell 描述符；多仓同名包同类型互连。精度审计与基准见 `docs/GRAPH-PARITY.md` §6。
**v0.39 依赖图**：包名/exports 解析与调用边见 `docs/GRAPH-PARITY.md`（DSH 内部 import 覆盖率 41.5%→99.1%，含置信度与保守消歧）。
**v0.38 更新（B+C 瘦身）**：`files.jsonl` 不再内联声明、文档类只留骨架；声明集中在 `symbols.jsonl`（本机派生，检索时按 path 合并）。本仓（21,085 文件）实测：files 每文件 **1,340B → 623B**，files+modules+meta 占源码 **17.5% → 8.2%**。**预算口径换成每文件目标**（files ≤1.5KB/文件、骨架 ≤400B/文件）；比例型口径已从产物与面板移除——实验目录 12 个仓库的中位数是 files 占源码 20.8%（骨架 3.6%），这类比例对多文件仓库不可达，不适合当指标。

### 2.6 交接文档（pilot，未定论）

单篇实测 **1,496 字符 / 约 920 token**，含 `unrecoverable` 决策理由与 4 条真实坑。三臂对照显示：污染交接**没有造成破坏**（模型会验真）、但可能**窄化注意力**（照待办做完就收）。**三臂互相越界读取，实验无效，仅作 pilot。**

## 3. 数据模型

### 3.1 产物清单（进 Git）

| 文件 | 角色 | 是否提交 |
|---|---|---|
| `.locira/files.jsonl` | 文件级投影：path/lang/bytes/lines/doc/imports/testTitles；**文档类只留骨架**（v0.38） | ✅ |
| `.locira/symbols.jsonl` | 符号表：全部声明（14 万条级），检索时按 path 与 files 合并；本机派生 | ❌ 不提交 |
| `.locira/invariants.json` | 结构化规则 + 状态机（§3.3） | ✅ |
| `.locira/context.md` | V0/V1 渲染层（人/Agent 可读） | ✅ |
| `.locira/modules.json` | 模块聚合（含 V0 一行） | ✅ |
| `.locira/meta.json` | schema_version / descriptorVersion / source_commit / langTiers / budget（per-file 口径） | ✅ |
| `.locira/ledger.jsonl` | 本机 append-only 变更账本 | ❌ 不提交 |
| `.locira/local/entries.jsonl` | 本机增量缓存（完整解析结果） | ❌ 不提交 |
| `.locira/progress.md` | 一页交接 | ✅ |
| `.locira/README.locira.md` | 不装插件怎么读 | ✅ |

### 3.2 记录 schema（S 为中心，字段带来源与置信度）

```json
{"op":"upsert","id":"mod_7f3a91c2","rev":7,"path":"src/auth","prev_paths":[],
 "f":"会话签发与权限校验",
 "r":[{"rel":"imports","to":"mod_db","conf":"E","at":"src/auth/session.ts:12"}],
 "a":[{"iface":"POST /login","must_export":"handleLogin","ev":[...]}],
 "s":[{"inv":"inv_auth_no_pay","text":"auth 不得直连支付","conf":"E","verifiable":true}],
 "ev":[{"path":"src/auth/session.ts","lines":[1,120]}],
 "origin":{"file":"src/auth/session.ts","first_seen":"rev1"},"supersedes":[],
 "src":"agent","model":"…","lang_tier":"a","stale":false,"checked_at":"…"}
```

**术语与取值规范**（统一，避免歧义）：

| 维度 | 取值 | 说明 |
|---|---|---|
| 置信度 `conf` | **`E` 抽取 / `I` 推断 / `U` 未核实** | **不用 `A`**（与 FRAS 字段 `a`＝对外契约撞车；Graphify 的 EXTRACTED/INFERRED/AMBIGUOUS 对应 E/I/U） |
| 记录状态 | `active` / `stale` / `superseded` / `obsolete` | `stale` 仍注入但降权；`superseded`/`obsolete` 不注入；`deleted` 是账本行标记，读端忽略 |
| 版本词 | `rev`（记录修订）/ `gen`（索引世代）/ `schema_version`（格式）/ `version`（插件） | 不得混用「版本」泛指 |
| 执行动词 | `deny`（不执行）/ `block`（执行后标失败+纠正反馈）/ `warn`（只报告） | 不要一律叫「拦截」 |
| 折叠 | 「折叠记录 / 世代折叠」，**不叫墓碑** | tombstone 只用于删除语义 |

**硬上限**（AOCI 875 条校准值）：F≤160 / R≤360 且≤8 项 / A≤400 且≤6 项 / S 按重要度 600·200·50；单行 ≤1200 字符。

### 3.3 `invariants.json`：结构化规则 + **状态机与审批权**（P1-1）

**v0.38 重构（Agent 视角）**：规则拆成两层，不再混为一谈——

| 层 | 来源 | 谁批准 | 行为 |
|---|---|---|---|
| **派生护栏** | 索引/路径直接推导：生成物（`dist/generated/vendor` 或 `@generated` 头）、`.locira/` 产物 | 不需要 | 编辑后**提醒一次**（不拦），告诉 Agent「改源头 / 用 /locira 刷新」 |
| **硬约束**（`invariants.json`） | Agent 可提议草稿（`locira_propose_rule`，带 evidence/origin），或人用 CLI 起草 | **只能由人**：输入框发 `/locira 批准 <id>`（verified_by 记 OS 用户名）或 `locira rules approve --by` | 草稿不拦；`approved + conf=E` 才在预检 warn/deny/block |

- **守护是 opt-in、一键可开**：默认 `guard.enabled=false`（规则文件保留但不参与预检）；面板「启用规则守护」按钮或
  `/locira 开启规则`（warn）/ `/locira 硬拦规则`（deny）/ `/locira 关闭规则` 写入仓库 `locira/config.json`（进 Git、可审计、团队共享），
  零模型调用。仓库配置优先于宿主配置，改完即时生效（mtime + 清缓存）。
- scaffold **不再预置示例草稿**（空列表比一条永远没人批准的示例更诚实）；
- `locira_propose_rule` 只创建 draft，**没有** Agent 侧批准工具；提议必须发生在用户明确说「这个不许做」之后；
- 派生护栏独立于规则配置：即使 `guard.enabled=false`，生成物提醒仍生效（它只是提醒）。

**管辖范围（诚实版）**：

| 维度 | 覆盖 | 不覆盖 |
|---|---|---|
| 规则种类 | `forbidden_dependency` / `layer_direction`（都是「import 依赖」求值器） | `required_interface` / `ownership` 仅 schema 合法，求值时跳过（计入 rulesSkipped） |
| 被检查的编辑 | `edit` 的 `new_string` 新增文本；`write` **新建文件**的整份内容 | 覆盖式 `write`（无法区分增删，避免误报原有 import）、删除/移动/重命名、bash/sed/git apply/外部工具写入 |
| 路径 | 仓库内、**索引内**的文件；规则的 `from` 按文件路径 glob 匹配 | 未索引的扩展名、`dist/node_modules` 等被扫描剪枝的目录（生成物护栏另管）、仓库外文件 |
| import 解析 | 相对路径 + 描述符声明的规则（crate::/super:: 等），目标必须在索引里 | 动态 import、变量 require、别名/tsconfig paths、无扩展名且无法判定的导入——本仓约 **25.8%** 的依赖边可解析，其余 fail-open |
| 时机 | 编辑前预检（deny 直接拒绝；warn 编辑后提醒；block 执行后标失败）+ `/locira 检查` 存量扫描（只看 approved/reviewing） | 运行时行为、命令执行、配置、数据库迁移、测试覆盖、命名/API 兼容；编辑器里的改动、他人的 PR |
| 作用域 | 每个仓库一份 `.locira/invariants.json`，对该仓所有 DSH 会话/子代理生效；批准即时生效（mtime） | 跨仓共享规则、用户级全局规则、CI 拦截（CI 需自己跑 `locira check --gate`） |
| glob | `**` 跨目录、`*` 单段、`?` 单字符；目录形态写 `src/pay/**` | 否定式、`{}`、正则、按模块 id 匹配 |

```json
{"version":1,"rules":[{
  "id":"inv_auth_no_pay","kind":"forbidden_dependency",
  "from":["src/auth/**"],"to":["src/pay/**"],
  "severity":"error","conf":"E",
  "status":"approved",              // draft | reviewing | approved | superseded | obsolete
  "verified_by":"alice","approved_at":"2026-12-01",
  "origin":{"pr":"#1234","commit":"abc1234"},"supersedes":["inv_old_07"],
  "exempt":["src/auth/billing_adapter.ts"],"reason":"权限边界"}]}
```

**审批权规则（采纳自文档血缘设计稿）**：

| 状态 | 可否注入 | 可否作为**硬门禁**依据（deny/block） |
|---|---|---|
| `approved` | ✅ | ✅ |
| `reviewing` | ⚠️ 标注「评审中」 | ❌（只能 warn） |
| `draft` / `obsolete` / `superseded` | ❌ | ❌ |

> **命令行不提供 approve**：Agent 能用的命令如果能批准规则，就等于自己批自己。`approve` 只能由人（或 CI 里的人工审批步骤）执行。

规则种类：`forbidden_dependency` / `layer_direction` / `required_interface` / `ownership`。求值是**纯函数**（图 + 路径），无 LLM。

### 3.4 V0 / V1 / V2 三级视图（P0-1，结构化渲染、不调模型）

| 层 | 内容 | 预算 | 何时进上下文 |
|---|---|---|---|
| **V0** | 每模块一行：`模块名 ｜ 最重要的一条禁令 ｜ 2-3 个指针` | 15–25 token × top 12 ≈ **240** | 每步（C2） |
| **V1** | 当前工作集模块的 S/F/A 段 | 120–200 token/模块 | 读/写该模块后（C3） |
| **V2** | 完整记录 + 锚点 + 一跳邻域 | 按需 | `/locira show`、`impact` |

**渲染约束**：V0/V1 必须由**结构化字段确定性渲染**——同一记录 → 同一字符串；稳定排序（id/path 字典序）；不含时间戳/随机数/执行序号；**绝不用 LLM 生成摘要**。

### 3.5 账本的三种行与世代折叠（P0-2）

```jsonl
{"op":"upsert","id":"mod_7f3a91c2","rev":5,"path":"src/auth","s":[...]}
{"op":"rekey","id":"mod_7f3a91c2","from":"src/auth","to":"src/authn","rev":6}
{"op":"fold","id":"mod_7f3a91c2","revs":[1,3],"gen":2,"archive_ref":{"file":".locira/archive/index.gen1.jsonl","lines":[120,142]},"reason":"compact"}
```

**折叠四步**：① 选目标（同 id upsert > K=5 → 留最新 1 + 最近 3）；② 抽到 `.locira/archive/index.gen<N>.jsonl`；③ 生成新世代文件 = 有效记录 + rekey + fold 行；④ 校验后原子替换 + `index_generation += 1`。

**为什么不破缓存**（数学证明）：`effective(id)` = 该 id rev 最大的 upsert；fold 只搬走非 effective 的 upsert ⇒ effective 集合不变 ⇒ 渲染字节不变 ⇒ 缓存不变。

**读端**：按 id 分组 → 取 rev 最大（同 rev 取行号更后）→ 应用最新 rekey → 忽略非 upsert 行。

**触发**：手动 `/locira compact`，或 upsert 行数 > 有效记录数 ×10；**绝不在 refresh 里顺手折叠**。

**验收（6 项）**：折叠前后 `renderDigest` 相等、有效记录数相等、每 id 最大 rev 相等、`context.md` 零 diff、C1 零 diff、`git diff` 只含「新世代 + meta + archive」。

## 4. 注入架构（缓存优先）

### 4.1 三层缓存归属（第一约束）

| 层 | 内容 | 进 prompt | 能否自由变 |
|---|---|---|---|
| **账本层** | `locira.index.jsonl`、`archive/`、折叠记录、`rekey`、`report.md` | ❌ | ✅ 随便变 |
| **渲染层** | `context.md`、V0/V1、`modules.json` | ✅（经 C2–C4） | ⚠️ 只在**语义真变**时变 |
| **前缀层** | C1 系统提示片段（surface 节点 0） | ✅ 最靠前 | ❌ 几乎不变 |

### 4.2 五条缓存契约

1. **确定性渲染**：同一语义状态 → 字节完全一致（稳定排序、固定小数、无时间戳/随机数/序号）；
2. **变化只由语义事件驱动**：只有 S/invariants 真变才允许动 C1；文件/工作集变化只影响 C2/C3；折叠/归档/刷新不得进入注入层；
3. **位置原则**：越易变越靠后（C1 最静 → C2 → C3 → C4 最动）；
4. **renderDigest**：对 C1 与 `context.md` 计算摘要；CI 断言「无内容变化的 refresh → digest 不变、diff 为空」；
5. **缓存命中率是一等指标**：与注入引用率、stale 率并列进验收。

### 4.3 五个通道与槽位（P1-2）

**通道**：

| # | DSH 落点 | 内容 | 预算 | 压缩后 |
|---|---|---|---|---|
| C1 | `ctx.systemPrompt` 片段（**静态**） | 只放路径/用法/命令名，约 50 token | ≤80 | ✅ 会重注 |
| C2 | `agent/pre-step` | V0 模块行（top 12） | ≤240 | ❌ |
| C3 | `tools/post-execute`（读后） | 工作集模块的 V1 | ≤200/模块 | ❌ |
| C4 | `tools/post-execute`（写后/失效） | 刷新回执、**契约失效提醒** | ≤200 | ❌ |
| C5 | `fs/edit-intent` guard | `deny` 原因（**仅 approved 且 E 级**） | ≤150 | — |

**注入包五槽位**（C2–C4 共用同一预算分配器，按优先级裁剪）：

| 槽位 | 内容 | 预算 | 裁剪顺序 |
|---|---|---|---|
| S1 禁令 | 与工作集相关的 `approved` rule/decision 的结论一句 | ≤300 | **最后裁** |
| S2 指针 | 去哪读细节（路径 + 节名） | ≤150 | 4 |
| S3 状态 | 当前工作流一行 | ≤100 | 3 |
| S4 变更 | 自上次会话以来被取代/作废/修订的条目 | ≤200 | 2 |
| S5 知识 | 背景与历史（**执行角色不给**） | 剩余 | 1 |

**挑选打分**（确定性）：`scope 匹配 × 类型权重 × 新鲜度 × 引用次数`；类型权重 `rule 1.0 > decision 0.9 > 约束类 0.7`；`superseded/obsolete` 直接排除；同分按 id 字典序。

**注意**：预算用、不用拼；C1 永远不含动态内容（freshness/commit/stale 数字一律进 C4 或命令输出）。

### 4.4 角色分流（P1-2，源自 WikiSkill）

| 角色 | 拿什么 | 证据 |
|---|---|---|
| 执行 Agent | S1 禁令 + S2 指针 + S3 状态 | 给执行 Agent 看知识库会掉分（−2.8） |
| 维护/审查 Agent | 全部槽位，含 S5 知识 | 给维护者看知识库加分（+18.4） |

### 4.5 变更失效（P1-3）

```text
开工时记录 work_basis = {invariant_id: revision, ...}
契约变更（approved 规则被改/被取代）→ work_basis 失效
下一次工具调用前：若失效集非空 → 尾部（C4）注入一次「这些契约变了」+ 差异摘要
  · 默认 warn；strict 模式对 E 级变更可 deny
  · 不每步重复「无变更」（那会破坏字节稳定）
```

### 4.6 放弃（破缓存或违反原则）

| 不做 | 原因 |
|---|---|
| 检索期调 LLM（MemOS 3s 召回 / OpenViking 额外一轮） | 每步耗时 + 输出不定 |
| 向量/语义动态排序 | 排序抖动 → 注入字节抖动 |
| 每步重写整段注入 | CREMATOR 明确警告 |
| C1 写 freshness/digest/时间戳 | 前缀一变全废 |
| V0/V1 由 LLM 摘要生成 | 不可重建 + 每次不同 |
| 虚拟命名空间（`viking://`） | 破坏 diff/grep/「不装插件也能读」 |

## 5. 检索与影响分析

### 5.1 接口：清单 → top-1（✅ 已验证）

```text
find(query) → {plan:[{path, lines, kind, why, score}], tokens, next}
  第一层：≤300 token（约 1KB），5 条候选，每条给「符号 + 文件:行 + 一句 why」
  第二层：按 find 自身排序切 top-1（N=2 不加命中，只加成本）
```

**实测**：清单本身就能答出 5/20（≈1KB/题）；加 top-1 后 6/20、成本 ≈2.9KB（grep 的 6%）；失败均 3.6KB（grep 的 6.7%）。

**不做**：词法重叠选择器（实测负优化：K 5/7→3/7）、固定切 top-2（q12 排第 5 拿不到）。

### 5.2 impact 排序（P2-1）

| 排序 | 状态 | 说明 |
|---|---|---|
| **BFS（默认）** | ✅ 确定性、可解释、零调参 | 反向依赖 BFS，tie-break 按 id |
| `bestfirst`（可选） | 🟡 确定性词法 + 父分传播 | `score = 0.5×own + 0.5×parent`，只展开最高分、预算尽停；比 PPR 稳 |
| 扩散（PPR） | ❌ 不默认 | 代码域无基准；论文自身消融默认参数非最优 |

### 5.3 搜索必须遵守的确定性约束

稳定排序（score 分桶后按 id）、分数只用于排序不落盘、浮点固定小数位；同一输入 → 同一输出。

## 6. 语言通用性（✅ 已达成）

### 6.1 架构：一个引擎 + 描述符表

- 引擎 **892 行，零语言名**（已 grep 验证）；
- 描述符 **20 个 JSON / 1,648 行**：TS/TSX、JS、Python、Go、Rust、Java、Kotlin、C、C++、C#、PHP、Ruby、Swift、Scala、Dart + MD/JSON/YAML/TOML + Vue（容器）；
- 新语言 = 加一个 JSON，不改引擎。

### 6.2 三级降级（任何项目都能索引）

| 级别 | 覆盖 | 产出 | 置信度 |
|---|---|---|---|
| A | 描述符语言 | 声明 + 导出 + import + doc + 测试标题 | 高 |
| B | 未知语言 | 文件级 + 行窗口 + `suspected` 声明（低置信） | 低（`lang_tier=b`） |
| C | MD/JSON/YAML/TOML | 标题/键 | 文本检索 |

### 6.3 支持矩阵（验收证据）

| 语言 | hit@3 | 语言 | hit@3 |
|---|---:|---|---:|
| Python | 10/10 | C# | 10/10 |
| Go | 10/10 | PHP | 10/10 |
| Java | 10/10 | Ruby | 10/10 |
| C | 10/10 | Kotlin | 10/10 |

**未知语言**：Lua 9/10 文件级命中、不崩。**基线对照**：重构前 26/80 → 91.3% → 100%。

### 6.4 语言承诺的口径

> 命中率是「**索引成熟度 × 仓库规模**」的函数。TS/JS/Python 为 v1 成熟；Rust/Java/C# 已达 A 级但有已知边界（trait impl 归属、属性宏、extern 块）；Vue 只到 `<script>` 块。**不承诺所有语言同等命中**。

## 7. 工作流

### 7.1 建库：Tier 1 契约层先行

| 层 | 内容 | 目标耗时 | 何时建 |
|---|---|---|---|
| **Tier 1 契约层** | 模块边界 + S + invariants + V0 + F（短职责） | ≤30 min / 10 万行 | `init` 必做 |
| **Tier 2 结构层** | symbols / 关系 / imports 完整度 | 后台或按需 | `refresh --graph` |

实测支撑：索引 18,866 文件 / 22.7s；语言矩阵 8 仓库 0.5–1.2s。

### 7.2 刷新：增量默认

```text
manifest 对比（mtime+sha256）→ changed/new/deleted
git rename 检测 → rekey 事件
只重解析变更文件及直接邻接子图 → 追加 rev（永不原地改写）
求值 invariants → report.md
渲染 context.md / modules.json / meta.json
原子替换；失败的文件不写 manifest（下次重试）
```

护栏：shrink guard（记录数骤降 >20% 拒写）、去抖（2s 窗口）、失败不 stamp、**refresh 里不折叠**（折叠是独立命令）。

### 7.3 折叠与归档

按 §3.5 世代折叠规格执行；独立 commit（`[locira] compact gen2: fold N ids / M revs`）。

### 7.4 CI 兜底

`ctx.forge` 读 PR/写评审讨论（外部触发）；CI 检查：stale 率、证据锚点可解析率、`renderDigest` 零 diff、规则违反。默认提醒，`--gate` 才阻塞。

## 8. 命令、交互与不装插件的路径

| 命令 | 行为 | 阻塞 | 找人 |
|---|---|---|---|
| `/locira init` | 建库向导（确认模块边界与 S/规则） | 否（job） | 2 处确认 |
| `/locira refresh [--partial] [--graph]` | 增量/全量刷新 | 否（job + 回执） | 入库前 1 处 |
| `/locira check` | 只读校验（规则/漂移/锚点） | 是（秒级） | 冲突时 |
| `/locira find <query>` | 清单 | 是（毫秒级） | 无 |
| `/locira show <id\|path> [--history]` | V2 记录 / 历史（跳归档） | 是 | 无 |
| `/locira impact <path> [--rank=bestfirst]` | 影响面 | 是 | 无 |
| `/locira compact` | 世代折叠（需人工确认） | 是 | 1 处 |
| `/locira status` | 新鲜度/覆盖率/预算/缓存指标 | 是 | 无 |

**交互落点**：`userQuestions`（plan-review / approval）、`ctx.approval`；命令返回只有文本，不渲染结构化组件。

**不装插件**：`.dsh/skills/locira/SKILL.md` + `.locira/README.locira.md`；产物纯文本、可 diff、可 grep。

## 9. DSH 实现骨架

```ts
export const name = 'locira'
export const inject = ['tools', 'fs', 'agents', 'systemPrompt', 'commands']
export function apply(ctx: Context, config: Config) {
  // C1：静态片段（零变量、字节稳定）
  ctx.systemPrompt.section({ name: 'locira', order: 60, text: STATIC_LINE })
  // C2：每步 V0（确定性渲染 + 预算裁剪）
  ctx.on('agent/pre-step', async (ev, next) => { await injectV0(ev.agent); return next() })
  // C3/C4：读后 V1、写后回执/失效提醒（唯一 context 通道）
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const extra = await afterTool(exec, result)
    return extra ? { kind: 'accept', additionalContexts: extra } : next()
  })
  // C5：只拦 approved + E 级（fail-open）
  ctx.on('fs/edit-intent', async (intent, next) => {
    const v = preflight(intent); return v ? { deny: v.reason } : next()
  })
  ctx.commands.register({ name: 'locira', description: '仓库记忆：find/show/impact/check/refresh/compact/status', handler: dispatch })
}
```

**约束**：引擎纯函数、可单测；运行时层只做「把结论在正确时机塞进正确通道」；所有注册走 `ctx.effect`；可选服务缺失时降级而非 PENDING 死。

## 10. 缓存安全（一级验收）

| # | 规则 | 验收 |
|---|---|---|
| R1 | C1 零动态内容（无 revision/时间/新鲜度/统计） | C1 文本在 refresh 后零 diff |
| R2 | 易变信息只走追加通道 | 无消息被改写（session 日志只追加） |
| R3 | 同会话不改系统提示字节 | `promptChangeCount == 0` |
| R4 | 刷新不 live 改提示；最多一条追加消息 | 刷新前后 C1 哈希不变 |
| R5 | 注入去重（hash + TTL）+ 每步 ≤900 token | 注入 token 日志 |
| R6 | pre-step 只 append | 无写历史 API |
| R7 | 工具/UI 数据不入提示 | 抽检 |
| R8 | 记录 `promptHash` / `promptChangeCount` | 连续 ≥10 步哈希恒定 |

**指标**：`promptChangeCount`、`renderDigest`（C1 + context.md）、缓存命中率（估算或由宿主统计）。

## 11. 验收总表

### 11.1 效果指标（来自实验）

| 项 | 判据 | 状态 |
|---|---|---|
| 定位成本 | ≤ grep 的 30%（实测 6%） | ✅ |
| 失败成本 | ≤ grep 的 15%（实测 6.7%） | ✅ |
| 命中率 | ≥ grep（实测持平） | ✅ |
| 语言矩阵 | 前 10 语言 hit@3 ≥80%（实测 100%） | ✅ |
| 未知语言 | 不崩、文件级可检索（实测 9/10） | ✅ |
| 索引体积 | 只提交 files+modules+meta，≤20% of source tokens（实测 15.1%） | ✅ |
| 建索引 | <60s / 1k 文件（实测 28.3s / 18.9k） | ✅ |
| 确定性 | 同输入同输出、全量/增量逐字节一致 | ✅ |
| 缓存 | C1 恒定、只追加、前缀链一致、预算内 | ✅ 仿真 + ✅ 真宿主 mock 矩阵 + ✅ **真实 provider A/B**（96.62%→96.78%，本轮实测） |
| 注入引用率 | ≥30% | 🟡 待真实使用统计 |
| 交接文档收益 | 新会话可继续、重复劳动减少 | ❓ pilot 被污染 |
| 跨仓库命中 | 与 repo1 同量级 | ❓ repo2 4/20（成本一致，命中弱） |

### 11.2 实现完成度（代码级）

| 能力 | 代码 | 状态 |
|---|---|---|
| 索引构建 / 增量刷新 | `src/engine/build.js` | ✅ 实现 + 测试 + 真实仓库 |
| 语言通用性 | `src/engine/languages/*.json` + `parse.js` | ✅ 100% hit@3 |
| 约束检查 | `src/engine/invariants.js` + `check --gate` | ✅ |
| 影响分析 | `src/engine/impact.js` | ✅ BFS + bestfirst |
| 账本 / 世代折叠 | `src/engine/ledger.js` + `compact` | ✅ 6 项验收 |
| 一页交接 | `src/engine/progress.js` | ✅ |
| 规则审批 / 脚手架 / 可读说明 | `rules.js` / `readme.js` | ✅ 人审不可绕过 |
| doctor / eject | `doctor.js` / `eject.js` | ✅ |
| CLI 全家桶 | `src/cli.js` | ✅ 19 个子命令 |
| 插件 C1 / C2 / C3 / C4 / C5 | `src/runtime/create.js` + `guard.js` | ✅ 单测 + 仿真 + **真宿主 mock e2e 矩阵** |
| C4 变更失效提醒 | `src/runtime/create.js` | ✅ inline 模式，一次一条 |
| C5 硬拦 | `src/engine/guard.js` + `runtime` | ✅ deny/block/warn + fail-open；默认关；0.31.0 起依赖解析与 `check` 共用 `importpath.js` |
| PR 评论投递 | `src/engine/pr-comment.js` + `src/cli.js` | ✅ 生成器 + `--dry-run`/`--post`（gh CLI，已实测）；🟡 DSH forge 层未接线 |
| 真实任务试点 | — | ⬜ |

## 12. 路线图

| 里程碑 | 内容 | 退出标准 |
|---|---|---|
| **M0 骨架 + 缓存测试** | 插件骨架（C1 static + find 工具）、`prompt-stability` 自检 | `promptChangeCount=0`、10 步哈希恒定 |
| **M1 契约层** | init/refresh/check、invariants 状态机、V0/V1 渲染、renderDigest CI | 一个真实仓 init 通过、无变化 refresh 零 diff |
| **M2 折叠 + impact** | 世代折叠、impact（BFS + bestfirst）、/show --history | 折叠 6 项验收全过 |
| **M3 交接 + CI** | 一页 progress（投影 + 半事实源）、forge PR 评论 | 真实任务中断后续跑成功 |

## 13. 与 v2 的差异（为什么出 v3）

| # | v2 | v3 |
|---|---|---|
| 1 | 缓存内容散在 §4.1、§4.9、§12 | 收敛为 §4 一节（三层归属 + 5 契约 + 5 通道 + 槽位） |
| 2 | 置信度 `E/I/A`，与字段 `a` 撞车 | **`E/I/U`**（§3.2） |
| 3 | `invariants` 只有 conf，无审批 | **状态机 + 审批权**：只有 approved 可硬拦，Agent 不能 approve（§3.3） |
| 4 | 通道只有预算，无统一分配 | **五槽位 + 确定性裁剪顺序**（§4.3） |
| 5 | 无变更失效机制 | **work_basis + 尾部一次提醒**（§4.5） |
| 6 | `context.md` 定义模糊 | **V0/V1/V2 分层 + 预算**（§3.4） |
| 7 | 折叠只说「进 archive」 | **三种账本行 + 世代折叠完整规格**（§3.5） |
| 8 | 验收表缺缓存与语言 | **§11 总表**，逐项 ✅/🟡/❓ |
| 9 | 语言承诺笼统 | **按成熟度分级的口径**（§6.4） |


## 14. 未决问题

| # | 问题 | 现状 |
|---|---|---|
| 1 | 缓存验证缺可跑测试 | ✅ 已解决：`locira sim`（含 `--with-change`）提供 C1 恒定/只追加/前缀链/预算/C4 的仿真证据；真宿主 e2e 脚本 `scripts/e2e-real-host.mjs` 待 API key |
| 2 | `fs/edit-intent` 入参是否含完整新内容 | ✅ 已解决：actor=ToolExecution，含 `args.new_string`；C5 已实现 deny/block/warn |
| 3 | 交接文档价值 | ❓ 仍开放：pilot 被污染（三臂越界读取）。**不再做人造 lab**，改为真实任务中断点试点（写 progress → 换会话继续 → 记录重复劳动） |
| 4 | 跨仓库命中弱（repo2 4/20） | 🟡 开放：成本稳定（7% of grep）但命中弱。归因：索引成熟度 × 仓库规模 × 语言错位。缓解：语言分级承诺 + 先试索引、不中再 grep（最坏多花 7%） |
| 5 | 语义层是否保留 | ✅ 已定：默认关闭，只作研究资产；若未来启用，只允许影响清单召回，不得影响切片排序 |
| 6 | 小仓库索引体积阈值 | ✅ 已定：按规模分档（≥5k 文件 ≤25%；≤1k 文件 ≤60%），并用 per-file 预算解释固定开销 |

## 15. 成品定义（交付物）

本项目的成品是**四件东西**，缺一不算交付：

| # | 交付物 | 形态 | 必需 |
|---|---|---|---|
| 1 | **DSH 插件包** `dsh-locira` | npm 包（`cordis.patch.yml` + host 端 `apply(ctx)`）；不常驻、不写宿主配置、卸载即净 | ✅ |
| 2 | **仓库内产物** | `.locira/{files.jsonl,modules.json,meta.json,context.md,progress.md,invariants.json,decisions.md,README.locira.md}`（默认本机产物，不强制入库；`ledger.jsonl` 与 `local/manifest.json` 属本机状态） | ✅ |
| 3 | **文件式 Skill** | 仓库内 `.dsh/skills/locira/SKILL.md`（项目级，rank 100，不装插件也可用；可复制到 `~/.dsh/skills/` 变全局） | ✅ |
| 4 | **CLI（同包 bin）** | `locira init/refresh/check/find/impact/compact/status/eject`，供 CI / headless / 不装插件的人 | ✅ |

**v1 明确不做**：Web 看板、MCP server、常驻 daemon、数据库。

## 16. 交互模型

### 16.1 三种模式，默认 A

| 模式 | 行为 | 默认 |
|---|---|---|
| **A 静默工具型** | 只有约 50 token 的**静态 C1 一行** + 工具；不自动注入正文；写后最多一条回执 | ✅ |
| **B 辅助注入型**（两档） | **B1**：每 turn 首次 step 注入 V0（≈240 token）；**B2**：工作集变化时注入 V0/V1（内容 hash 去重，每 turn 上限 1 次） | 关 |
| **C 纯文件型** | 不装插件：只读产物 + skill 文件 | 天然支持 |

**明确不做**：每个 step 全量注入（成本随步数线性上涨，且无实验证据）。

### 16.2 角色与动作

| 角色 | 日常 | 管理 |
|---|---|---|
| 执行 Agent | 看到 C1 一行 → 需要时调工具 | 无 |
| 开发者 | 不感知；想看读 `context.md` | `/locira 状态` |
| 维护者 | 不感知 | `/locira 初始化｜刷新｜检查｜整理`（job + 回执） |
| CI | 不装插件跑 CLI | `locira check --gate` |

### 16.3 中文口令（用户不背英文）

1. **自然语言路由（主路径）**：工具与 Skill 描述用中文写触发词（"检查索引""刷新记忆""看模块约束""影响哪些文件"），模型自行选择工具；
2. **中文子命令**：`/locira 检查`、`/locira 刷新`、`/locira 设置`、`/locira 看 src/auth`、`/locira 影响 src/api`；英文子命令保留兼容，但**文档只写中文**；
3. Skill 名 `locira` 是唯一英文标识（受 kebab-case 约束），用户只需说"用一下 locira 技能"。

## 17. 配置与中文 UI

### 17.1 DSH 设置页自动表单（不需要自写 UI）

`ctx.settings`（SettingsForms）会把插件声明的 Config schema **自动投影成设置页表单**，并支持页面策略。因此：

- 用 schemastery 声明 Config，`name`/`description` **全中文** → 设置页自动出现中文开关/下拉；
- 这不算 Web 看板投入，是插件标准形态，v1 就做。

### 17.2 四条配置路径（优先级从高到低）

| # | 路径 | 适合 | 说明 |
|---|---|---|---|
| 1 | `LOCIRA_DISABLED=1` | 紧急总闸 | 不注册任何注入与工具 |
| 2 | 设置页 / 宿主插件配置 | 个人 | 中文表单 |
| 3 | `/locira 设置`（userQuestions 中文向导） | 未开设置页 | 改完即时生效 |
| 4 | 仓库 `locira/config.json`（进 Git） | 团队/CI | 英文键 + `docs/CONFIG-zh.md` 中文对照 |

**优先级**：交互开关（启用/注入模式/拦截）允许本地覆盖；**索引语义**（路径、预算、语言）以仓库 config 为准。

### 17.3 默认值

| 键 | 默认 | 中文 |
|---|---|---|
| `enabled` | true | 启用 |
| `assist` | `tool` | 注入模式：工具型 |
| `autoRefresh` | `on-post-write`（2s 去抖） | 自动刷新 |
| `inject.nudgeOncePerSession` | true | 每会话一次引导 |
| `guard.enabled` | false（只 warn） | 拦截违规写入（仅 approved + E 级） |
| `commit.symbols` | false | 提交符号表（派生，默认不提交） |
| `telemetry` | `.locira/local/events.jsonl` | 本机遥测（gitignored） |

## 18. 回退与 eject

| 级 | 触发 | 行为 | 验收 |
|---|---|---|---|
| **L0 禁用** | `LOCIRA_DISABLED=1` 或 `enabled:false` | 不注册 C1/工具/钩子；产物不动；零注入 | 无 locira 文本、`promptChangeCount=0`；`/locira` 返回"已禁用" |
| **L1 只读** | `mode: read-only` | 只 `find/show/impact`；不写账本、不刷新、guard 关 | 写命令报错；`git status` 干净 |
| **L2 卸载插件** | `dsh plugin remove` | 插件消失；产物保留可读；无残留（不写宿主配置） | 卸载后仓库 build/test 不受影响 |
| **L3 清除产物** | `locira eject`（需确认） | 删 `locira/`、`.locira/`、`.dsh/skills/locira`；先打 zip 备份 | `git status` 只剩删除记录，无孤儿引用 |

**回滚承诺**：
- 索引改坏 → 产物是纯文本，`git revert`；写路径有上一世代 + 原子替换 + `report.md`；refresh 失败不 stamp；
- `.locira/` 腐蚀 → 可全删重建（cache/manifest/state 是本机态）；
- **F/S 语义层不可自动重建**（需模型重写）——必须在 README 与 eject 提示中写明。

## 16. 激活设计（激活层：让用户发现并用起来）

**问题**：Locira 的价值发生在初始化之后，但未初始化的仓库里用户/Agent 都感知不到它。原 C1 还断言「本仓有仓库记忆」，在未初始化仓库里是假话。

**不变量**（不得为激活破坏）：

- C1 仍是静态常量、零变量（不改字节、不按仓库变）；
- 引导只 append、不改写历史，且每个仓库根最多一次；
- **不自动初始化**（写 `.locira/` 是对仓库的副作用，必须由用户触发）；
- 任何不确定都 fail-open，不阻塞正常对话。

### 16.1 分层

| 层 | 面向 | 机制 | 状态 |
|---|---|---|---|
| L0 修正 | Agent | C1 中性化；`/locira 初始化`；工具在未初始化时返回可操作提示 | ✅ 已实现 |
| L1 引导 | Agent→人 | 未初始化仓库首次 pre-step 注入一次性 nudge（约 40 token），引导 Agent 用 `ask_user_question` 询问是否初始化 | ✅ 已实现 |
| L2 可见 | 人 | 客户端插件：composer 状态行右侧一格 `locira · 12 文件`（与原生「会话统计 / token 用量」同款药丸，索引落后时加黄点）；点击展开**锚定弹出面板**，只回答三问（能不能用 / 值不值得信 / 本会话帮上我了吗），静态指标收进「详情」。动作走 `sessions.binding(id).session.command()` 直接执行 `/locira 初始化`、`/locira 刷新`（**零模型调用**）；旧宿主降级为 prompt / 复制命令 | ✅ |
| L3 价值 | 人 | 本会话调用次数/命中/估算节省，并进 L2 面板，不做独立命令 | 🚧 计划 |

### 16.2 关键实现（L0/L1）

- `src/runtime/init.js`：`initializeRepo`（幂等：scaffold 不覆盖已有、buildIndex 重建索引）、`UNINIT_HINT`、`NUDGE_TEXT`、`isUninitializedError`；
- `ensureIndex` 把 ENOENT 归一为「未初始化」，命令/工具据此给出可操作提示；
- pre-step 监听：`loaded.error === 未初始化` 且该 root 未提示过 → append 一条 nudge；不写仓库；nudge 的 `source` 是 `{ kind: 'locira', form: 'notice', summary }`（**不是 `'user'`**），聊天据此把它渲染成一行折叠的「上下文注入 · locira」而不是用户气泡；
- `/locira 初始化`：scaffold + buildIndex，完成后清缓存，返回文件/模块/耗时与下一步。

### 16.3 L2 设计约束（客户端半片）

DSH 客户端插件可注册槽位；**风格基线是原生统计格**（ui-chat `StatsPills` / ui-conversation `ContextMeter` / `stat-dialog.module.css`），不另起一套：

- 摘要格：`conversation.composer.dock`（list/session）。原生 stats 占 `order:0/1`，本插件用 `order:10` 排在其后，仍在同一行、不额外占行。样式照抄原生药丸：`font-size: calc(var(--dsh-content-font-size-secondary,13px) - 1px)`、`line-height: calc(20px + var(--dsh-content-font-delta-secondary,0px))`、`padding: 1px 8px`、`--dsw-radius-sm`、`--dsw-alias-label-tertiary`、悬停/展开用 `--dsw-alias-interactive-bg-hover`、14px `IconFlatListOutlineRegular`（缺图标降级为纯文字）。
- 展开面板：**锚定在 chip 上方的菜单面板**，portal 到 `document.body`（composer 卡片会裁剪 fixed 子元素），表面与 `stat-dialog` 一致（`--dsw-specific-menu` + `--dsw-menu-backdrop-filter` + `elevation-prominent` + `radius-lg`），CSS 锚点定位 + `@position-try` 回退；Esc 与外部点击关闭。不再占用 `conversation.input.dock` 通栏。
- 数据：host 半片提供 session projection `locira`，wire 值形如
  `{ known, enabled, root, indexed, files, builtAt, mode, stats, session }`；
  `stats` 是「详情」用的静态指标（模块/符号/体积/token/预算/语言/规则/描述符版本），`session` 是本会话计数
  （`finds/tokens/guards/edits/refreshedAt`）。**计数不是进程内存**：投影 `apply` 折叠会话事件
  （`tool/call`/`tool/ptc-dispatch` 里的 `locira_find`、`tool/result` 的返回文本、`user/message` 中
  `source.kind='locira'` 的注入、`command/run` 的刷新），因此重启 DSH、恢复旧会话后仍算得对。
  恢复的旧会话不会重新发 `session/created`：投影状态里带 `cwd`，`wire.view` 首次求值时同步探测一次并缓存。
  client 半片用 `props.useProjection('locira')` 读取。
  写入口：`session/created` 同步 `probeIndexSync`（首帧）、`agent/pre-step`、工具执行、`edit-intent`、init/refresh。
  投影 `apply` 每个提交事件推进 `rev` 让 `wire.view` 重新求值；值不变时返回同一冻结引用，registry 的 `Object.is` 抑制推送。
- 变更即时生效：`ensureIndex` 为每个索引目录记 `invariants.json`/`meta.json` 的 mtime，变了就丢弃缓存重载；
  `detectChange` 发现 digest 变化时也清缓存。**批准规则 / 终端 refresh 后，当前会话下一步即生效**，不依赖重启或注入模式。
- 刷新通道：面板与命令都走 `session.command('/locira 刷新')` → 宿主 `refreshRepo`（`buildIndex({incremental:true, writeSkill:false})`）
  → 清缓存 → 按磁盘快照发布视图。零模型调用；结果以命令节点出现在会话流里。`/locira 初始化` 同样改为命令通道。
- 面板动作只有 5 种状态下的 2 个动作：未初始化 → 「初始化」；索引落后（`session.edits>0`）→ 「立即刷新」；
  正常 / 禁用 / 只读 → 不给写动作（只读给出原因）。**「尚未同步」多给一个「同步」**：启动时客户端可能先拿到旧基线
  （插件晚一步注册），跑一次只读命令 `/locira 状态` 会提交会话事件，投影随之把数据推过来。所有写路径都受仓库
  `locira/config.json` 的 `mode: read-only` 约束。
- 「详情」里的两个成本指标有固定口径（悬浮可见）：
  **清单** = `files.jsonl` 每文件字节 + 骨架字节（清空内容后的行结构），目标 ≤1.5KB/文件、≤400B/文件；
  它衡量索引产物的内容成本，不代表对话成本——单次检索仍只注入约 1KB。
  **规则** = `invariants.json` 的条数与状态；草稿只是建议，只有 `approved` 且 `conf=E` 才会在编辑前硬拦。
  批准路径在输入框（`/locira 规则` 查看、`/locira 批准 <id>` 由人批准），Agent 只能提议草稿。
  **生成物** = 索引/路径识别出的构建产物；编辑它们只会收到一次提醒（不拦），提醒改源头。
- 语义固定：「检索」只指模型主动调用 `locira_find`（一次调用计一次；`locira_status/init/refresh` 不算检索）；
  「注入 token」是模型实际读到的字节（引导/提醒/检索结果，按 UTF-8 字节 ÷3.5 估算），两者分开显示，
  所以「还没检索过 · 注入 148 token」是诚实状态，而不是「什么都没发生」。
- 弹出面板在布局变化时收起：监听 `resize`/`orientationchange`，并在打开期间每 150ms 比对锚点位置；
  窗口缩放、会话宽度调整、输入框长高都会让它先折叠——覆盖层不能压住相邻的 composer 控件。
- 会话标识：投影 `init` 必须读 `SessionHeader.id`（**不是** `sessionId`；v0.36.0 读错字段，状态恒为 `{ sessionId: '' }`，chip 永远「检测中」）。
- chip 宽度分配：读数用紧凑写法（`21.1k 文件`，精确值在 tooltip 与面板标题），图标与 `locira` 永不收缩，
  读数可截断（`min-width:0` + `text-overflow:ellipsis`），pill 自身 `overflow:hidden`——窗口变窄时宁可少显示数字，
  也不能把读数画到相邻的「上下文 / token 用量」统计格上。
- 文案：chip 四态（已索引/未初始化/已禁用/未上报）+ 落后黄点；面板「状态 / 本会话 / 条件提示」三行，
  本会话无用量时写「本会话还没用上」（事实陈述）。投影注册在 `enabled` 早退**之前**，禁用态也能被如实报告；`wire.summary: false` 不进 Session 摘要。
- 注入通道：插件产生的所有引导/摘要/提醒都用 `source.kind = 'locira'`（配 `form: 'notice'` + 一句 `summary`），因此聊天里是一行可展开的「上下文注入」，不是用户气泡——只有 `source.kind === 'user'` 才渲染成用户消息。
- 打包：`package.json` 增加 `dsh.client`（platform web），导出 `./client`，宿主侧保持现有 cordis.patch。
- 已知限制：装/升级插件后需重启 DSH 才出现 chip；`session/created` 拿不到 `cwd` 时首帧没有读数，要等第一次 pre-step；
  自动刷新（`autoRefresh`）仍是预留，不自动写盘。

### 16.4 验收

| 场景 | 断言 |
|---|---|
| 未初始化仓库 | C1 中性；nudge 恰好一次；不自动写 `.locira`；工具返回 `/locira 初始化` 提示 |
| 初始化仓库 | 无 nudge；工具/命令行为不变 |
| `/locira 初始化` | 建索引成功、随后状态/检索可用（命令通道，零模型调用） |
| 面板「立即刷新」 | 走 `session.command('/locira 刷新')`；增量刷新后 `builtAt` 更新、黄点消失、本会话 `edits` 归零 |
| 规则/索引中途变化 | 写盘后当前会话下一次 `edit-intent` / `locira_find` 即读到新数据（mtime 失效，无需重启） |
| 只读仓库 | `/locira 初始化｜刷新`、`locira_init`、`locira_refresh` 全部拒绝写盘 |
| `LOCIRA_DISABLED=1` | 无 C1、无工具、投影 `enabled:false`；`/locira 状态｜帮助` 仍可用 |
| 本会话计数 | 来自会话日志折叠：重启/恢复后同一会话仍报同样的「N 次定位 / 注入 X token」；只有注入没有定位时显示「还没定位 · 注入 X token」 |
| 恢复的旧会话 | 不发 `session/created` 也能在首帧用 `init` 的 `cwd` 探测出「已索引 / 未初始化」，不再永久「本会话尚未上报」 |
| 索引重建后的落后判定 | 以 `builtAt` 为界记编辑基线：刷新/终端重建后黄点消失，之后的编辑重新计数 |
| 真宿主 e2e | `unmanaged` 场景：c1=1、system=1、uninitHints≥1、repo 无 `.locira` |

