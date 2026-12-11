# 快速上手（10 分钟）

> 目标：把 Locira 装好、在仓库里建库、让 Agent 用上、并且随时能干净退出。

## 0. 前置

- Node 22.19+（或 24+）；
- DSH 0.2.2-rc 系列；
- 一个真实仓库（建议先拿中等规模仓库试，不要一上来用十万行单仓）。

## 1. 装插件（开发版用 link，发布版用 file）

```powershell
# 建一个隔离 profile（不会影响你日常用的 desktop profile）
dsh --profile locira-dev --from-default-profile headless --dump-config | Out-Null
dsh plugin --profile locira-dev add "link:<你的 dsh-Locira 路径>"
```

`file:` 是硬拷贝（改代码不生效）；`link:` 适合开发。

## 2. 建库（3 条命令）

```powershell
cd <你的仓库>
locira scaffold                       # 生成 .locira/invariants.json + decisions.md 模板
# 写一条新规则（draft，不能被 Agent 自批）：
locira rules add inv_auth_no_pay --kind forbidden_dependency \
  --from "src/auth/**" --to "src/pay/**" --conf E --severity error --reason "权限边界"
locira rules approve inv_auth_no_pay --by 你的名字   # 审批（必须由人）
locira init                           # 建索引 + context.md/progress.md/README.locira.md + 项目级 Skill
```

## 3. 日常怎么用

Agent 侧（默认静默工具型）：

- 需要定位："登录超时在哪实现的？" → 模型调 `locira_find`，拿到 3–5 条候选（文件:行 + 理由，约 1KB）；
- 需要影响面 / 模块约束 / 索引校验：模型**没有**对应工具，请你在输入框发 `/locira 影响 <路径>`、`/locira 看 <路径>`、`/locira 检查`（或终端 CLI）；
- 索引陈旧：面板点「立即刷新」，或发 `/locira 刷新`（增量、只写 `.locira/`、零模型调用）；模型也可调 `locira_refresh`。

人侧（中文口令）：

```powershell
locira config set assist inline-b1   # 可选：让 Agent 每 turn 首步看到模块概览
locira find "登录超时"            # 或 /locira 找 登录超时
locira refresh                    # 或 /locira 刷新（面板「立即刷新」同一路径）
locira impact src/api --depth 2 --calls   # 含调用边（默认强连接；--calls-all 放宽）
locira graph                              # 依赖图缓存统计（import + 调用边 + 置信度）
locira show src/auth/session.js --history
locira check --gate               # CI 用
locira progress                   # 一页交接（约 300–600 token）
```

## 4. 团队怎么共享

- 提交 `.locira/{files.jsonl,modules.json,meta.json,context.md,progress.md,invariants.json,decisions.md,README.locira.md}`；
- **不要提交 `symbols.jsonl`**（派生，占 7pp 体积）与 `.locira/local/`（本机增量状态）；
- CI 跑 `locira ci`：无变化刷新必须零 diff，规则违规按 `--gate` 退出。

## 5. 不想用了

| 级 | 做法 | 结果 |
|---|---|---|
| 临时禁用 | `LOCIRA_DISABLED=1` | 不注入、不注册工具，产物不动 |
| 只读 | `locira/config.json` 写 `{"mode":"read-only"}` | 写命令退出码 3 |
| 卸载插件 | `dsh plugin --profile <p> remove dsh-locira` | 插件消失，产物仍可读 |
| 清除产物 | `locira eject --yes` | 先备份再删 `.locira/` 与项目级 skill |

## 6. 常见问题

- **索引占多大？** 18,866 文件的仓库：全部产物 32MB；只提交 files+modules+meta 是 15.1% of source tokens。
- **首次建库多久？** 18.9k 文件全量 ~28s；无变化 refresh ~7s。
- **Agent 真的会用吗？** 默认模式只放一行静态提示 + 工具；若想更主动，把 `assist` 调成 `inline-b1`（每 turn 首步给 V0）或 `inline-b2`（读后给 V1）。
- **会不会破坏缓存？** C1 零动态内容、注入只追加；本地可用 `locira sim` 复现证据（真宿主 e2e 需 API key）。
- **规则谁来批？** `locira rules approve` 必须带 `--by <人>`，Agent 没有默认批准路径。
