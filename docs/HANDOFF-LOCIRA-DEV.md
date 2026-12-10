# 开发交接：dsh-Locira（任务级）

> 生成：2026-12-10；**同步到 v0.34.1（2026-12-10）**。这是**任务级交接**（人写，不是 .locira/ 的投影）。事实源是仓库与 git 提交；「决策记录」里的条目标了 unrecoverable: true，无法从代码自动重建。

## 0. 一句话

dsh-Locira = DSH 插件 + CLI：给编码 Agent 提供渐进式仓库记忆（低成本定位 → 最小读取 → 可选约束执行）。当前 **v0.34.1，public beta，已发 npm**（Trusted Publishing + provenance）；剩 DSH forge 层接线与真实团队试点，见第 1 节。

## 1. 当前状态

- 仓库：E:\.vibe coding\dsh-Locira，分支 main，工作区干净，与 origin/main 同步；
- 版本：package.json **v0.34.1**；npm latest = **0.34.1**（`npm view dsh-locira version`）；
- 公开仓库：https://github.com/K1-lihongrong/dsh-locira ｜ npm：https://www.npmjs.com/package/dsh-locira ；
- 测试：node --test **115/115**；npm run check 通过；
- 真宿主 e2e：npm run e2e:mock 矩阵全 PASS（tool×3 / inline-b1 / guard-deny / guard-warn / c4 / readV1）；
- 真实 provider 缓存 A/B：**96.62% → 96.78%**（装插件不降），system 消息均 1 条（`npm run e2e`）；
- 三仓 dogfood：deepseek-harness（18,866 文件）、自身（72）、Rust dsh-multiver（206）。

### 已完成（代码 + 验证）

| 层 | 内容 |
|---|---|
| 引擎 | 描述符驱动索引（892 行引擎 + 20 语言描述符）、确定性构建、增量刷新、impact（BFS/bestfirst）、invariants（状态机+审批权）、账本/折叠/归档历史、progress、**importpath（说明符→路径，C5 与 check 共用）** |
| 运行时 | 插件 C1–C5（静态提示 / V0 / V1 / 变更提醒 / 预编辑守卫） |
| CLI | 19 个子命令（init/refresh/find/impact/show/check/ci/compact/progress/rules/config/scaffold/doctor/eject/pr-comment/sim/status/digest/help） |
| 交付 | npm 发布（0.34.0 → 0.34.1 走 GitHub Release + Trusted Publishing，provenance）；PR 评论 `--dry-run/--post`（gh CLI）已实测；CI 工作流 |
| 文档 | DESIGN-v3、QUICKSTART、ADOPTION、BOUNDARIES、M0-STATUS、DOGFOOD、RELEASING、ADR×2、CI 模板 |

### 未闭环（都不是代码债）

1. **DSH forge 层接线**：PR 评论现在走**已登录的 gh CLI**（已验证，见 BOUNDARIES A2）。`ctx.forge.submitReview` 这条通道仍未接（需 forge-session 绑定 + provider 凭据）。
2. **真实团队仓库 alpha 试点**：没有外部团队/仓库的使用数据（按 `docs/ADOPTION.md` 做首周：只读 → inline-b1 → guard.warn）。
3. **真实任务中断续跑试点**：一页 `progress.md` 的「省多少 token」仍无真实数据（BOUNDARIES A3）。
4. **可选增强**：Rust 索引补 trait impl / derive / 属性宏（B2）；JS 描述符不抓裸 `import './x'`，需改描述符并重建索引。

## 2. 关键文件地图

