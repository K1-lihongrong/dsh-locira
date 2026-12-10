# ADR-0002：注入一律「缓存优先」，系统提示零动态内容

- 状态：已采纳（2026-12-10）
- 背景：DSH 是**前缀缓存**；系统提示在 surface 节点 0，字节一变，后面全部 KV 缓存失效。v2 初稿曾把 freshness/commit/stale 写进系统提示——索引每刷新一次就废掉一次缓存。
- 决策：
  1. C1 只放**静态文案**（约 50 token，零变量）；
  2. 易变信息只走**追加通道**（pre-step 的 user message / post-execute 的 additionalContexts / systemPrompt.context 快照）；
  3. 同一会话不改系统提示字节；刷新只在下一会话生效；
  4. 注入去重 + 每步预算；折叠/归档/刷新不得进入注入层；
  5. 记 `promptHash` / `promptChangeCount`，**验收要求 promptChangeCount == 0**。
- 依据：缓存优先版研究（`记忆研究对Locira的可迁移做法`）+ DSH 源码（`runtime-context` 的 retained=null 重注、compaction 的 surface replace）。
- 结果：待 M0 用 `prompt-stability` 自检验证。
