---
name: locira
description: 仓库记忆检索（需先安装 dsh-Locira 插件并建好索引，不能单独使用）。当需要"不知道从哪下手""改这里会影响什么""这个模块有什么约束"时使用；用自然语言提问即可，调用 locira_find（定位）/ locira_status（索引状态）/ locira_init（建索引）/ locira_refresh（增量刷新）/ locira_propose_rule（把一条约束记成草稿）。
---

# locira —— 仓库记忆

> 本 Skill 是 **[dsh-Locira](https://github.com/K1-lihongrong/dsh-locira)** 的配套说明，**不能单独使用**。
> 它只规定"什么时候、按什么顺序"调用插件提供的工具：
> **`locira_find` / `locira_status` / `locira_init` / `locira_refresh` / `locira_propose_rule`**（由 dsh-Locira 插件提供）。
> 没装插件、或本仓还没建过索引时，这些工具根本不存在 —— 此时本 Skill 帮不上忙，请直接用 grep / 读文件。

## 先决条件（缺一不可）

1. **装插件**：`dsh plugin --profile <profile> add dsh-locira`（或 `add github:K1-lihongrong/dsh-locira`）；
2. **建索引**：在仓库里跑一次 `locira init`（之后用 `/locira 刷新` 或 `locira refresh` 增量更新）；
3. **确认**：仓库根下存在 `.locira/`，且工具列表里能看到 `locira_find`。

三者任一不满足时，不要假装用过索引，也不要编造"仓库记忆里说…"。

## 什么时候用

- 不知道该改哪个文件：「登录超时是在哪实现的？」→ `locira_find`
- 想确认索引是否新鲜：「索引和源码对得上吗？」→ `locira_status`
- 未初始化 / 索引陈旧：→ `locira_init`（首次）或 `locira_refresh`（增量，只写 `.locira/`，受只读约束）
- 用户明确说「这个不许做」且同意记录下来：→ `locira_propose_rule` 记成**草稿**（不会拦编辑）；
  之后请用户在输入框发 `/locira 批准 <id>` 才会生效。**Agent 不能批准规则。**
- 想看模块约束、影响面、索引校验：**这些不是插件工具**。请让用户在输入框发送
  `/locira 看 <路径>`、`/locira 影响 <路径>`、`/locira 检查`、`/locira 规则`（或由用户跑 CLI）。

## 怎么用

1. 先调 `locira_find("<自然语言问题>")`，拿到 3–5 条候选（符号 + 文件:行 + 一句理由）；
2. 需要细节再按候选里的行区间读源码，**不要整文件读**；
3. 需要完整记录 / 历史时，请用户运行 `/locira 看 <路径>`。

## 不要

- 不要用它替代已知标识符的 grep（知道确切函数名时直接 grep 更快）；
- 不要把整份索引读进上下文（索引不是给人读的）；
- 不要自己批准规则，也不要把 `locira_propose_rule` 当审批用——它只写草稿；
- 不要手改 `.locira/` 里的产物：索引用 `/locira 刷新` 重建；规则用 `/locira 规则` / `/locira 批准`；
- 结果标了 `lang_tier=b` 或 `stale` 时，置信度降低，需自己核对源码；
- 不要把本 Skill 单独复制到别的环境当"能力"用 —— 没有插件与索引，它只是文字。
