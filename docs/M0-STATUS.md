# M0 状态：真实 DSH 装载

> 2026-12-10。隔离 profile：`$DSH_HOME/profiles/locira-v3`（`$DSH_HOME = E:\.LLM-AGENTS\deepseek-harness\homes\i1`）。

## 已完成

| 项 | 证据 |
|---|---|
| 插件包可安装 | `dsh plugin --profile locira-v3 add "file:E:/.vibe coding/dsh-Locira"` 成功；profile `dsh.profile.bundles` 含 `dsh-locira` |
| bundle patch 合法 | `cordis.patch.yml` 必须是**顶层数组**，新增条目用 `- insert: [...]`；`--dump-config` 出现 `# == dsh-locira` / `- id: locira` |
| 插件可激活 | headless 启动不再报 `locira ... TypeError: Invalid effect`（根因：cordis 的 `apply` 不得返回非 disposer 值） |
| 单元级缓存断言 | `node --test` 13/13：C1 无数字；10 次 pre-step 后 `promptChangeCount == 0`；禁用后零注册 |

## 缓存契约的替代证据（无凭据也能验）

`locira sim`：fake-ctx 仿真多 turn 会话，验证

- **C1 只注册一次且字节恒定**（hash 不变）；
- 每步只 append 新消息，从不改写既有消息（消息对象在创建时 Object.freeze，任何改写会直接抛错）；
- **两次独立仿真的前缀哈希链逐字节一致**；
- 每步注入 ≤ 预算（实测 10 步 / 4 turn：3 条注入、122 token、maxStep 45）；
- V0 每 3 turn 重注（防压缩后丢失）。

这是"非真宿主"的证据；真宿主 e2e 仍需 API key（见下）。

## 未完成（环境阻塞）

| 项 | 阻塞 |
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
