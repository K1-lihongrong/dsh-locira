# 落地指南（团队怎么真的用起来）

> 前置：已经看过 `QUICKSTART.md` 并能在自己仓库跑通 `init`。
> 本文讲**怎么在一个团队里推行**，以及**怎么判断值不值得继续**。
> 维护者的发版流程见 `RELEASING.md`（与采用者无关）。

## 1. 预期管理（先说清楚不承诺什么）

| 能承诺（有实测） | 不承诺 |
|---|---|
| 定位成本 ≈ grep 的 2–7%；失败也只花 6–7% | 命中率显著超过 grep（最好持平） |
| 语言通用：8 语言探针 100%，未知语言不崩 | 所有语言同等命中（取决于解析成熟度） |
| 缓存零破坏（设计 + 仿真；真宿主脚本就绪） | "读懂系统"式的语义理解 |
| 交接页 ≈300–600 token | 交接省多少 token（真实试点未做，见 BOUNDARIES A3） |

**判断标准**：如果团队里"找文件/问影响面"的时间占比很低，或仓库很小（<100 文件），投入产出比不高，可以先只跑 `locira check` 做约束门禁。

## 2. 提交物清单

进 Git（团队共享）：

```text
.locira/files.jsonl       # 索引主体
.locira/modules.json      # 模块聚合
.locira/meta.json         # schema/descriptor/source_commit/index_generation
.locira/context.md        # V0 模块概览（人/Agent 可读）
.locira/progress.md       # 一页交接（投影层）
.locira/invariants.json   # 约束规则（draft/approved）
.locira/decisions.md      # 不可重建的决策理由（人写）
.locira/README.locira.md  # 不装插件怎么读
.dsh/skills/locira/       # 项目级 Skill（init 自动落盘）
```

**不要提交**：

- `.locira/symbols.jsonl`——派生文件，占约 7pp 体积；
- `.locira/local/`——本机增量 manifest/缓存；
- `.locira/archive/` 可选（建议提交，保证历史可追溯）。

索引体积参考：18,866 文件仓库全量 32MB；只提交 files+modules+meta 是 **15.1% of source tokens**。小仓库按比例更高（per-file 固定开销）。
> ⚠ 若要把索引入库，注意 `meta.json` 里有两个「非便携」字段：`repoRoot`（构建机绝对路径，代码不读它）与 `commit`（构建时的 HEAD，提交后天然落后一个提交）。多人/多机协作时它们会产生无意义 diff 或泄漏本机路径——建议先去掉 `repoRoot`（见 HANDOFF 决策 #7）。本 Locira 仓库自己因此**不提交** `.locira/`，按 `init` 重建。

## 3. 装与建库（一次）

```powershell
# 每个开发者（或 CI）：
dsh plugin --profile <profile> add "link:<dsh-Locira 路径>"   # 开发版；发布版用 file:
cd <repo>
locira scaffold
locira rules add inv_xxx --kind forbidden_dependency --from "src/a/**" --to "src/b/**" --conf E --severity error
locira rules approve inv_xxx --by <维护者>                     # 只有人能批
locira init                                                    # 产出全部 .locira 产物 + 项目级 Skill
git add .locira .dsh/skills/locira && git commit -m "chore: locira index"
```

## 4. CI 门禁（模板见 `templates/github-actions-locira.yml`）

```yaml
- run: npx dsh-locira ci --root .          # 无变化刷新必须零 diff
- run: npx dsh-locira check --root . --gate  # approved+E 违规 → 非零退出
```

注意：`ci` 会构建/刷新本地索引再比对，要求 CI 里能复现同一份索引（同 Node/描述符版本）；`meta.descriptorVersion` 不一致时应视为"环境差异"，先对齐版本。

## 5. 指标采集（首周就够）

