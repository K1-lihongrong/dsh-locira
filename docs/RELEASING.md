# 发布指南（维护者）

> 面向维护者；采用者/团队请看 `ADOPTION.md`。
> 通道：**npm Trusted Publishing** —— GitHub 发 Release 自动发布到 npm，用 OIDC 身份 + provenance，**不需要保存 token**。

## 1. 一次性配置（已完成，记录备查）

1. npm 包页面 Settings → **Trusted Publisher** → GitHub Actions，填：

   | 字段 | 值 |
   |---|---|
   | Organization or user | `K1-lihongrong` |
   | Repository | `dsh-locira` |
   | Workflow filename | `publish.yml` |
   | Environment | 留空 |

2. 仓库里 `.github/workflows/publish.yml` 在 `release: [published]` 时执行：
   版本=tag 校验 → `npm run check && node --test` → `npm publish --provenance --access public`。

## 2. 日常发版（3 步）

~~~powershell
cd "E:\.vibe coding\dsh-Locira"
# 1) 改版本号（semver）并提交
#    patch: 修复；minor: 兼容新功能；major: 不兼容
npm version patch          # 会同时打 tag，或手动改 package.json 后 git tag
git push origin main --follow-tags
# 2) 在 GitHub 建 Release：选该 tag，写 release notes
gh release create v0.34.2 --title "dsh-Locira v0.34.2" --notes "..."
# 3) 等 Actions 的 publish 工作流跑完（约 1-3 分钟），再验证：
npm view dsh-locira version
~~~

注意：

- **push 不会发 npm**，只有 `release: published` 会触发；
- `package.json` 版本必须等于 tag（工作流会硬校验，不一致直接失败）；
- 已发布版本不能覆盖，必须升版本；
- 发布后 npm registry 有 2–3 分钟“处理中”延迟，属正常。

## 3. 发布后校验清单

| 项 | 命令/页面 |
|---|---|
| npm 版本与 latest | `npm view dsh-locira version` / `dist-tags` |
| provenance | npm 包页面版本旁的绿色 provenance 标记 |
| 包内容 | `npm pack --dry-run`（64 文件左右，约 108 kB） |
| 安装冒烟 | 临时 profile：`dsh plugin --profile <tmp> add dsh-locira`，`--dump-config` 能看到 `id: locira` |
| GitHub Release | https://github.com/K1-lihongrong/dsh-locira/releases |

## 4. 失败与补救

| 现象 | 处理 |
|---|---|
| workflow 报 `version mismatch` | 改 `package.json` 版本或重打 tag，使二者一致 |
| workflow 报 `EOTP`/认证失败 | Trusted Publisher 配置的 workflow 文件名/仓库不符；核对后再发一次 Release |
| npm 显示 `0.0.0-stage` | npm staged publish 的历史占位，**不影响安装**，可忽略 |
| 发现发布内容有问题 | 优先 `npm deprecate dsh-locira@<ver> "原因"` + 发补丁版本；不要覆盖已发布版本 |
| 需要绕过 CI 手动发版（应急） | `npm publish --access public`（需 2FA/OTP），发完补 tag/release 说明 |

## 5. 安全

- 不把 npm token/GitHub token 提交进仓库；Trusted Publishing 不需要长期 token；
- 若临时用过 token，发布后立即在 npm Access Tokens 删除；
- Release 的发布人 = GitHub 身份，provenance 可追溯到具体 commit 与 workflow。
