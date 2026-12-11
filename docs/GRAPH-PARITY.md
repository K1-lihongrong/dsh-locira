# 依赖图能力对照（v0.39.0）

> 目标：把 Locira 的依赖图从「只解析相对 import」提升到与 Graphify 同类的能力边界（import/包名解析、调用边、置信度、跨包/跨仓映射），并给出可复现的基准数字。
> 这不是「全面对齐 Graphify」：语言覆盖、类型感知的调用解析、框架接线仍差一档（见 §4）。

## 1. 做了什么

| 能力 | v0.38 之前 | v0.39.0 |
|---|---|---|
| 相对 import | ✅ 相对路径 + 扩展名/`index` 候选 | ✅ 增加 **ESM `.js→.ts/.tsx` 等扩展回退**（`INFERRED`） |
| workspace 包名 | ❌ 裸包名一律算外部 | ✅ `package.json` / `Cargo.toml` / `go.mod` → 包名映射（`meta.packages`） |
| 包入口/子路径 | ❌ | ✅ `exports`/`main` 映射（含 `*` 子路径），并把 `lib/**` 构建产物回推到 `src/**` 源码 |
| 边置信度 | ❌ | ✅ `EXTRACTED` / `INFERRED` / `AMBIGUOUS`（多候选不连边，保守规则与 Graphify 一致） |
| 非代码资源 | 计为未解析 | ✅ 图片/字体/样式/媒体不算内部边（不进分母） |
| 调用边 | ❌ | ✅ 语言无关词法提取（标识符 + `(`）→ 唯一符号名解析（`INFERRED`）；多定义算 `AMBIGUOUS` |
| 多仓同名包 | 无概念 | ✅ 同名包保留多目录；只在唯一目标时连边（多仓工作区安全） |
| 统计口径 | edgesChecked / unresolved | ✅ `check` / `impact` 输出 EXTRACTED / INFERRED / AMBIGUOUS / 内部未解析 |

## 2. 基准（同仓，改前 vs 改后）

口径：**内部 import 边** = 相对 import + 命中 workspace 包名的 import（非代码资源与外部依赖不进分母）。
复现：`node scripts/bench-graph.mjs --calls --index <索引目录>`（或用 `--build --repo <仓库>` 先重建）。

| 仓库 | 文件 | 改前内部覆盖率 | 改后内部覆盖率 | AMBIGUOUS | 内部未解析 | 调用边 |
|---|---:|---:|---:|---:|---:|---:|
| deepseek-harness（dogfood） | 18,866 | 41.5% | **99.1%** | 22 | 262 | 48,515 |
| dsh-multiver | 206 | 100% | **100%** | 0 | 0 | — |
| 本工作区（含多仓副本） | 21,085 | 42.0% | **98.9%** | 22 | 345 | 40,651 |

改后明细（本仓）：60,259 条 import 中内部候选 33,515、外部 26,744；解析 33,148（全部 EXTRACTED）、AMBIGUOUS 22、内部未解析 345。
调用边（本仓）：255,306 个调用名 → 唯一解析 40,651 条；AMBIGUOUS 114,788（同名多定义）、未解析 99,867（外部库方法/未索引符号）。

> 注：改前的 41.5%/42.0% 是旧解析器（无包名映射）的实测；改后数字来自 v0.39 索引。

## 3. 怎么用

- `locira check`：输出里带 `EXTRACTED / INFERRED / AMBIGUOUS / 内部未解析`；
- `locira impact <路径> --calls`（DSH 里 `/locira 影响 <路径> --calls`）：把调用边也纳入影响面；
- 预检守卫：用路径级解析（不要求目标已存在），`AMBIGUOUS` 不判（避免误拦）；
- 规则统计：`/locira 检查` 与 `--json` 都带置信度分布。

## 4. 与 Graphify 的差距（诚实版）

