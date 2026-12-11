# Changelog

## 0.41.0 — 2026-12-11（检索回归修复 / 图懒构建 / 返回类型推断）

- **检索修复**：`find` 补上 BM25 文档长度归一、词形还原（splitWords→STOP→stem）、markdown 标题改按 `doc` 权重计分、声明名 idf 加权 + 导出加成、why 列出前 3 个命中声明名。检索基准从 2/20 回到 **6/20**（v0 工具 7/20），答案成本 ~1.1KB，详见 `docs/RETRIEVAL-BENCH.md`。
- **图懒构建**：`buildIndex` 默认不再构建依赖图（v0.40 每次 init/refresh 多付 3.6s）；新增 `locira init/refresh --with-graph`，`locira graph` / `impact --calls` / CI 按需建图并缓存（schema 3）。实测全量 28.9s、增量 6.1s（v0.40 分别为 34.6s / 11.1s）。
- **返回类型推断**：新增 `fret`（函数返回类型）与 `vcalls`（`const x = fn(...)`），`obj.method()` 的接收者类型可由返回类型推断；成员忽略方法存在性（继承/未提取情况），类型唯一即连边。本仓类型感知调用边 **250 → 11,774**。
- **缓存**：解析缓存 schema 9（新增 fret/vcalls 字段）；图缓存 schema 3。
- 测试：`node --test` 全绿（新增懒构建/返回类型推断断言）；真宿主 mock e2e 通过。
## 0.40.0 — 2026-12-11（调用精度 / 图缓存 / 别名 / 描述符 / CI）

- **CI 修复**：`locira.yml` 现在在 PR/push 上跑本仓 `npm run check` + `node --test`（Ubuntu/Windows 矩阵）、dogfood `init → ci（零 diff）→ check --gate`、图基准阈值（`--fail-under 90`）；不再 `npm i dsh-locira@0.34.0` 测旧包。
- **调用边精度优先**：默认只保留强连接（调用方静态 import 目标），弱连接跳过；抽样审计脚本 `scripts/audit-calls.mjs`（strong/weak/all）显示强连接 20/20 吻合、弱连接约 20% 可信，故默认排除；`--calls-all` 显式放宽。审计数据写入 `docs/GRAPH-PARITY.md` §6。
- **类型感知调用**：`obj.method()` 按显式类型（注解/`new T`/`as T`/参数与字段）消歧，且目标文件必须声明该方法（本仓 250 条）。
- **图缓存**：索引构建时写 `.locira/graph.json`（schema 2，`filesDigest` + `tsconfigDigest`），`impact --calls`/`locira graph` 复用；新增 `locira graph [--rebuild] [--json]` 与 `/locira 图`。
- **tsconfig 别名**：解析 `tsconfig.json`/`jsconfig.json` 的 `baseUrl`/`paths`（JSONC、`*` 模式），按最近作用域解析。
- **语言描述符**：新增 Lua / Bash / PowerShell（共 23 个）。
- **跨仓同类型**：同名包（多仓镜像）内同名同 kind 类型互连为 `same_type` 边（本仓 10 条）。
- **缓存正确性**：manifest 记录 `descriptorVersion`，描述符变化自动作废增量缓存；graph cache 带 schema + digest 失效。
- 测试：`node --test` 全绿（新增图形/别名/同类型/图缓存/新描述符断言）；真宿主 mock e2e 通过。
## 0.39.0 — 2026-12-11（依赖图追平：包名解析、调用边、置信度）

- **包名解析**：索引构建时收集 `package.json` / `Cargo.toml` / `go.mod` 的包名 → 目录映射（`meta.packages`，本仓 484 个包名）；解析 `@scope/pkg/sub` 时同时尝试 `exports`/`main`（含 `*` 子路径）与 `src/`/`lib/` 约定，并把 `lib/**` 构建产物回推到 `src/**` 源码。内部 import 覆盖率：DSH 41.5% → **99.1%**、本工作区 42.0% → **98.9%**、multiver 100%。
- **边置信度**：解析结果带 `EXTRACTED`（相对/描述符/包映射命中）/ `INFERRED`（扩展名回退）/ `AMBIGUOUS`（多候选，不连边）；`check`、`impact` 输出置信度分布；预检守卫对 `AMBIGUOUS` 不判（避免误拦）。
- **扩展名回退**：ESM TS 的 `import './x.js'` 能解析到 `x.ts/.tsx`、`mjs→mts`、`cjs→cts`。
- **非代码资源**：图片/字体/样式/媒体不再计入内部边（不进覆盖率分母）。
- **调用边**：语言无关词法提取（标识符 + `(`），减去本文件声明名后按「唯一符号名」解析成边（`INFERRED`；同名多定义算 `AMBIGUOUS`）。`locira impact <路径> --calls` 与 `/locira 影响 <路径> --calls` 可把调用关系纳入影响面（本仓 40,651 条、DSH 48,515 条）。
- **基准脚本**：`scripts/bench-graph.mjs`（`--calls`、`--build --repo`），在 DSH、multiver、本工作区三个索引上给出改前/改后对比；详见 `docs/GRAPH-PARITY.md`。
- **索引格式**：`files.jsonl` 新增可选 `calls` 数组；`meta.packages`/`packageCount`；增量缓存 schema 版本升到 4（旧缓存自动作废全量重建）。
- **与 Graphify 的差距（如实）**：语言覆盖 ~23 描述符 vs ~40 语言；调用边是词法级、无类型/接收者消歧；不支持框架接线与运行时 `observed` 边；无跨仓 `same_type_as`。详见 GRAPH-PARITY §4。
- 测试：`node --test` 全绿（新增 `test/graph.test.js`：包名/exports 映射、扩展回退、歧义不判、调用边、构建产出）；真宿主 mock e2e 通过。
## 0.38.0 — 2026-12-11（索引瘦身：files.jsonl 只留文件级信息）

