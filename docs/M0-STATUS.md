# M0 状态：真实 DSH 装载

> 2026-12-10。隔离 profile：`$DSH_HOME/profiles/locira-v3`（`$DSH_HOME = E:\.LLM-AGENTS\deepseek-harness\homes\i1`）。

## 已完成

| 项 | 证据 |
|---|---|
| 插件包可安装 | `dsh plugin --profile locira-v3 add "file:E:/.vibe coding/dsh-Locira"` 成功；profile `dsh.profile.bundles` 含 `dsh-locira` |
| bundle patch 合法 | `cordis.patch.yml` 必须是**顶层数组**，新增条目用 `- insert: [...]`；`--dump-config` 出现 `# == dsh-locira` / `- id: locira` |
| 插件可激活 | headless 启动不再报 `locira ... TypeError: Invalid effect`（根因：cordis 的 `apply` 不得返回非 disposer 值） |
| 单元级缓存断言 | `node --test` 13/13：C1 无数字；10 次 pre-step 后 `promptChangeCount == 0`；禁用后零注册 |

## 真宿主 e2e（mock LLM，无需 API key）

`npm run e2e:mock`：启动本地 OpenAI-compatible mock，`--patch` 把 `llm-pi-ai` + `agent-default-model` 指向它，在
隔离 profile 里真实跑一次多步会话（含工具调用）。断言来自 **session.v4.jsonl.zstd**（多帧 zstd，脚本内解码）：

```json
{"c1Messages": 1, "systemMessages": 1, "toolCalls": 1, "toolResults": 1,
 "injectedContexts": 1, "assistantMessages": 2, "pass": true}
```

验证了什么：C1 在 system 消息里**只出现一次**（系统提示未被改写）、`locira_find` 被真实调用并返回我们的清单、
C3 引导通过 `agent/inbox/spliced` **追加**（不是改写历史）、会话正常结束。

### 场景矩阵（`npm run e2e:mock`，2026-12-10）

| 场景 | 次数 | C1 | system 消息 | tool call | V0 注入 | C5 拦截/提醒 | 结果 |
|---|---:|---:|---:|---:|---:|---:|---|
| `assist=tool` | 3 | 1 | 1 | ✓ | 0 | — | PASS |
| `assist=inline-b1` | 1 | 1 | 1 | ✓ | ✓ | — | PASS |
| `guard=deny`（edit 引 forbidden import） | 1 | 1 | 1 | — | 0 | **拦截 1** | PASS |
| `guard=warn`（同 edit） | 1 | 1 | 1 | — | 0 | **提醒 2** | PASS |
| `assist=inline-b2` + 中途改 invariants（C4） | 1 | 1 | 1 | ✓ | 0 | **C4 提醒 1** | PASS |
| `assist=inline-b2` + read 工具（C3 V1） | 1 | 1 | 1 | — | 0 | **V1 摘要注入** | PASS |

过程中修掉一个真 bug：DSH 的 `ToolExecution` 暴露的是 `arguments`（不是 `args`）；C5 守卫与 C3 的 touchedPath 现在两者都兼容。
另有 2 个只属于测试脚手架的坑：mock 与脚本同进程（变异信息必须放父进程 env）、ESM 里不能用 `require`。

注意两种注入的落点不同：C2（pre-step）→ `user/message`（append）；C3（additionalContexts）→ `agent/inbox/spliced` → 下一 step 的 `user/message`。两者都不改写既有消息。

**仍不能验证**：真实 provider 的 KV 缓存命中率（需要 `DEEPSEEK_API_KEY`，用 `npm run e2e`）。

## PR 评论投递（gh CLI，已实测）

- 公开仓库：https://github.com/K1-lihongrong/dsh-locira
- 测试 PR：#1 https://github.com/K1-lihongrong/dsh-locira/pull/1
- 命令：locira pr-comment --index <idx> --repo K1-lihongrong/dsh-locira --pr 1 --post
- 结果：成功，评论 417 字节；URL .../pull/1#issuecomment-7586053512
- 安全：默认 dry-run；必须显式 --post；只发评论，不 push/merge。

## 真实 provider 缓存 A/B（2026-12-10，已用 API key 实测）

命令：`npm run e2e`（`scripts/e2e-real.mjs`）。同一临时仓库、同一 prompt（依次 read 5 个文件再总结），只差 profile 是否装插件。

| 指标 | 不装 Locira（baseline） | 装 Locira（tool 模式） |
|---|---:|---:|
| 步骤 / read 调用 | 6 / 5 | 6 / 5 |
| system 消息 | 1 | 1 |
| 首步冷启动 input | 6,307 | 6,522（+215，含 C1 一行 + 工具 schema） |
| 稳态缓存命中率（第 2 步起） | **96.62%** | **96.78%** |
| 总 prompt token | 39,957 | 41,967（+5.0%） |
| 注入消息 | 0 | 2（一次性引导的两种落点） |

结论：**装 Locira 后缓存命中率没有下降**（96.62% → 96.78%，差异在噪声内）；system 消息仍为 1；代价是每会话约 +2k prompt token（C1 + 两个工具 schema + 一条引导），且大部分被缓存抵消。

## 缓存契约的替代证据（无凭据也能验）

`locira sim`：fake-ctx 仿真多 turn 会话，验证

- **C1 只注册一次且字节恒定**（hash 不变）；
- 每步只 append 新消息，从不改写既有消息（消息对象在创建时 Object.freeze，任何改写会直接抛错）；
- **两次独立仿真的前缀哈希链逐字节一致**；
- 每步注入 ≤ 预算（实测 10 步 / 4 turn：3 条注入、122 token、maxStep 45）；
- V0 每 3 turn 重注（防压缩后丢失）。

这是"非真宿主"的证据；真宿主 e2e 仍需 API key（见下）。

## 未完成（环境阻塞）

> **0.32.0 已解除**：拿到 `DEEPSEEK_API_KEY` 后，`npm run e2e` 用 `scripts/e2e-real.mjs` 做了 baseline vs 装插件的 A/B（结果见本文上表：96.62% → 96.78%）。下面这张表记录的是 **M0 当时**的阻塞状态，保留作历史。

| 项 | 阻塞（M0 当时） |
|---|---|
| 模型级端到端（真实会话里验证 C1 只出现一次、工具被调用） | 隔离 headless profile **没有 API key**：`MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"`。桌面账号登录态不供 CLI headless 使用。 |
| 解决办法 | 任选其一：① 在 `locira-v3` profile 里配置 `DEEPSEEK_API_KEY`；② 用桌面 profile + `--patch` 挂载后从 GUI 驱动；③ 接受「激活级」证据，等真实使用再验。 |

## 开发提示

`file:` 依赖是**硬拷贝**，改代码后 profile 不会自动更新；开发 profile 请用 **`link:`**：

```powershell
dsh plugin --profile locira-v3 remove dsh-locira
dsh plugin --profile locira-v3 add "link:E:/.vibe coding/dsh-Locira"
```

## 复现

```powershell
$repo = "E:\.vibe coding\dsh-Locira"
dsh plugin --profile locira-v3 add "file:E:/.vibe coding/dsh-Locira"
dsh --profile locira-v3 --dump-config | Select-String "locira" -Context 2,3
cd "$repo\test\fixtures\repo"
dsh --profile locira-v3 "ping"   # 期望：只剩 MISSING_CREDENTIAL，无插件激活告警
```
