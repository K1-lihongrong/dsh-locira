# dsh-Locira

> 一个独立的 DeepSeek Harness 插件：给编码 Agent 提供**渐进式仓库记忆**（低成本定位 → 最小读取 → 可选约束执行）。
>
> 状态：**v0.41.0（public beta）**。GitHub：https://github.com/K1-lihongrong/dsh-locira ｜ npm：https://www.npmjs.com/package/dsh-locira 。已完成：C1–C5、CLI 19 命令、三仓 dogfood、真宿主 mock 矩阵、真实 provider 缓存 A/B、PR 评论投递、npm 发布（Trusted Publishing）、**激活层 L0/L1/L2**（中性 C1 + /locira 初始化 + 未初始化引导 + composer chip + 一键初始化）。v0.36.1 起 chip 与原生「会话统计 / token 用量」同款药丸样式，展开为锚定弹出面板；v0.37.0 起面板只回答三问，「初始化 / 立即刷新」零模型调用，规则与索引变更在当前会话即时生效；v0.38.0 起 `files.jsonl` 只留文件级信息（声明移入 `symbols.jsonl`、文档类只留骨架），面板按「每文件成本 / 骨架」展示（比例型指标已移除）；v0.39.0 起依赖图追平 Graphify 的源码静态档：包名/exports 解析、扩展回退、`EXTRACTED/INFERRED/AMBIGUOUS` 置信度、调用边（`impact --calls`），内部 import 覆盖率 41.5%→99.1%（DSH 实测）。v0.40.0 起调用边默认强连接+类型感知（精度优先，弱调用 `--calls-all`）、依赖图缓存 `locira graph`、tsconfig 别名、Lua/Bash/PowerShell 描述符；v0.41.0 修复检索层回归（BM25 长度归一/词形还原/标题计分），图改为按需构建，类型感知增加返回类型推断（本仓 11,774 条）。

给编码 Agent 的**渐进式仓库记忆**：用尽可能少的上下文，拿到当前这一步真正需要的仓库信息。

> 设计文档：[docs/DESIGN-v3.md](docs/DESIGN-v3.md)（含实测数据与验收标准）｜上手：[docs/QUICKSTART.md](docs/QUICKSTART.md)｜落地：[docs/ADOPTION.md](docs/ADOPTION.md)｜边界：[docs/BOUNDARIES.md](docs/BOUNDARIES.md)

## 一句话

- **做**：可读可审的仓库资产（进 Git）+ 分层检索接口（清单 → 片段）+ 可选的、经人类批准的约束执行。
- **不做**：对话记忆、向量库、全量注入、常驻服务、语义理解。

## 能承诺什么（有实测）

| 能承诺 | 不能承诺 |
|---|---|
| 定位成本是 grep 的 2–7%，失败也只花 6–7% | 命中率显著超过 grep（最好持平） |
| 语言通用：8 语言探针 hit@3 100%，未知语言不崩 | 跨仓库命中率一致 |
| 索引体积：files+modules+meta ≈ 15.1% of source tokens（大仓实测；小仓更高，见 BOUNDARIES C3） | 交接文档的实际收益（未验证） |
| 缓存零破坏（真宿主 mock 矩阵 + 真实 provider A/B：96.62%→96.78%） | 语义层提升理解（已证伪） |

## 发布（维护者）

本仓库用 **npm Trusted Publishing**：GitHub 上发 Release 即自动发布到 npm，不需要保存 token。

1. 改 `package.json` 的 `version`（如 `0.35.0`），提交并推送；
2. 打 tag 并推送：`git tag v0.35.0 && git push origin v0.35.0`；
3. 在 GitHub 建 Release（选该 tag）→ Actions 的 `publish` 工作流会自动：校验版本与 tag 一致 → 跑测试 → `npm publish --provenance`；
4. npm 包页面会显示 provenance 标记。

手动发布（备用）：`npm publish --access public`（需要 npm 2FA/OTP）。

## 安装

```powershell
# 推荐（npm）：
dsh plugin --profile <你的 profile> add dsh-locira

# 或直接从 GitHub 安装：
dsh plugin --profile <你的 profile> add github:K1-lihongrong/dsh-locira

# 只想用 CLI
npm i -g dsh-locira
```

装好后在仓库里：

```powershell
locira scaffold          # 生成 invariants.json / decisions.md 模板
locira rules add ...     # 写约束（draft）
locira rules approve ... --by <你>   # 人工审批
locira init              # 建索引 + context/progress + 项目级 Skill
```

详见 [docs/QUICKSTART.md](docs/QUICKSTART.md) 与 [docs/ADOPTION.md](docs/ADOPTION.md)。

## 布局

```text
docs/        设计文档、配置对照、术语表、ADR、路线图
skills/      随仓库分发的项目级 Skill 模板
src/         插件与引擎（M0 开始填充）
test/        node --test
cordis.patch.yml  DSH 插件挂载点
```

## 使用方式（规划）

- 默认 **静默工具型**：只放一行静态提示 + 工具，Agent 需要时调用；
- 人工管理走中文口令：`/locira 检查`、`/locira 刷新`、`/locira 设置`；
- 不想用可 `locira eject` 干净退出。

## 许可

MIT（见 LICENSE）。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