- **索引格式变更（向后兼容读）**：`files.jsonl` 不再内联 `decls`/`exports`，声明只在 `symbols.jsonl`（现在包含全部声明：14 万条、含文本层 heading/key/section 与 tier-b）。文档类文件（`isDoc`，如 md）只写骨架字段（path/lang/bytes/lines）。检索 `loadIndex` 合并两份产物；旧索引缺 `symbols.jsonl` 时退回内联声明，跑一次 `/locira 刷新` 即升级。
- **增量缓存改成完整解析结果**：新增本机 `local/entries.jsonl`（不提交），增量刷新直接复用 entries（含 decls/doc/imports），不再从瘦身后的 `files.jsonl` 反推——零 diff / 复用语义不变。
- **预算指标换成可执行的每文件口径**：`meta.budget` 增加 `filesJsonlPerFileBytes` / `schemaFloorPerFileBytes` / `targets` / `meetsTargets`；面板「详情」显示 **清单 623B/文件 · 骨架 393B**（目标 ≤1.5KB / ≤400B），**面板不再显示任何比例型告警**。`meta.budget` 里的 `capPct/capBytes/exceedsCap/filesJsonlPctOfRepoSourceTokens` 一并删除——实验目录 12 个仓库的中位数是「files.jsonl 占源码 20.8%、骨架 3.6%」，这类比例对多文件仓库不可达，留着只会误导。
- **本仓实测**：`files.jsonl` 28.26MB → **13.13MB**（1,340B → 623B/文件），files+modules+meta 占源码 17.5% → **8.2%**；`symbols.jsonl` 18.7MB → 30.4MB（本机派生、不提交）；索引总量 47.4MB → 43.9MB。
- **检索不变**：find/show/check/impact、守卫、账本仍按同一职责工作；symbols 只在 `loadIndex` 合并，`show` 的声明数、`find` 的符号权重来源不变。
- 测试：`node --test` 全绿（155 项，新增/更新增量零 diff、per-file 预算、文档类骨架、客户端详情口径等断言）；真宿主 mock e2e 通过。

## 0.37.0 — 2026-12-11（交互优先：一键修好 + 变更即时生效）

- **面板只回答三个问题**：能不能用（状态）、值不值得信（构建时间 + 是否落后）、这次帮上我了吗（本会话计数）。静态指标（模块/符号/体积/token/预算/语言/规则/版本）收进「详情」折叠，仓库路径也从主视图移到详情。chip 保持原生药丸样式，索引落后时加一个琥珀色圆点。
- **动作零模型调用**：面板「初始化 / 立即刷新」改走 `binding.session.command('/locira 初始化' | '/locira 刷新')`，直接执行宿主斜杠命令；旧宿主才降级为 `session.prompt` 或复制命令。
- **`/locira 刷新` 真执行**：新增 `refreshRepo`（`buildIndex({incremental:true, writeSkill:false})`），并新增 `locira_refresh` 工具；未初始化给出可操作提示，只读仓库拒绝写盘（`locira_init`、`/locira 初始化` 一并补上只读守卫）。
- **变更即时生效**：`ensureIndex` 为每个索引目录记 `invariants.json`/`meta.json` 的 mtime，变了就丢弃缓存重载；`detectChange` 发现 digest 变化时同样清缓存。会话中批准规则、或在终端刷新索引后，**当前会话下一步即生效**，不再需要重启 DSH 或重新 init。
- **本会话计数进投影，并且来自会话日志**：`session.finds/tokens/guards/edits/refreshedAt` 由投影 `apply` 折叠事件得到（`locira_find` 调用与结果、`source.kind='locira'` 的注入、`edit|write`、`command/run` 的刷新），**不再依赖进程内存**——重启 DSH、恢复旧会话后仍能报出同一份计数；只有注入没有定位时显示「还没定位 · 注入 X token」。`builtAt` 变化（含终端刷新）以编辑基线让「落后」黄点归零，之后的编辑重新计数。
- **恢复的旧会话首帧有答案**：旧会话不会重新触发 `session/created`，现在投影状态带 `cwd`，`wire.view` 首次求值时同步探测一次（`stateVersion` 4），打开旧会话不再永久显示「本会话尚未上报」。
- **真开关**：`LOCIRA_DISABLED=1` 现在等价于禁用（无 C1、无工具、投影 `enabled:false`，只留 `/locira 状态｜帮助`）；`autoRefresh` 默认改为 `manual`，设置页与 CONFIG-zh 如实说明「预留，当前不自动写盘」。
- **投影视图扩展**：wire 增加 `builtAt/mode/stats/session`，`wire.summary` 仍为 `false`（不进 Session 摘要）。
- **「详情」里的成本指标说人话**：`预算` 改为「索引清单占源码 17.2%（设计上限 3%，已超）」，悬浮说明「files.jsonl ÷ 源码字节；超上限是覆盖率的结构性成本，单次检索仍只注入 ≈1KB」；`规则` 改为「1 条 · 草稿 1 · 未批准，不拦编辑」，悬浮说明批准命令。避免把内部预算口径/规则状态直接当成品名抛给用户。
- **chip 不再挤压相邻统计格**：读数改紧凑写法（`21.1k 文件`，精确值在 tooltip/面板标题）；宽度分配固定为「图标 + locira 永不缩、读数可截断」，pill `overflow:hidden`。此前窄窗口下 label 会被压成 0、读数溢出画到「上下文 / token 用量」上（就是截图里 `☰ · 21,085 文件` 直接贴住 `21%` 的原因）。
- **面板交互细化**：语义固定——「检索」只指模型主动调用 `locira_find`，注入 token 单独显示（「还没检索过 · 注入 148 token」）；布局变化（窗口缩放 / 会话宽度 / 输入框长高）时弹出面板自动收起，不再压住相邻 composer 控件；启动瞬间若投影基线早于插件注册，显示「尚未同步」并给出「同步」按钮（`/locira 状态`，零模型调用）。
- **规则重构成「给 Agent 用」的两层**：① 派生护栏——生成物（`dist/generated/vendor`、`@generated` 头）与 `.locira/` 产物被直接编辑时，编辑后提醒一次「改源头 / 用 /locira 刷新」，不拦、不需要批准；② 硬约束——scaffold 不再预置示例草稿，新增 `locira_propose_rule`（只写 draft，带 evidence/origin），批准只能在输入框发 `/locira 批准 <id>`（记录的 `verified_by` 是 OS 用户名）或终端 CLI；Agent 侧没有批准工具。新增 `/locira 规则` 列出草稿/生效状态。面板「详情」改为「N 条 · 生效 M · 待批准 K」+「生成物 N 个文件（编辑前提醒）」。
- **规则守护改成 opt-in + 一键开关**：默认 `guard.enabled=false`（规则文件保留但不参与预检）；面板新增「启用规则守护」按钮（启用后若已有可硬拦规则，再出现「改为硬拦」），对应 `/locira 开启规则｜硬拦规则｜关闭规则`，写入仓库 `locira/config.json`（进 Git、可审计），零模型调用；仓库配置优先于宿主配置并即时生效。顺手修了 `setRepoConfig` 同时设置 `enabled+mode` 时丢字段的 bug。投影视图新增 `guard:{enabled,mode}` 供面板展示。
- **规则管辖范围补齐/写明**：守卫现在也覆盖 `write` **新建文件**（整份内容算新增）；覆盖式 `write` 不判（避免把原有 import 误报成新增）。DESIGN §3.3 增加「管辖范围」表：只有 dependency 类规则有求值器；只检查索引内、可解析的 import（本仓 25.8%）；不覆盖删除/移动/动态 import/命令写入/CI。
- **文档漂移修复 + 守卫**：SKILL.md（两份）与 QUICKSTART 不再把 `show/impact/check` 写成工具（它们只有用户命令与 CLI）；DESIGN 中过期的产物名修掉；BOUNDARIES 不再手写测试数。新增 `test/capabilities.test.js`：从运行时注册表取真实工具名，校验文档里每个 `locira_*` 工具、每个 `LOCIRA_*` 环境变量都真实存在；SKILL 与注册表一致。
- 测试：`node --test` 全绿（新增 refresh 7 项、面板/命令通道 12 项、能力清单守卫 4 项）；真宿主 mock e2e 矩阵保持全 PASS。
- 已知未做：自动写盘刷新（`autoRefresh`）仍是预留，见 BOUNDARIES C7。

