---
name: locira
description: 仓库记忆检索（需先安装 dsh-Locira 插件并建好索引，不能单独使用）。当需要"不知道从哪下手""改这里会影响什么""这个模块有什么约束"时使用；用自然语言提问即可，调用 locira_find / locira_show / locira_impact。
---

# locira —— 仓库记忆

> 本 Skill 是 **[dsh-Locira](https://github.com/K1-lihongrong/dsh-locira)** 的配套说明，**不能单独使用**。
> 它只规定"什么时候、按什么顺序"调用 `locira_find` / `locira_show` / `locira_impact` 这些工具；
> **这些工具由 dsh-Locira 插件提供**（npm：`dsh-locira`）。没装插件、或本仓还没建过索引时，
> 这些工具根本不存在 —— 此时本 Skill 帮不上忙，请直接用 grep / 读文件。

## 先决条件（缺一不可）

1. **装插件**：`dsh plugin --profile <profile> add dsh-locira`（或 `add github:K1-lihongrong/dsh-locira`）；
2. **建索引**：在仓库里跑一次 `locira init`（之后用 `locira refresh` 增量更新）；
3. **确认**：仓库根下存在 `.locira/`，且工具列表里能看到 `locira_find`。

三者任一不满足时，不要假装用过索引，也不要编造"仓库记忆里说…"。

## 什么时候用

- 不知道该改哪个文件：「登录超时是在哪实现的？」→ `locira_find`
- 想知道某个模块的约束：「auth 模块有什么不能做的？」→ `locira_show`
- 评估改动影响：「改 src/api 会波及哪些模块？」→ `locira_impact`
- 想确认索引是否新鲜：「索引和源码对得上吗？」→ `locira_check`

## 怎么用

1. 先调 `locira_find("<自然语言问题>")`，拿到 3–5 条候选（符号 + 文件:行 + 一句理由）；
2. 需要细节再按候选里的行区间读源码，**不要整文件读**；
3. 只有需要完整记录/历史时才 `locira_show`。

## 不要

- 不要用它替代已知标识符的 grep（知道确切函数名时直接 grep 更快）；
- 不要把整份索引读进上下文（索引不是给人读的）；
- 结果标了 `lang_tier=b` 或 `stale` 时，置信度降低，需自己核对源码；
- 不要把本 Skill 单独复制到别的环境当"能力"用 —— 没有插件与索引，它只是文字。
