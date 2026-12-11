# 检索回归基准（v0.41）：0.40 find vs v0 检索工具

> 目的：0.38 把声明从 `files.jsonl` 移到 `symbols.jsonl` 后，`find` 的召回来源变了；本轮在**同一仓库、同一 20 题、同一预算**下重新测量，确认是否退化。

## 方法（可复现）

- 仓库：`实验/deepseek-harness`（commit `da0d9842`，与 v0 基准同一 commit）
- 题库：`实验/questions/questions.json`（20 题：K 7 / S 7 / M 6）
- harness：`实验/harness/measure.mjs`（A 组 git grep 三轮；C 组 `find --budget 300 --top 5` → 按 find 排序切前 1 名）
- 0.40 工具：`实验/locira-40/tools`（薄壳，调用本插件 `src/engine/search.js` 的 `find`）
- 运行：

```powershell
cd 实验
# 按 实验/locira-40/tools 顶部注释，把索引指向 0.40 索引（18,913 文件）、仓库指向 deepseek-harness
node harness/measure.mjs --questions questions/questions.json --repo deepseek-harness \
  --tools locira-40/tools --out results-40/n1d --slice-top 1
```

## 结果（C 组 = find + 切 1 段）

| 指标 | v0 检索工具 | 0.40 find | 差异 |
|---|---:|---:|---:|
| C 命中 | **7/20** | **6/20** | −1 |
| K 类命中 | 5/7 | 4/7 | −1 |
| S 类命中 | 0/7 | **1/7** | +1 |
| M 类命中 | 2/6 | 1/6 | −1 |
| C 命中题 bytesToAnswer | 983 B | 1,086 B | +10% |
| C/A bytesToAnswer 比（配对题） | 1.61% | **0.91%** | 更省 |
| C 均值墙钟 | 1.8 s | 2.7 s | +0.9 s（find 每次加载索引） |
| A 组命中（对照） | 6/20 | 6/20 | 0 |

逐题命中（0.40）：`q01 q04 q05 q07 q13 q17`（q13 是 v0 没命中、0.40 新增；q03/q16 是 v0 命中、0.40 未命中）。

## 过程中发现并修掉的真问题

0.40 最初一轮实测只有 **2/20** 命中，定位到三个检索层缺陷并修复：

1. **BM25 缺文档长度归一**：长文件（测试/文档）系统性压过短源码文件；
2. **分析器未做词形还原**：execution/execute、provider/provides 无法归一（现 `splitWords → STOP → stem`，与 v0 工具同口径）；
3. **markdown 标题按 symbol 权重计分**：README/笔记压过源码；现标题进 `doc` 字段（权重 1.5），并给声明名加 idf 加权与导出加成；why 里给出前 3 个命中声明名。

修复后从 2/20 → 6/20（成本 ~1KB），仍比 v0 少 1 题命中（q03/q16），这是本轮如实保留的差距。

## 结论与边界

- 检索层不再有 0.38 布局变更带来的**大幅**退化；命中与成本都在 v0 同一量级（−1 题，答案成本 1KB 级）。
- 剩余差异集中在「测试/文档 vs 源码」的排序边界；继续追平需要更细的字段建模（如按目录/模块先验），本轮不做。
- 样本 20 题、单一仓库，只作为回归信号，不当产品收益证明。