## 0.36.1 — 2026-12-11（L2 chip：修「永远检测中」+ 对齐原生统计格）

- **修「一直显示检测中」**：`locira` 投影的 `init` 读的是 `header.sessionId`，而 DSH 的 `SessionHeader` 只有 `id`——状态恒为 `{ sessionId: '' }`，`wire.view` 永远 `{ known: false }`，chip 因此永远停在「检测中」并劝人初始化。改为读 `header.id`，`stateVersion` 1→2（旧 checkpoint 作废重折叠）。
- **首帧就有答案**：新增 `probeIndexSync(root, indexDir)`（只读仓库级 `locira/config.json` 与索引 `meta.json`，绝不读 `files.jsonl`），挂在 `session/created` 的同步监听器上；打开历史会话不用先发一条消息就能显示「已索引 N 文件 / 未初始化」。`agent/pre-step`、`locira_init`、`locira_status`、`/locira 初始化｜状态` 再用真实加载结果刷新。
- **不重复发布**：投影每个提交事件推进 `rev`，让 `wire.view` 在事件边界重新求值；值没变时返回同一冻结引用，registry 的 `Object.is` 会抑制推送。
- **UI 与相邻统计格统一**：chip 收敛成原生 dock 药丸（12px / 20px 行高、`--dsw-radius-sm`、`--dsw-alias-label-tertiary`、悬停 `--dsw-alias-interactive-bg-hover`、14px `IconFlatListOutlineRegular`），`order` 1→10 排在「会话统计 / token 用量」之后；展开面板从 composer 上方通栏改为**锚定在 chip 上方的菜单面板**（`--dsw-specific-menu` + `elevation-prominent` + CSS 锚点与 `@position-try` 回退），portal 到 `body`；只有**确认未初始化**时才出现「一键初始化」，状态未知时不再诱导初始化。
- **样式表随插件卸载回收**：注入 `data-plugin="dsh-locira"` 的 `<style>`，经 `ctx.effect` 清理；`Tooltip`/图标缺失时降级，不把宿主整崩。
- **注入不再顶到用户眼前**：L1 引导、V0/V1 注入、C4 变更提醒、约束提醒全部改用 `source: { kind: 'locira', form: 'notice', summary }`。宿主按 `source.kind` 分类：只有 `'user'` 渲染成用户气泡，其余渲染成**一行折叠的「上下文注入 · locira」**（折叠行只显示一句 summary，展开才看全文）。v0.36.0 用 `kind:'user'` 注入，等于把一次性引导做成一条用户消息（真实反馈：「太吵了」）。
- **禁用时 chip 说「已禁用」**：投影注册前移到 `enabled` 早退之前（不写盘、不注入），`wire.view` 在禁用时返回 `{ known: true, enabled: false }`，不再永远 pending 并谎称「运行后会自动上报」。
- `inject.nudgeOncePerSession` 现在同时门控 L1 的未初始化引导（之前只门控 C3 那条，关不掉最吵的那条）；关掉即零引导。
- 其他收口：`wire.summary: false`（装饰性读数不进 Session 摘要）；`publishActivation` 值没变时复用旧冻结引用；`session/disposed` 清理旁路表；`probeIndexSync` 与 `loadRepoConfig` 一样试两个配置候选；面板开合改为组件本地 state（切会话不再自动弹开）。
- 测试 134/134（新增：注入来源非 user、禁用态、`session/disposed` 清理、`wire.summary`、第二个配置候选；client 用例断言禁用/未初始化/已索引三套按钮）。

