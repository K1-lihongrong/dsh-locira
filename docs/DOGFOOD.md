# DOGFOOD：在真实仓库上跑完整产品链路

> 2026-12-10。目的：证明"整套东西在真实仓库上能跑通"，而不仅是单测。
> 命令均在 `E:\.vibe coding\dsh-Locira` 下执行；索引输出到临时目录（不污染目标仓库）。

## 目标仓库 1：deepseek-harness（18,866 文件 / 56 packages / 153MB）

| 步骤 | 命令 | 结果 |
|---|---|---|
| 全量建索引 | `locira init --root <repo> --out <tmp>` | 18,866 文件 / 60,649 symbols / 487 模块；索引 32.3MB；**28.3s** |
| 无变化刷新 | `locira refresh ...` | 复用 18,866、解析 0、**6.9s**；files/context/progress digest 与全量一致 |
| 检索 | `locira find "tool execution pipeline" --top 3` | 命中 `packages/core/tools/src/pipeline.ts:80-199`；清单 **105 token** |
| 影响 | `locira impact packages/core/tools/src/pipeline.ts --depth 1` | 2 个引用方（batch.ts、index.ts）；图 15,232 条相对边 |
| 约束检查 | `locira check` | ok=true（该仓库无 invariants.json） |
| 交接 | `locira progress` | **545 token / 1,906 字节**（预算 1,500） |
| CI 门禁 | `locira ci` | ok=true、drift=false |
| 自检 | `locira doctor` | ok=true（13 项检查全过） |

## 目标仓库 2：dsh-Locira 自己（72 文件）

| 步骤 | 结果 |
|---|---|
| init | 72 文件 / 237 symbols / 6 模块；索引 107KB；344ms |
| find "impact analysis reverse dependency" | 命中 `src/engine/impact.js`（清单 101 token） |
| impact src/engine/invariants.js | 第 1 层 7 个引用方（cli/build/impact/render/rules…） |
| ci | ok=true、drift=false |

## 结论

- 整条链路（init → refresh → find → impact → check → progress → ci → doctor）在两个规模差 260 倍的仓库上都跑通；
- 增量刷新的收益可量化（28.3s → 6.9s）；
- 交接页在 18k 文件仓库上 545 token，仍远低于 1,500 预算。

## 已知限制

- 索引产物**没有提交**到目标仓库（dogfood 用临时目录）；真实使用时应提交 `.locira/`（或只提交 files+modules+meta，见 DESIGN §2.5）。
- `check` 在没有 `invariants.json` 时只能空跑；真实约束需要先 `locira scaffold` 再审批。
- 模型级缓存验证仍需 API key（见 `docs/M0-STATUS.md`）。
