# Changelog

## 0.1.1 — 2026-12-10（M0 装载）

- 仓库/展示名改为 **dsh-Locira**（npm 包名仍为小写 `dsh-locira`）。
- 修复 `cordis.patch.yml`：顶层数组 + `insert` 条目，`--dump-config` 可见。
- 修复 `apply` 返回值导致的 cordis `Invalid effect`；插件在隔离 profile 中激活成功。
- 新增 `docs/M0-STATUS.md`：装载证据 + CLI 凭据阻塞说明。

## 0.1.0 — 2026-12-10（M0 进行中）

- 引擎：`src/engine/search.js`（索引加载 + BM25 式打分 + 确定性清单渲染 + digest）。
- 配置：`src/config.js`（默认值 + 归一化 + 中文标签，非法值回退并给中文 warning）。
- 运行时：`src/runtime/create.js`（C1 静态片段、`locira_find`、`locira_status`、`/locira` 中文子命令、缓存指标）。
- 宿主入口：`src/index.js`（schemastery Config，中文描述，供设置页表单）。
- CLI：`locira find|status|digest`。
- 测试：13 项通过，含「C1 无数字」「10 步 pre-step 后 promptChangeCount=0」「禁用后零注册」。
- 文档：ADR-0003（宿主 peer 依赖）。

## 0.0.1 — 2026-12-10

- 仓库初始化：设计定稿（`docs/DESIGN-v3.md`）、配置对照、术语表、ADR、路线图、Skill 模板。
- 未包含可运行代码（M0 待开工）。