## 0.36.0 — 2026-12-10（L2 一键初始化）

- 新增宿主工具 `locira_init`：scaffold + buildIndex，返回文件/模块/耗时（确定性，未初始化仓库可用）。
- 客户端面板「一键初始化」：经官方 client 契约 `ctx.get('sessions').binding(sessionId).session.prompt([...], 'queue')` 发送“调用 locira_init”的确定性指令；拿不到 sessions 服务时自动退化为复制 `/locira 初始化`。
- 真宿主 mock e2e 新增 `initTool` 场景：`locira_init` 被调用且仓库确实生成 `.locira/files.jsonl`。
- 测试 124/124。

## 0.35.0 — 2026-12-10（激活层 L0+L1）

- **C1 中性化**：不再断言「本仓有仓库记忆」；改为「若有 .locira 索引…没有则 /locira 初始化」（仍静态零变量）。
- **新增 `/locira 初始化`**：scaffold + buildIndex 一步完成（幂等，不覆盖已有 invariants/decisions）。
- **未初始化引导（L1）**：未初始化仓库首次 pre-step 注入一次性 nudge（约 40 token），引导 Agent 用 ask_user_question 询问用户，不自动初始化。
- **工具/命令可操作**：`locira_find`/`locira_status`/`/locira 状态` 在未初始化时返回「发送 /locira 初始化」而非报错。
- 测试：119/119（新增 activation 4 项）；真宿主 mock e2e 增加 `unmanaged` 场景（nudge 恰好一次、repo 不被写）。
- **L2 客户端 chip（MVP）**：`src/client.js` 在 `conversation.composer.dock`（order 1）显示 `locira · 未启用/已索引`；点击展开 `conversation.input.dock` 面板（未启用时一键复制 `/locira 初始化`）。
- host 侧新增 `locira` session projection（known/root/indexed/files）。
- 测试 121/121（新增 client 槽位注册、projection 注册 2 项）。
- 文档：DESIGN-v3 §16 激活设计。

## 0.34.1 — 2026-12-10（Trusted Publishing）

- 新增 `.github/workflows/publish.yml`：GitHub Release 触发，校验版本与 tag 一致 → 跑测试 → `npm publish --provenance`，用 OIDC 身份，无需仓库 secret。
- README 增加维护者发布流程。
- **实测**：v0.34.1 经 GitHub Release 自动发布成功，npm latest=0.34.1，带 provenance（sigstore logIndex 4332193732）。

## 0.34.0 — 2026-12-10（公开发布 + PR 投递实测）

- 创建公开仓库 https://github.com/K1-lihongrong/dsh-locira（main + tag v0.33.0）。
- 新增 CI 工作流骨架（workflow_dispatch）于 PR #1。
- locira pr-comment --post 实测成功：向 PR #1 投递 417 字节检查评论。
- 边界 A2（forge PR 投递）结案：当前通道是已登录的 gh CLI；DSH forge 层仍未接线。
- **npm 已发布**：`dsh-locira@0.34.0`（https://www.npmjs.com/package/dsh-locira，latest 指向 0.34.0）。registry 里另有一个 `0.0.0-stage` 占位版本，是 npm staged publish 机制留下的，不影响安装。


## 0.33.0 — 2026-12-10（PR 评论投递：dry-run 优先）

- `locira pr-comment --dry-run --repo <owner/name> --pr <N>`：只打印将执行的 `gh` 命令与评论正文，不触网。
- `locira pr-comment --post --repo <owner/name> --pr <N>`：用已登录的 `gh` 提交 PR 评论（stdin 传 body）；**必须显式 --post**，默认永不投递。
- 纯函数 `ghPrCommentArgs` 校验 repo/pr；测试 109/109。
- 说明：DSH forge 层（submitReview）仍未接线；当前用 gh CLI 作为投递通道，等价于"以你的 GitHub 身份发一条 PR 评论"，不涉及 push/merge。


## 0.32.0 — 2026-12-10（真实 provider 缓存 A/B）

- 新增 `scripts/e2e-real.mjs`：同一临时仓库、同一 prompt（依次 read 5 文件再总结），对比 baseline profile 与装插件 profile；从会话日志 `usage` 读 `inputTokens/cacheReadTokens`。
- 实测（真实 DeepSeek provider）：稳态缓存命中率 **96.62% → 96.78%**（装 Locira 后不降反在噪声内略升）；system 消息均 1 条；总 prompt token +5.0%（C1 + 工具 schema + 引导，大部分被缓存抵消）。
- 删除被取代的单会话脚本 `e2e-real-host.mjs`；`npm run e2e` 指向新脚本。
- 文档：M0-STATUS 增加 A/B 表；BOUNDARIES A1 结案；DESIGN §11 / README 同步。


## 0.31.0 — 2026-12-10（交接续跑会话的产出：C5/依赖解析统一）

> 本版改动由「从 docs/HANDOFF-LOCIRA-DEV.md 继续」的续跑会话完成，lead 复核后提交。

