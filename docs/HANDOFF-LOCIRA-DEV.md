# 开发交接：dsh-Locira（任务级）

> 生成：2026-12-10。这是**任务级交接**（人写，不是 .locira/ 的投影）。事实源是仓库与 git 提交；「决策记录」里的条目标了 unrecoverable: true，无法从代码自动重建。

## 0. 一句话

dsh-Locira = DSH 插件 + CLI：给编码 Agent 提供渐进式仓库记忆（低成本定位 → 最小读取 → 可选约束执行）。代码开发已完成（v0.30.0），**内部 alpha 可用、未 GA**；未闭环项见第 1 节。

## 1. 当前状态

- 仓库：E:\\.vibe coding\\dsh-Locira，分支 main，工作区干净；
- 版本：package.json v0.30.0；
- 测试：node --test **108/108**；npm run check 通过；
- 真宿主 e2e：npm run e2e:mock 矩阵全 PASS（tool×3 / inline-b1 / guard-deny / guard-warn / c4 / readV1）；
- 三仓 dogfood：deepseek-harness（18,866 文件）、自身（72）、Rust dsh-multiver（206）。

### 已完成（代码 + 验证）

| 层 | 内容 |
|---|---|
| 引擎 | 描述符驱动索引（892 行引擎 + 20 语言描述符）、确定性构建、增量刷新、impact（BFS/bestfirst）、invariants（状态机+审批权）、账本/折叠/归档历史、progress |
| 运行时 | 插件 C1–C5（静态提示 / V0 / V1 / 变更提醒 / 预编辑守卫） |
| CLI | 19 个子命令（init/refresh/find/impact/show/check/ci/compact/progress/rules/config/scaffold/doctor/eject/pr-comment/sim/status/digest/help） |
| 文档 | DESIGN-v3、QUICKSTART、ADOPTION、BOUNDARIES、M0-STATUS、DOGFOOD、ADR×2、CI 模板 |

### 未闭环（外部依赖，不是代码债）

1. **真实 provider 的缓存命中 A/B**：方法已确认（会话日志 usage.cacheReadTokens/inputTokens；本会话基线命中率 99.52%）；缺 DEEPSEEK_API_KEY。桌面账号登录态在 headless 里不被认（MISSING_CREDENTIAL，模型调用前失败、零消耗）。
2. **forge PR 投递**：生成器 locira pr-comment 已测；缺「当前 PR 的 ref 来源（forge-session 绑定）+ GitHub provider 凭据」。
3. **真实仓库 alpha 试点**：没有团队/仓库使用数据。

## 2. 关键文件地图

| 路径 | 作用 |
|---|---|
| src/engine/build.js | 索引构建（确定性 + 增量 + 产物写入） |
| src/engine/parse.js + languages/*.json | 语言无关解析引擎 + 描述符 |
| src/engine/search.js | 检索打分 + 清单渲染 |
| src/engine/invariants.js | 规则状态机/审批权/依赖求值 |
| src/engine/guard.js | C5 编辑内容判定 |
| src/engine/impact.js | 影响分析（BFS/bestfirst） |
| src/engine/ledger.js | 账本 + 世代折叠 + 归档展开 |
| src/engine/progress.js / render.js | 交接页 / V0/V1/context 渲染 |
| src/runtime/create.js | 插件运行时（C1–C5、工具、命令、按会话 cwd 解析索引） |
| src/cli.js | 19 个子命令 |
| scripts/e2e-mock-host.mjs | 真宿主 mock e2e 矩阵 |
| docs/BOUNDARIES.md | 已知边界（先读这个再判断能不能上） |

## 3. 决策记录（unrecoverable: true）

1. **unrecoverable: true** — 索引器必须描述符驱动，而非每语言手写解析。依据：8 语言探针 hit@3 从 32.5% → 100%；加语言=加 JSON；引擎里 grep 语言名必须为 0。
2. **unrecoverable: true** — C1（系统提示片段）只放静态文案、零变量。依据：DSH 是前缀缓存，系统提示字节一变后面全废；v2 里写动态状态是错的。
3. **unrecoverable: true** — 注入只 append、不改写历史；C2/C3/C4/C5 在真宿主分别落成 user/message 与 inbox/spliced，两者都是追加。
4. **unrecoverable: true** — 只有 approved + E 规则可硬拦；rules approve 必须带 --by 人类身份，Agent 无默认批准路径。
5. **unrecoverable: true** — forge 只做生成器不接投递：拿不到 PR ref、没有 provider 凭据，写了也无法验证，不如不写。
6. **unrecoverable: true** — 用 mock LLM 做真宿主 e2e：无 key 也能验宿主契约（C1 一次/工具调用/只追加），但明确不宣称真实 provider KV 命中。
7. **unrecoverable: true** — 不提交 .locira/symbols.jsonl（派生，约占 7pp）；只提交 files+modules+meta+context+progress+invariants+decisions+README。
8. **unrecoverable: true** — 交付判断：当前是内部 alpha，不是 GA。理由：未闭环三项 + 未发布 npm + DSH 仍 rc。

## 4. 下一步候选（按价值）

1. 拿到 DEEPSEEK_API_KEY 后跑 npm run e2e（真宿主、真实模型）→ 用会话日志 usage.cacheReadTokens/inputTokens 对比开/关 Locira，确认命中率不降、system 消息只在压缩时变化。
2. 接 forge：读 dsh-experimental-forge-session 拿 ChangeRequestRef，得到 review 的 headSha 后调 submitReview(ref, {headSha, kind:'review', event:'commented', body: <pr-comment 输出>, comments: []})；先用 guard 关、只在手动命令里触发。
3. 选一个真实仓库按 docs/ADOPTION.md 做首周 alpha（只读观察 → inline-b1 → guard.warn）。
4. 可选增强：C5 从 new_string 文本启发式升级为「重算受影响文件的依赖」；Rust 索引补 trait impl/属性宏。

## 5. 验证命令

~~~powershell
cd "E:\.vibe coding\dsh-Locira"
npm run check
npm test                      # 108/108
$env:DSH_HOME = "E:\.LLM-AGENTS\deepseek-harness\homes\i1"
npm run e2e:mock              # 真宿主 mock 矩阵，全 PASS
# 真实 provider（需 key）
$env:DEEPSEEK_API_KEY = "sk-..."
npm run e2e
~~~

## 6. 环境坑（踩过的）

- DSH_HOME 有两套：CLI/headless 走 E:\\.LLM-AGENTS\\deepseek-harness\\homes\\i1；桌面 GUI 走 C:\\Users\\Administrator\\.dsh。mock e2e 用前者找会话日志。
- 桌面账号登录态不能给 headless 用：MISSING_CREDENTIAL（试过一次，模型调用前失败，零消耗）。
- dsh 命令包装器会强制覆盖 DSH_HOME；要换 home 必须直接调 versions/<ver>/node_modules/.bin/dsh.cmd。
- profile 依赖用 link: 才是改代码即生效；file: 是硬拷贝。
- 会话日志是 session.v4.jsonl.zstd，多帧拼接；解码需逐帧 zstd（脚本里有实现）。

## 7. 不要做的事

- 不要提交 .locira/local/（本机状态）与 symbols.jsonl（派生）；
- 不要在 mode: read-only 下调写命令（逃生口：locira config set mode write）；
- 不要绕过 rules approve --by 直接手改 approved；
- 不要向 forge/GitHub 发任何东西，除非明确配置 provider 且有 PR 上下文；
- 不要动用户的 desktop profile/凭据（本次探针 profile 已清理）。
