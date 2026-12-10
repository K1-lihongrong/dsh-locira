# test/

用 `node --test`。M0 起至少覆盖：

- 缓存：连续 ≥10 步 C1 哈希恒定、`promptChangeCount == 0`；
- 确定性：同输入两次渲染逐字节一致、无变化 refresh 的 `renderDigest` 零 diff；
- 检索：清单预算 ≤300 token、失败时不阻断；
- 规则：只有 `approved` + `E` 可 deny/block；
- CLI：`eject` 先备份、删干净、无孤儿引用。
