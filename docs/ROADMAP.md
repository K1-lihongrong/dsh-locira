# 路线图

| 里程碑 | 内容 | 退出标准 |
|---|---|---|
| **M0 骨架 + 缓存测试** | 插件骨架（C1 静态 + `locira_find` 工具 + CLI 骨架）、`prompt-stability` 自检 | `promptChangeCount == 0`、连续 ≥10 步 C1 哈希恒定 |
| **M1 契约层** | init/refresh/check、invariants 状态机、V0/V1 渲染、renderDigest CI | 真实仓库 init 通过；无变化 refresh 零 diff |
| **M2 折叠 + impact** | 世代折叠、impact（BFS + bestfirst）、`show --history` | 折叠 6 项验收全过 |
| **M3 交接 + CI** | 一页 progress（投影 + 半事实源）、forge PR 评论 | 真实任务中断后续跑成功 |

## 当前状态

- ✅ 设计定稿（`docs/DESIGN-v3.md`）
- 🟡 M0 进行中：C1 静态 + `locira_find`/`locira_status` + `/locira` 中文子命令 + CLI + 13 项单测（含 `promptChangeCount == 0`）
- ✅ M0：真实 profile **激活已验证**；模型级端到端被 CLI 凭据阻塞（见 `docs/M0-STATUS.md`）
- 🟡 M1：索引构建已移植（`src/engine/{parse,descriptors,build}.js` + 20 描述符），CLI `init/refresh` 可用；**与实验版在 18,866 文件仓库上逐项等价**（18,866/60,649/487）；三次构建字节级确定。
- ✅ M1 约束层：`src/engine/invariants.js`（状态机 + 审批权 + 依赖规则求值）、`src/engine/render.js`（V0/V1/context.md + digest）、`locira check [--gate]`、`/locira 检查`。
- ✅ M1（收口）：增量刷新（`.locira/local/manifest.json`，size+mtime 复用）；无变化时 18,866 文件全复用、**产物与全量构建逐字节一致**，耗时 26.6s → **7.0s**。M1 全部完成。
- ✅ M2（收口）：`impact` 完成（反向 BFS + bestfirst、18k 文件仓库 15,232 条依赖边）；账本 `src/engine/ledger.js`（upsert/rekey/fold、rev、sig）+ `locira show --history` + `locira compact` 世代折叠（6 项验收：filesDigest/contextDigest 不变、有效记录数不变、maxRev 保留、fold 标记跨代保留、二次折叠 no-op）。
- 🟡 M3：一页 `progress.md` 完成（投影层、decisions.md 嵌入、实测 **328 token**）；`locira ci` 门禁完成（无变化刷新零 diff + 约束校验，失败退出码 1）。剩余：`ctx.forge` PR 评论（依赖缓存 e2e 凭据）、真实任务中断续跑试点
