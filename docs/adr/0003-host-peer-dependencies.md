# ADR-0003：允许 @deepseek-ai/* 作为 peerDependencies

- 状态：已采纳（2026-12-10）
- 背景：第一版设计追求「零 @deepseek-ai 依赖」（手写 StandardSchemaV1 / 裸 JSON Schema）。但实测 DSH 的 `ToolDefinition` 要求 `output.render` 与内部参数 DSL，且设置页表单依赖 schemastery 的序列化 schema——手写会产生兼容风险，也拿不到设置页中文表单（V3 §17）。
- 决策：
  1. 允许且仅允许 **`@deepseek-ai/*` 宿主包**作为 peerDependencies（`dsh-tools`、`schemastery`）；
  2. 不改写成第三方依赖；引擎与配置归一化保持纯 JS；
  3. 宿主依赖只在 `src/index.js` 出现；`src/runtime/create.js` 通过注入接收 `defineTool`，使单测无需安装宿主。
- 结果：`node --test` 在无 `node_modules` 的仓库里可跑（13 项通过）；插件入口保持 DSH 生态标准形态。
