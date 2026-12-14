# 路线图

| 里程碑 | 内容 | 退出标准 |
|---|---|---|
| **M0 骨架 + 缓存测试** | 插件骨架（C1 静态 + `locira_find` 工具 + CLI 骨架）、`prompt-stability` 自检 | `promptChangeCount == 0`、连续 ≥10 步 C1 哈希恒定 |
| **M1 契约层** | init/refresh/check、invariants 状态机、V0/V1 渲染、renderDigest CI | 真实仓库 init 通过；无变化 refresh 零 diff |
| **M2 折叠 + impact** | 世代折叠、impact（BFS + bestfirst）、`show --history` | 折叠 6 项验收全过 |
| **M3 交接 + CI** | 一页 progress（投影 + 半事实源）、forge PR 评论 | 真实任务中断后续跑成功 |

## 当前状态（v0.34.1）

| 里程碑 | 状态 | 验收证据 |
|---|---|---|
| M0 骨架 + 缓存测试 | ✅ | C1 静态、`locira_find`/`locira_status`、`/locira` 中文子命令；`promptChangeCount == 0`；真宿主 mock 矩阵 |
| M1 契约层 | ✅ | 索引与实验版在 18,866 文件仓库逐项等价（18,866/60,649/487）、三次构建字节级确定；增量刷新 26.6s → 7.0s 且产物逐字节一致；约束层 + `check [--gate]` + V0/V1 渲染 |
| M2 折叠 + impact | ✅ | 反向 BFS + bestfirst（18k 仓库 15,232 条依赖边）；账本 `show --history`；世代折叠 6 项验收全过 |
| M3 交接 + CI | 🟡 | `progress.md`（实测 328 token）+ `locira ci` 门禁完成；PR 评论生成器 + `--post` 投递（gh CLI）已实测。**剩余**：DSH forge 层接线、真实任务中断续跑试点 |

0.31.0–0.34.1 的增量（不在上表里程碑内）：C5 与 `check`/`impact` 的依赖解析统一到 `src/engine/importpath.js`；真实 provider 缓存 A/B（96.62%→96.78%）；npm 发布 0.34.1（Trusted Publishing + provenance）。逐步见 `CHANGELOG.md`，边界见 `docs/BOUNDARIES.md`。

## 下一步开发计划（v0.42.0，已确认、未开始）

**会话启动 / 上下文压缩后主动调用 Locira**（激活率）：默认 soft 注入启动卡与压缩后卡片，hard 模式 opt-in（仅拦 edit/write）；压缩检测先探针、再按 A/B/C 三档回退；配套 `usage-audit.mjs` 度量 M1–M5。完整计划、已确认决策与验收标准见 [`docs/PLAN-ACTIVATION.md`](PLAN-ACTIVATION.md)。
