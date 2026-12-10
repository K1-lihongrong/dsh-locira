# AGENTS.md — Locira 仓库规则

本仓库是 Locira 的**独立产品仓库**；研究材料在另一个目录，不要混进来。

## 三条红线

1. **缓存优先**：任何进入模型上下文的内容都必须字节稳定。
   - 系统提示（C1）**零动态内容**：无 revision、无时间、无统计。只有固定文案。
   - 易变信息只走追加通道（pre-step 的 user message / post-execute 的 additionalContexts）。
   - 同一会话不得改变系统提示字节。
2. **术语不许混**（见 `docs/GLOSSARY.md`）：
   - 置信度 `E/I/U`（**不要用 A**）；
   - `rev`（记录修订）/ `gen`（索引世代）/ `schema_version`（格式）/ `version`（插件）；
   - `deny`（不执行）/ `block`（执行后标失败）/ `warn`（只报告）；
   - 折叠记录不叫"墓碑"。
3. **禁止把未验证的东西写成已验证**：设计文档里 ✅/🟡/❓ 必须与实测一致。

## 工程约定

- ESM + `node --test`；**允许 `@deepseek-ai/*` 宿主包作为 peerDependencies**（DSH 插件标准，见 ADR-0003），**不引第三方运行时库**。
- 纯逻辑放 `src/engine/`、`src/config.js`，宿主依赖只出现在 `src/index.js`，保证单测不需要装 DSH。
- 产物必须是纯文本（JSONL/JSON/MD/HTML），可 diff、可 grep、不装插件可读。
- 语义层只由模型写；机器只做校验、锚定、渲染、检索。
- 任何新增机制先问：**它会不会改变被注入的字节？** 会就要给出稳定化方案。

## 目录职责

| 目录 | 职责 |
|---|---|
| `src/engine/` | 纯函数：解析、渲染、规则求值、折叠（可脱离 DSH 单测） |
| `src/runtime/` | DSH 通道：C1–C5、命令、job |
| `src/cli/` | CLI 入口（与插件共享引擎） |
| `skills/` | 项目级 Skill 模板 |
| `docs/` | 设计、ADR、配置对照、术语表 |
