# src/（M0 开始填充）

规划中的模块边界（尚未实现）：

| 目录 | 职责 | 依赖 |
|---|---|---|
| `engine/` | 纯函数：扫描/解析、渲染（V0/V1）、规则求值、折叠、检索打分 | 无 DSH 依赖，可单测 |
| `runtime/` | DSH 通道：C1–C5、命令、job、settings 表单 | `ctx.*` |
| `cli/` | CLI 入口，与 engine 共用 | engine |

约束：engine 不 import `ctx`；runtime 不写业务逻辑。