| 指标 | 怎么采 | 目标 |
|---|---|---|
| 定位成本 | 每次 `locira find` 的 `tokens`；对照一次 grep+读文件的字节数 | ≤ grep 的 30% |
| 失败成本 | 索引没命中后转 grep 的额外开销 | ≤ grep 的 15% |
| 陈旧率 | `locira check` 报的 stale/未解析边比例 | 持续下降 |
| 缓存稳定 | `locira sim` 的 `promptChangeCount=0`；真宿主用 e2e 脚本 | 0 |
| 规则质量 | approved / draft 比例；违规是否真违规 | 人工抽检 |

事件日志在 `.locira/local/events.jsonl`（本机、gitignored、可关）。
### 5.1 记录真实任务（alpha-log，不用手填）

跑完一个真实任务后，一条命令把这次会话的用量记下来——数字由脚本从 DSH 会话日志里自动抽取（token、缓存命中率、工具调用数、注入条数），你只需要给任务起个名字：

```powershell
npm run alpha-log -- add --task "修登录超时"                  # 用了 Locira 的会话（默认取最新会话）
npm run alpha-log -- add --task "修登录超时" --arm baseline   # 同一任务的 grep 对照臂
npm run alpha-log -- add --dry-run --task "先看看"             # 只打印，不写盘
npm run alpha-log -- list                                     # 不确定记哪一次？列最近的会话
npm run alpha-log -- summary                                  # 按臂平均 + 配对对比 + 告警
```

- 记录落在 `docs/alpha-log.jsonl`（纯文本、可 diff、随仓库提交）；
- **臂自动判定**：有 `locira_*` 工具调用或 `[locira]` 注入 → `locira` 臂，否则 `baseline`；可用 `--arm` 覆盖；
- **配对**：同一个 `--task` 名各记一次两个臂，`summary` 会给出 steps / 每步 prompt token / read 次数的 base→locira 对比；
- `summary` 还会告警三类问题：locira 臂但一次都没调用工具、缓存命中率异常、system 消息不是 1 条。

这填的正是 BOUNDARIES A3（交接收益）与 DESIGN §11「注入引用率」缺的那部分数据。

## 6. 回滚剧本（谁负责、何时）

| 级 | 触发 | 动作 | 负责人 |
|---|---|---|---|
| L0 禁用 | 发现注入干扰 Agent | `LOCIRA_DISABLED=1`（立即） | 当事开发者 |
| L1 只读 | 想暂停写操作 | `locira config set mode read-only` | 维护者 |
| L2 卸载插件 | 不再使用 | `dsh plugin --profile <p> remove dsh-locira` | 平台/工具负责人 |
| L3 清除产物 | 彻底退出 | `locira eject --yes`（先备份） | 维护者 |

**回滚不丢事实**：`.locira/` 是纯文本，任何一步都能 `git revert`；eject 有备份目录。

## 7. 首周试点（建议节奏）

| 天 | 做什么 | 观察 |
|---|---|---|
| D1 | 只建库 + 提交产物，不开任何注入（`assist: tool`） | 索引是否稳定、CI 是否零 diff |
| D2 | 让 1–2 个开发者用 `locira find/impact` | 命中率、转 grep 的比例 |
| D3 | 开 `assist: inline-b1`（每 turn 首步 V0） | token 增量、是否变吵 |
| D4 | 收集规则，开 `guard.mode: warn`（不拦） | 误报率 |
| D5 | 复盘：是否继续、是否开 `deny` | 用第 5 节指标做决定 |

**不要一次全开**：先只读观察，再加注入，最后才考虑拦截。

## 8. 角色分工

| 角色 | 职责 |
|---|---|
| 维护者 | 写/批规则（`rules add` + `approve --by`）、看 `progress.md`、跑 `compact` |
| 开发者 | 日常 `find/impact/show`；遇到索引过时跑 `locira refresh` |
| CI | `locira ci` + `check --gate` |
| Agent | 默认静默使用工具；不批规则、不写账本 |