- **新增 src/engine/importpath.js**：唯一一份「import 说明符 → 仓库内路径」解析器；语言知识全部来自描述符 resolve 块（match/base/marker/sub/exts），引擎里零语言名。
- **C5 守卫**：import 抽取 = 描述符提取器 ∪ 通用正则（并集，不丢召回）；路径解析走共享模块；/** 规则可命中目录形态 import。
- **invariants.js**：删除手写 resolveRust()（违反 ADR-0001），resolveImport 改走描述符；evaluateDependencyRules 接受 descriptors。
- **impact / cli / runtime**：descriptors 贯穿（locira check、impact、/locira 检查 与 C5 同一套语言知识）。
- **rust.json**：新增 resolve 块；crate 根通过向上找 Cargo.toml 定位（实测 dsh-multiver 的 crate 在 src-tauri/，写死 src 会指错；指错比指不到更糟）。
- 测试：108/108（新增 8 项，覆盖 Go 块 import / 动态 import / Rust crate 路径 / 目录形态规则）。

## 0.30.0 — 2026-12-10（mock e2e 覆盖 C3 V1）

- mock 增加 `[READ]` 模式：返回一次 `read` 工具调用。
- 新场景 `assist=inline-b2` + read：断言 read 调用成功、且出现「模块摘要（自动，来自索引）」注入。
- 至此 **C1–C5 全部在真宿主（mock 模型）中有可回归验证**。
- 实测全矩阵 PASS（tool×3 / inline / guard-deny / guard-warn / c4 / readV1）。
- 文档：M0-STATUS 矩阵补 C3 行。

## 0.29.0 — 2026-12-10（mock e2e 覆盖 C4）

- mock server 支持 `MOCK_MUTATE_FILE/CONTENT`：处理首次请求时改写文件，模拟会话中途约束变更。
- 新增 c4 场景（`assist=inline-b2`）：断言第 2 个 step 的 pre-step 注入恰好 1 条「invariants.json 已变化」。
- 实测：全矩阵 PASS（tool×3 / inline / guard-deny / guard-warn / c4）。
- 修测试脚手架两坑：mock 变异 env 需放父进程（同进程）；ESM 不可用 `require`。
- 文档：M0-STATUS 矩阵补 C4 行。

## 0.28.0 — 2026-12-10（mock e2e 覆盖 C5 守卫）

- mock server 增加 `[EDIT]` 模式：返回一次 `edit` 工具调用（往 session.js 加 forbidden import）。
- 矩阵新增两场景：`guard=deny`（断言 tool/result 被标 error 且含"违反约束"）、`guard=warn`（断言编辑执行、且提醒注入）。
- 修真实 bug：`ToolExecution` 的入参字段是 `arguments` 而非 `args`——C5 守卫与 C3 touchedPath 改为两者兼容。
- 实测全绿：tool×3 / inline×1 / guard-deny×1 / guard-warn×1。
- 文档：M0-STATUS 矩阵、BOUNDARIES B1 更新。

## 0.27.0 — 2026-12-10（mock e2e 场景矩阵）

- `e2e:mock` 扩成矩阵：`assist=tool` ×3（断言无 V0、有工具调用）+ `assist=inline-b1` ×1（断言 V0 注入）。
- 修正 mock 行为：`locira_find` 工具调用改为**按会话**首个请求返回（此前只全局第一次）。
- 修正断言落点：C2 的 pre-step 注入记为 `user/message`（append），C3 记为 `agent/inbox/spliced`。
- 实测 PASS：tool 3/3、inline 1/1，全部 C1=1、system 消息=1、工具调用成功。
- 文档：M0-STATUS 增加矩阵表。

## 0.26.0 — 2026-12-10（真宿主 e2e：mock LLM）

- `scripts/mock-llm-server.mjs`：本地 OpenAI-compatible mock（第一次返回 `locira_find` 工具调用，第二次返回最终文本；支持流式/非流式）。
- `scripts/e2e-mock-host.mjs`：`--patch` 把 `llm-pi-ai` + `agent-default-model` 指向 mock，在隔离 profile 真跑多步会话；解码 `session.v4.jsonl.zstd`（多帧 zstd）并断言。
- 实测 PASS：`c1Messages=1 / systemMessages=1 / toolCalls=1 / toolResults=1 / injectedContexts=1 / assistantMessages=2`。
- 意义：**无需 API key** 验证了宿主契约（C1 单条、工具可用、注入只追加）；真实 provider 缓存命中仍需 key。
- 文档：M0-STATUS / BOUNDARIES A1 / DESIGN §11 同步更新；新增 `npm run e2e:mock`。

## 0.25.0 — 2026-12-10（规则可写：rules add / rm）

- `locira rules add --id <id> --kind <kind> --from <glob> --to <glob> [--conf] [--severity] [--reason]`：校验后写入 **draft**（强制，不能自批）。
- `locira rules rm <id>`：删除规则；两者均受只读模式约束。
- 修复：`saveRulesFile` 自动创建目录（此前首次 add 会 ENOENT）。
- 测试：100 项通过（新增参数校验、强制 draft、add/approve/rm 全流程、只读拒绝）。
- 实测：draft → 人工 approve → init → `check --gate` 退出码 1（1 条可硬拦违规）→ rm 清空。

## 0.24.0 — 2026-12-10（仓库配置被插件遵守）

- 插件按 agent 的仓库根读取 `locira/config.json`（mtime 缓存）：`indexDir`、`assist`、`guard.enabled/mode` 均按仓库生效；宿主 Config 作为默认。
- C2/C3/C4/C5 监听器改为始终注册、在回调里按「按 agent 生效配置」门控（仓库可开启 inline/guard，无需改宿主配置）。
- V0 hash/基线、引导、C4 基线均按目录/根隔离，多仓库互不影响。
- 测试：96 项通过（新增按仓库 assist 覆盖、按仓库 indexDir 生效）。
- 真实装载复验：无激活告警。

## 0.23.0 — 2026-12-10（真宿主正确性：按会话工作目录解析索引）

- 运行时改为用 `ctx.workingDirectory.get(agent.session)` 解析每个会话的索引目录（此前按进程 cwd，真实宿主里可能找错仓库）。
- 索引缓存与 C4 基线按目录隔离；C3 的 V1 去重 key 加目录前缀；无服务时回退进程 cwd。
- `/locira 刷新` 改为明确提示"用终端跑 locira refresh（插件不自动写盘）"。
- 测试：94 项通过（新增双仓库隔离、无服务回退）。
- 真实装载复验：无激活告警。

## 0.22.0 — 2026-12-10（文档-代码一致性）

- 新增 `test/cli-help.test.js`：解析源码里的命令分派，断言每个命令都出现在 `locira help`，且命令数与 BOUNDARIES 声明一致（当前 **19**）。
- `locira help` 补上 `locira help` 自身；BOUNDARIES/README/DESIGN 的命令数从 18 修正为 19。
- DESIGN §14 未决问题逐条给现状：缓存验证与 C5 契约 ✅ 已解决；交接价值 ❓ 仍开放（转真实试点）；跨仓库命中 🟡 开放（给缓解）；语义层/小仓库阈值 ✅ 已定。
- 版本对齐：package.json 0.20.0 → 0.22.0。
- 测试：92 项通过。

## 0.21.0 — 2026-12-10（历史跨归档展开）

- `ledger.js`：新增 `loadArchive` / `historyWithArchive`——按 `fold` 行的 `archive_ref` 展开归档 rev，与当前账本合并按 rev 升序，每行标 `source: ledger | archive:<file>`。
- `locira show --history` 与运行时 `/locira 看` 现在能看到折叠前的完整历史（实测：compact keep 1 后 rev 1–3 来自 archive、rev 4 来自 ledger，fold 标记保留）。
- 测试：91 项通过（新增归档展开断言）。
- 文档：BOUNDARIES C2 更新。

## 0.20.0 — 2026-12-10（版本/脚本对齐 + C4 仿真）

- 版本统一：`package.json` 0.20.0（与 CHANGELOG 对齐）；新增 `npm run sim / e2e / doctor / check`。
- `locira sim --with-change`：仿真中途改 `invariants.json` → C4 恰好一条提醒；两次独立仿真前缀链一致（用 pristine/work 目录复位保证可比性）。
- 文档：README 状态行、DESIGN §14 前两条未决问题标记为已解决。
- 测试：90 项通过（新增 C4 仿真场景）。

## 0.19.0 — 2026-12-10（仓库配置命令）

- `locira config [get|set]`：读写 `<root>/locira/config.json`（mode/indexDir/assist/guard），确定性 JSON。
- `indexDir` 成为 CLI 默认索引目录（init/refresh/ci 都遵守）；`mode=read-only` 拦截写命令。
- **逃生口**：只读模式下仍允许 `config set mode write`，否则会把自己锁死。
- 测试：89 项通过（新增配置持久化/归一化、CLI 往返、只读拒绝、indexDir 生效）。

## 0.18.0 — 2026-12-10（Rust 依赖解析 + 第三仓库 dogfood）

- `resolveImport` 支持 Rust `crate::/self::/super::` 模块路径（逐级截断到文件名/mod.rs），影响分析与依赖规则对 Rust 生效。
- 实测 dsh-multiver：`domain.rs` 直接引用方 0 → **10**，依赖边 189 → **243**；refresh 206/206 复用、227ms。
- `docs/DOGFOOD.md` 增加 Rust 仓库章节。
- 测试：86 项通过（新增 Rust 路径解析与反向图断言）。

## 0.17.0 — 2026-12-10（真宿主 e2e 脚本 + 依赖边修正）

- `scripts/e2e-real-host.mjs`：一键真宿主验证脚本（缺 key 时退出码 2 + 指引）；覆盖 C1 只出现一次、system 消息未改写、locira_find 被调用、会话正常结束。
- `locira check` 与 `locira pr-comment` 新增 `graphEdges/graphUnresolved`：显示真实依赖边数（此前为 0，因为只统计了规则求值过的边）。
- 测试：84 项通过。

## 0.16.0 — 2026-12-10（PR 评论生成器 + 快速上手）

- `src/engine/pr-comment.js`：确定性 PR 评论 markdown（结论表 / 违规明细 / 影响面 / 本地复现命令）；无时间戳。
- CLI `locira pr-comment [--target <路径>]`；实测在 18k 文件索引上输出正确影响面。
- 投递（`ctx.forge` → GitHub provider）**未接线**：需要 PR 上下文与 provider 凭据，本机无法验证，文档如实标注。
- `docs/QUICKSTART.md`：10 分钟装插件 → scaffold/approve/init → 日常命令 → 团队提交 → 退出。
- 测试：84 项通过（新增 PR 评论确定性/通过态/影响面/截断）。

## 0.15.0 — 2026-12-10（C5：预编辑守卫）

- 契约确认：`fs/edit-intent(target, actor, next)` 的 actor 即 ToolExecution（含 `args.file_path/old_string/new_string`），可对编辑内容做真实判定。
- `src/engine/guard.js`：从 new_string 抽 import（JS/TS/Py/Rust/C/#include），解析相对路径，匹配 **approved + E** 的依赖规则；**fail-open**（不确定就放行）。
- 运行时：`guard.mode=deny` 抛错阻止；`block` 在 post-execute 把编辑结果标失败并给纠正反馈；`warn` 追加一条提醒；默认 `guard.enabled=false`。
- 测试：81 项通过（新增 import 抽取、approved/E 门控、exempt、deny/warn/block、fail-open、开关）。

## 0.14.0 — 2026-12-10（C4：变更失效提醒）

- inline 模式下首个 `agent/pre-step` 建立基线（`invariants.json` digest + `meta.filesJsonlDigest`）。
- 会话中途约束文件或索引变化 → 尾部 append **恰好一条**提醒（列出变了什么 + 建议重新核对），随后静默；只 append 不改历史。
- tool 模式不注册 C4（保持"零自动正文注入"）。
- 测试：73 项通过（新增契约变更一次提醒、索引刷新一次提醒、tool 模式无 C4）。

## 0.13.0 — 2026-12-10（缓存安全仿真）

- `src/engine/cache-sim.js`：fake-ctx 多 turn 会话仿真；消息创建即 `Object.freeze`（改写会抛错）；输出前缀哈希链与预算统计。
- CLI `locira sim [--turns N] [--steps-per-turn M] [--assist ...]`：两次独立仿真对比，输出 `deterministic.chain/log/c1`。
- 实测：4 turn × 2 step → 3 条注入 / 122 token / maxStep 45；C1 只注册一次、hash 恒定；两次仿真前缀链一致。
- 测试：70 项通过（新增 10 步单 turn、4 turn 重注、tool 模式零注入、双跑一致）。

## 0.12.0 — 2026-12-10（Skill 落盘 + 只读模式）

- `locira init` 落盘项目级 Skill 到 `<repo>/.dsh/skills/locira/SKILL.md`（已存在不覆盖，`--no-skill` 跳过）；`.dsh` 加入索引排除目录。
- `src/engine/config-file.js`：读取 `<root>/locira/config.json` 或 `<indexDir>/config.json`；`mode: read-only` 或 `--read-only` 时拒绝写命令（退出码 3），读命令不受影响。
- CLI 未显式 `--root` 时由 `--index` 父目录推断仓库根（修复 rules/approve 找不到仓库配置的问题）。
- 测试：65 项通过（新增 skill 落盘/不覆盖/--no-skill、配置归一化、只读门禁）。

## 0.11.0 — 2026-12-10（C2：每 turn 首步 V0 注入）

- 契约来源：`@deepseek-ai/dsh-agent-instructions` 源码中的真实 `agent/pre-step` 用法（`({agent,messages,step,signal}, next)`，返回 `{...decision, messages}`）。
- inline-b1 模式：`step === 1`（每 turn 首步）注入 V0（≤240 token，按行截断）；内容 hash 去重，且每 3 个 turn 重注一次（防压缩后丢失）。
- reject 决策原样透传；tool 模式不注册 C2（只保留缓存观察器）。
- 测试：60 项通过（新增首步注入/预算/去重/重注/reject 透传/模式门控）。

## 0.10.0 — 2026-12-10（退出与自检）

- `src/engine/eject.js`：`locira eject` 默认 dry-run（退出码 2）；`--yes` 先目录复制备份（`.locira-backup-<时间>`）再删 `.locira/` 与 `.dsh/skills/locira/`。
- `src/engine/doctor.js`：`locira doctor` 校验 meta 可解析、files 行数=fileCount、files/context/progress digest 匹配、README 存在、账本可解析、invariants 可解析。
- 构建新增 `meta.filesJsonlDigest`（doctor/CI 用）。
- 测试：58 项通过（新增 doctor 健康/篡改检测、eject dry-run/确认删除）。

## 0.9.0 — 2026-12-10（交付物：规则审批 / 脚手架 / 可读说明）

- `src/engine/rules.js`：规则列出（状态/是否可硬拦）、按 id 覆盖、审批（**必须 --by 人类身份**，否则拒绝；conf 升级为 E）。
- CLI：`locira rules [--json]`、`locira rules approve <id> --by <名字>`（无 --by 退出码 2）、`locira scaffold`（生成 invariants.json / decisions.md 模板，不覆盖已有文件）。
- `src/engine/readme.js`：构建自动写入 `.locira/README.locira.md`（不装插件也能读的说明，静态、确定性）。
- 测试：53 项通过（新增审批权、规则排序、脚手架、README 静态性）。

## 0.8.0 — 2026-12-10（运行时注入 C3）

- `createRuntime` 注入 `createUserMessage`（宿主 factory，测试可替换）；新增 `tools/post-execute` 注入通道：
  - inline 模式（`assist=inline-b1/b2`）读/编辑文件后注入该模块 V1（≤200 token，模块级 hash 去重，会话总预算 ≤900）；
  - 一次性引导（`inject.nudgeOncePerSession`，默认开）每会话最多一条；
  - **只通过 `additionalContexts` 追加，绝不改写既有消息**（缓存安全）。
- V1 只在 inline 模式注入；默认 tool 模式只发一次引导，不注入正文。
- 测试：47 项通过（新增注入去重/预算/模式门控/只追加断言）。

## 0.7.0 — 2026-12-10（M3：交接与 CI 门禁）

- `src/engine/progress.js`：一页交接 `progress.md`（投影层，不含时间戳；章节：当前状态 / 最近变更 / approved 约束 / 未决决策 / 数据来源 / 继续时的约束）。**只写状态与约束，不写待办清单**（pilot 教训）。
- `decisions.md` 可选嵌入：不可重建的决策理由必须由人写并标 `unrecoverable`。
- 构建产物新增 `.locira/progress.md` + `meta.progressDigest`；实测 18k 文件仓库 **328 token**（预算 1,500）。
- CLI `locira progress [--write]`、`locira ci`（CI 门禁：无变化刷新零 diff + 约束校验，失败退出码 1）。
- 测试：42 项通过（新增 progress 确定性/章节/预算/decisions 嵌入/刷新稳定性）。

## 0.6.0 — 2026-12-10（M2 收口：账本与世代折叠）

- `src/engine/ledger.js`：append-only 账本（`upsert`/`rekey`/`fold` 行、rev、内容签名 sig、删除标记），无时间戳、确定性序列化。
- 构建时自动维护 `.locira/ledger.jsonl`（新增/修改/删除各记一行）。
- `locira show <路径> [--history]`：记录 + 历史（折叠后显示 fold 标记与归档文件）。
- `locira compact [--keep N]`：世代折叠到 `.locira/archive/ledger.gen<N>.jsonl`，**不改动有效状态**；输出 6 项验收字段（filesDigestUnchanged / contextDigestUnchanged / effectiveBefore/After / maxRevPreserved / archived）。
- 修复：二次折叠会丢弃上一代 fold 标记 → 历史断链；改为跨代保留。
- 测试：38 项通过（新增账本更新/幂等/折叠/历史/签名）。

## 0.5.0 — 2026-12-10（M2：影响分析）

- `src/engine/impact.js`：相对 import 依赖图（正向/反向）+ 反向 BFS（默认，确定性）+ `bestfirst`（0.5×自身词法 + 0.5×父分）+ 模块聚合 + 确定性渲染。
- CLI `locira impact <路径|模块> [--depth N] [--rank bfs|bestfirst] [--json]`；运行时 `/locira 影响`。
- 实测 deepseek-harness：15,232 条相对依赖边；`pipeline.ts` 影响 = batch.ts / index.ts（第 1 层）+ events/tests（第 2 层）。
- 测试：33 项通过（新增图、分层、深度限制、种子解析、bestfirst 确定性、聚合）。

## 0.4.0 — 2026-12-10（M1 收口：增量刷新）

- `build.js` 支持增量：`.locira/local/manifest.json`（size+mtime）复用未变更条目，只解析变更/新增；删除文件自动剔除；模块归属每次重算（package.json 变更也正确）。
- 产物与全量构建**逐字节一致**（files/modules/context）；实测 18,866 文件仓库：全量 26.6s → 增量 **7.0s**（100% 复用、0 解析）。
- 修复：`moduleOf()` 抽出并复用于增量条目，避免旧归属残留。
- 测试：27 项通过（新增 manifest、零变更零 diff、改/增/删与全量对账）。

## 0.3.0 — 2026-12-10（M1 约束层）

- `src/engine/invariants.js`：规则校验 + 状态机（draft/reviewing/approved/superseded/obsolete）+ **审批权**（仅 approved+E 可硬拦）+ 依赖规则求值（相对 import 解析、glob、exempt）。
- `src/engine/render.js`：V0/V1/context.md 确定性渲染 + digest（不含时间戳）。
- `locira init` 现在产出 `.locira/context.md` 与 `meta.contextDigest`；`locira check [--gate]` 输出违规并支持 CI 退出码。
- `/locira 检查` 可用（读 .locira/invariants.json 并报告违规）。
- 测试：23 项通过（新增规则状态机、glob、依赖求值、exempt、渲染确定性）。

## 0.2.0 — 2026-12-10（M1 起步：索引构建）

- 移植索引器：`src/engine/parse.js`（通用引擎，892 行，零语言名）、`descriptors.js`、`languages/*.json`（20 个描述符）、`build.js`（导出 `buildIndex()`）。
- **确定性构建**：去掉 generatedAt/buildMs 等易变字段；文件按路径排序；排除自有产物目录（`.locira`/`.tmp`/自定义 outDir）；meta 不再含随产物变化的诊断计数。三次构建 files/modules/meta 逐字节一致。
- **等价性验证**：在 deepseek-harness（18,866 文件）上与实验版索引器对比，文件/符号/模块/各语言声明数**逐项相同**（18,866 / 60,649 / 487）。
- CLI：`locira init` / `locira refresh`（当前全量重建），输出 filesJsonlDigest 供 CI 零 diff 断言。
- 测试：16 项通过（新增构建确定性、自索引排除、meta 无易变字段）。

## 0.1.1 — 2026-12-10（M0 装载）

- 仓库/展示名改为 **dsh-Locira**（npm 包名仍为小写 `dsh-locira`）。
- 修复 `cordis.patch.yml`：顶层数组 + `insert` 条目，`--dump-config` 可见。
- 修复 `apply` 返回值导致的 cordis `Invalid effect`；插件在隔离 profile 中激活成功。
- 新增 `docs/M0-STATUS.md`：装载证据 + CLI 凭据阻塞说明。

## 0.1.0 — 2026-12-10（M0 进行中）

- 引擎：`src/engine/search.js`（索引加载 + BM25 式打分 + 确定性清单渲染 + digest）。
- 配置：`src/config.js`（默认值 + 归一化 + 中文标签，非法值回退并给中文 warning）。
- 运行时：`src/runtime/create.js`（C1 静态片段、`locira_find`、`locira_status`、`/locira` 中文子命令、缓存指标）。
- 宿主入口：`src/index.js`（schemastery Config，中文描述，供设置页表单）。
- CLI：`locira find|status|digest`。
- 测试：13 项通过，含「C1 无数字」「10 步 pre-step 后 promptChangeCount=0」「禁用后零注册」。
- 文档：ADR-0003（宿主 peer 依赖）。

## 0.0.1 — 2026-12-10

- 仓库初始化：设计定稿（`docs/DESIGN-v3.md`）、配置对照、术语表、ADR、路线图、Skill 模板。
- 未包含可运行代码（M0 待开工）。

## 发布记录

- GitHub：K1-lihongrong/dsh-locira（public）
- npm：`dsh-locira@0.34.0`（public，https://www.npmjs.com/package/dsh-locira）