| 路径 | 作用 |
|---|---|
| src/engine/build.js | 索引构建（确定性 + 增量 + 产物写入 + 项目级 Skill 播种） |
| src/engine/parse.js + languages/*.json | 语言无关解析引擎 + 描述符（`resolve` 块声明路径解析规则） |
| src/engine/search.js | 检索打分 + 清单渲染 |
| src/engine/invariants.js | 规则状态机/审批权/依赖求值（`resolveImport` 走 importpath） |
| src/engine/importpath.js | 唯一一份「import 说明符 → 仓库内路径」（语言知识来自描述符，引擎零语言名） |
| src/engine/guard.js | C5 编辑内容判定（描述符提取器 ∪ 通用正则） |
| src/engine/impact.js | 影响分析（BFS/bestfirst） |
| src/engine/ledger.js | 账本 + 世代折叠 + 归档展开 |
| src/engine/progress.js / render.js | 交接页 / V0/V1/context 渲染 |
| src/runtime/create.js | 插件运行时（C1–C5、工具、命令、按会话 cwd 解析索引） |
| src/cli.js | 19 个子命令 |
| scripts/e2e-mock-host.mjs | 真宿主 mock e2e 矩阵（无需 key） |
| scripts/e2e-real.mjs | 真实 provider 缓存 A/B（需 DEEPSEEK_API_KEY） |
| scripts/alpha-log.mjs | 真实任务试用记录：从会话日志自动抽用量，追加 `docs/alpha-log.jsonl`（`npm run alpha-log`） |
| docs/BOUNDARIES.md | 已知边界（先读这个再判断能不能上） |
| docs/RELEASING.md | 维护者发版流程（Trusted Publishing） |

## 3. 决策记录（unrecoverable: true）

1. **unrecoverable: true** — 索引器必须描述符驱动，而非每语言手写解析。依据：8 语言探针 hit@3 从 32.5% → 100%；加语言=加 JSON；引擎里 grep 语言名必须为 0。
2. **unrecoverable: true** — C1（系统提示片段）只放静态文案、零变量。依据：DSH 是前缀缓存，系统提示字节一变后面全废；v2 里写动态状态是错的。
3. **unrecoverable: true** — 注入只 append、不改写历史；C2/C3/C4/C5 在真宿主分别落成 user/message 与 inbox/spliced，两者都是追加。
4. **unrecoverable: true** — 只有 approved + E 规则可硬拦；rules approve 必须带 --by 人类身份，Agent 无默认批准路径。
5. **unrecoverable: true** — forge 只做生成器不接投递：拿不到 PR ref、没有 provider 凭据，写了也无法验证，不如不写。**（0.33.0 补充）** 该结论只针对 DSH forge 层；投递已用**已登录的 gh CLI** 打通（显式 `--post` 才发），DSH forge 层仍未接线。
6. **unrecoverable: true** — 用 mock LLM 做真宿主 e2e：无 key 也能验宿主契约（C1 一次/工具调用/只追加），但明确不宣称真实 provider KV 命中。**（0.32.0 补充）** 真实 provider A/B 后来用真 key 补齐：96.62%→96.78%。
7. **unrecoverable: true** — 不提交 .locira/symbols.jsonl（派生，约占 7pp）；只提交 files+modules+meta+context+progress+invariants+decisions+README。**（2026-12-10 复核：本仓暂不落地，原因如下）** `.locira/` 现在整目录被忽略、入库 0 文件。查过产物后确认「按 #7 直接入库」还缺前置条件：① `meta.json` 写入了 `repoRoot`（本机绝对路径，代码里没有任何读取方）→ 入库等于把本机路径写进历史且不可移植；② `meta.json` 的 `commit` 是构建时的 `git rev-parse HEAD`（同样无人读取）→ 提交索引后它天然永远比 HEAD 落后一个提交；③ `ledger.jsonl` 是本机追加状态，入库易冲突；④ 本仓实测索引占源码 token 的 **24.5%**（`meta.budget.exceedsCap: true`，工具自身预算规则是 3%）。**因此**：索引默认当作本机产物（`init` 即重建），暂不入库；若要落地 #7，先做「去掉 meta.repoRoot、明确 ledger 归属」再放开白名单，见 §4.5。
8. **unrecoverable: true** — 交付判断：~~内部 alpha，不是 GA~~ **已由 0.34.0/0.34.1 推翻**：npm 已发布（provenance），公开仓库与 CI 就绪，定位为 **public beta**。
9. **unrecoverable: true** — C5 与 `check`/`impact` 必须共用同一份说明符解析器（`src/engine/importpath.js`）。依据：0.31.0 之前 `invariants.js` 里有手写 `resolveRust()`，既违反第 1 条（引擎出现语言名），又让「check 判违规」与「C5 拦编辑」两套口径。
10. **unrecoverable: true** — 路径解析**宁可解析不到，也不许指错**：crate 根用索引里的 marker 文件（`Cargo.toml`）定位，找不到就 fail-open。依据：写死 `src` 时在 dsh-multiver（crate 在 `src-tauri/`）会把 `crate::x` 指到错误目录，误拦正常工作。

## 4. 下一步候选（按价值）

1. **真实仓库 alpha**：按 `docs/ADOPTION.md` 选一个团队仓库做首周（只读观察 → inline-b1 → guard.warn），拿真实使用数据（同时可回答 A3 的交接收益问题）。记数据不用手填：`npm run alpha-log -- add --task "<任务>"`（同一任务可用 `--arm baseline` 记对照臂），汇总看 `npm run alpha-log -- summary`；详见 ADOPTION §5.1。
2. **DSH forge 层接线**（可选，优先级低）：读 `dsh-experimental-forge-session` 拿 ChangeRequestRef，得到 headSha 后调 `submitReview(ref, {headSha, kind: "review", event: "commented", body: <pr-comment 输出>, comments: []})`；当前 gh 通道已够用。
3. **Rust 声明级索引增强**：`impl Trait for Type` 的 trait 归属、`#[derive(...)]`、`#[tauri::command]`（B2）；需动 decl 记录结构 → 先定 schema 再改。
4. **JS 描述符补裸 import**：改 `languages/javascript.json` 后需全量重建索引（产物 digest 会变）。
5. **`.locira` 入库**（已定：暂不做，先在下面这一步之后再说）：现状是索引不入库、由 `locira init` 重建。要落地决策 #7，按顺序做：① `build.js` 不再写 `meta.repoRoot`（无读取方，纯冗余 + 泄漏本机路径）；② 决定 `meta.commit` 与 `ledger.jsonl` 归属（前者建议保留但不要求与 HEAD 一致，后者建议入库，否则克隆后 `show --history` 是空的）；③ `.gitignore` 改成白名单（`.locira/*` + `!files.jsonl` 等），并确认无变化 `refresh` 仍零 diff。

## 5. 验证命令

~~~powershell
cd "E:\.vibe coding\dsh-Locira"
npm run check
npm test                      # 115/115
$env:DSH_HOME = "E:\.LLM-AGENTS\deepseek-harness\homes\i1"
npm run e2e:mock              # 真宿主 mock 矩阵，全 PASS
# 真实 provider（需 key）
$env:DEEPSEEK_API_KEY = "sk-..."
npm run e2e                   # 缓存 A/B：96.62% -> 96.78%
# 发版：见 docs/RELEASING.md（改版本号 → 打 tag → GitHub Release → 自动 publish）
~~~

## 6. 环境坑（踩过的）

- DSH_HOME 有两套：CLI/headless 走 E:\.LLM-AGENTS\deepseek-harness\homes\i1；桌面 GUI 走 C:\Users\Administrator\.dsh。mock e2e 用前者找会话日志。
- 桌面账号登录态不能给 headless 用：MISSING_CREDENTIAL（试过一次，模型调用前失败、零消耗）。
- dsh 命令包装器会强制覆盖 DSH_HOME；要换 home 必须直接调 versions/<ver>/node_modules/.bin/dsh.cmd。
- profile 依赖用 link: 才是改代码即生效；file: 是硬拷贝。
- 会话日志是 session.v4.jsonl.zstd，多帧拼接；解码需逐帧 zstd（脚本里有实现）。
- 沙箱：`workspace-write` 下若工作区 ACL 缺 `WRITE_OWNER`，所有工具会在启动前失败（`SetNamedSecurityInfoW failed (Win32 5)`）；此时把会话切「完全权限」继续，或按 acl 诊断技能修。
- 子进程可能拿不到 `C:\Windows\System32` 的 PATH（`icacls`/`where` 找不到），排查时用绝对路径。

## 7. 不要做的事

- 不要提交 `.locira/local/`（本机状态）与 `symbols.jsonl`（派生）；
- 不要在 mode: read-only 下调写命令（逃生口：`locira config set mode write`）；
- 不要绕过 `rules approve --by` 直接手改 approved；
- 不要发任何 PR 评论，除非显式 `locira pr-comment --post` 且你确实要发（默认永不投递）；不要 push/merge；
- 不要动用户的 desktop profile/凭据（探针 profile 用完即清理）；
- 不要把没实测的东西写成已验证：BOUNDARIES 的 ✅/🟡/❓ 必须与实测一致。