Graphify（[依赖解析文档](https://docs.graphify.com/concepts/how-graphify-finds-dependencies)、[支持语言](https://docs.graphify.com/open-source/features/languages)）是图优先产品：

| 维度 | Graphify | 本版 Locira |
|---|---|---|
| 解析 | tree-sitter AST + 专用提取器；~40 语言（托管 68 语法） | 正则/描述符提取 + 语言引用规则；~23 描述符 |
| 调用边 | AST + 类型/接收者消歧（`obj.method()`） | 词法标识符 + 唯一符号名（无类型） |
| 跨仓 | 跨仓 calls / `same_type_as` | 多仓同名包保留，唯一目标才连边；无 `same_type_as` |
| 框架接线 | 部分（文档明说动态/框架有缺口） | 不支持 |
| 置信度 | 4 种（EXTRACTED / INFERRED / AMBIGUOUS / observed） | 3 种（无运行时 observed） |
| 增量 | 托管每次 push；CLI 重建 | 本机增量 + 缓存 schema 版本 |

**结论**：在「源码静态可解析的依赖图」这一档，本版已接近 Graphify 的 import 覆盖与保守消歧；调用边是词法级近似，达不到其类型感知精度；框架/动态/运行时仍然缺。下一步优先级：类型感知调用解析（TS/Vue 优先）、tsconfig paths（实测本仓只有 2 次使用，低优先）。

## 5. 复现与验收

```powershell
# 单仓（先重建再基准）
node scripts/bench-graph.mjs --calls --index <仓库>\.locira --build --repo <仓库>
# 只读已有索引
node scripts/bench-graph.mjs --calls --index <仓库>\.locira
# 规则/影响面
node bin/locira.js check
node bin/locira.js impact <路径> --calls
```

验收线：内部 import 覆盖率 ≥98%（v0.39 实测 98.9–100%）、AMBIGUOUS 不误判、调用边可开关。

## 6. v0.40 更新（调用精度 / 图缓存 / 别名 / 描述符）

### 6.1 调用边精度（默认改成强连接）

- 旧规则「全库唯一符号名」的调用边共 40,651 条，抽样审计显示弱连接大量误报；
- 新规则：**默认只保留强连接**——调用方必须静态 import 了目标文件（`callMode: 'strong'`），弱连接跳过（本仓 28,710 条）；
- 抽样（`node scripts/audit-calls.mjs --index <idx> --mode strong --sample 20`）：强连接 20/20 与目标定义吻合；弱连接 15 条中约 3 条可信（≈20%），因此默认排除；
- `--calls-all` 保留旧行为，供研究/召回场景显式开启。

### 6.2 类型感知调用

新增接收者类型消歧：`obj.method()` 中 `obj` 的显式类型（注解 / `new T` / `as T` / 参数与字段注解）唯一、且目标文件声明了该方法时才连边（`callTyped`）。本仓 250 条、DSH 147、multiver 3——精度优先，不追求召回；返回类型推断（`const x = factory()`）仍是后续项。

### 6.3 图缓存

`buildIndex` 现在把 import + 调用边写入 `.locira/graph.json`（schema 2，含 `filesDigest`/`tsconfigDigest`）；`locira impact --calls` 与 `locira graph` 直接复用，digest 不匹配才重建。`locira graph --json` 给出节点/边/置信度/同类型统计。

### 6.4 tsconfig 别名

解析 `tsconfig.json`/`jsconfig.json`（JSONC）的 `baseUrl` + `paths`（支持 `*`），按文件最近的配置作用域应用；未命中配置的裸包名仍不猜。本仓实测路径别名使用极少，主要收益在真实 TS 仓库。

### 6.5 语言描述符 + 跨仓同类型

- 描述符新增 Lua / Bash / PowerShell（共 23 个）；
- 同名包（多仓镜像）里同名同 kind 的类型声明互连为 `same_type` 边（本仓 10 条），普通单仓索引不产生额外边。

### 6.6 更新后的基准（v0.40）

| 仓库 | 文件 | 内部 import 覆盖率 | 强调用边 | 类型感知 | 弱调用跳过 | 同类型边 |
|---|---:|---:|---:|---:|---:|---:|
| deepseek-harness | 18,913 | 99.1% | 12,415 | 147 | 36,395 | 0 |
| 本工作区 | 21,261 | 98.9% | 12,784 | 250 | 28,710 | 10 |
| dsh-multiver | 215 | 100% | 339 | 3 | 749 | 0 |

### 6.7 CI

`locira.yml` 改为：PR/push 上跑本仓 `npm run check`、`node --test`（Ubuntu + Windows）、dogfood `init/ci/check --gate`、图覆盖率阈值（`bench-graph --fail-under 90`）；不再安装固定旧版 npm 包。

## 7. v0.41 更新（检索回归 / 图懒构建 / 返回类型推断）

### 7.1 检索回归基准

0.38 索引瘦身后 `find` 的召回来源变了，本轮用 `实验/harness` 在同仓同 20 题重测（详见 `docs/RETRIEVAL-BENCH.md`）：

- 修复三个检索层缺陷后：C 命中 **6/20**（v0 工具 7/20），答案成本 ~1.1KB（v0 983B），C/A 比 0.91%；
- 修复前只有 2/20（BM25 无长度归一、无词形还原、markdown 标题按 symbol 权重计分）；
- 差距 1 题（q03/q16），如实保留；测试/文档 vs 源码排序边界是后续项。

### 7.2 图懒构建（修 v0.40 的构建回归）

- `buildIndex` 默认不再建图；`locira init/refresh --with-graph` 才在构建期建；
- `locira graph` / `locira impact --calls` / CI 步骤按需建图并写 `.locira/graph.json`（schema 3，digest 失效）；
- 实测（本工作区 21,278 文件）：全量构建 **28.9s**（含类型提取；v0.40 eager 图 34.6s），增量 refresh **6.1s**（v0.40 11.1s），首次建图 8.3s（含进程/加载索引），缓存命中 3.2s。

### 7.3 返回类型推断（类型感知补全）

- 索引新增 `fret`（函数显式返回类型）与 `vcalls`（`const x = fn(...)`）；
- `obj.method()` 的接收者类型可来自注解、`new T`、`as T`，或 `fn` 的返回类型（可按调用方 import 限定）；
- 成员可能继承自接口/基类，方法名不要求出现在类型文件里——类型唯一确定即连边；
- 本仓类型感知调用边 **250 → 11,774**；import 覆盖率保持 98.9%，弱调用仍默认跳过。
