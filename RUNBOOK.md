# CloudSSH 运维交接手册（AI 可读）

> 适用范围：本仓库 `SKLDFHIENM/CloudSSH-A` 及其姊妹仓库 `CloudSSH-B`、`CloudSSH-208`。
> 用途：任何 AI 或工程师克隆本仓库后，应先读本文，以还原部署拓扑、设计决策与标准操作。
> 最后更新：2026-12-01。状态：已上线并验证。

---

## 1. 项目目标与最终架构

上游项目为 `newbietan/CloudSSH`（默认分支 main）。本项目的目标是：在上游持续更新的前提下，把同一份源码独立部署到三个 Cloudflare 账号，每个实例强制管理员密码登录，并各自保存独立的服务器配置。

### 1.1 三仓库 / 三账号 / 三域名映射

| 仓库 | 类型 | CF 账号邮箱 | Account ID | 访问域名 | workers.dev 子域 |
|---|---|---|---|---|---|
| `SKLDFHIENM/CloudSSH-A` | 真 fork（parent `newbietan/CloudSSH`） | `groobett@outlook.com` | `0a4c78659b37c2450ead5d49953de2ba` | `https://s.205.dpdns.org` | `cloudssh.sd3412.workers.dev` |
| `SKLDFHIENM/CloudSSH-B` | 普通仓库 | `grobet@foxmail.com` | `63fea363042b1f119bec997234b34ca1` | `https://s.206.dpdns.org` | `cloudssh.eedvd.workers.dev` |
| `SKLDFHIENM/CloudSSH-208` | 普通仓库 | `13619448855@qq.com` | `4cd53e7d023d57bd10f674353b49b209` | `https://s.208.dpdns.org` | `cloudssh.13619448855.workers.dev` |

三个 Worker 的名称均为 `cloudssh`。三个实例的访问域名均返回 HTTP 200，`/api/config` 均返回 `authMode=password`、`githubAuthRequired=true`、`passwordHashInvalid=false`。

### 1.2 关键设计决策（勿轻易更改）

1. **不能有三个 fork**：GitHub 每个账号对同一上游只能有一个 fork。因此只有 A 是真 fork，B/208 是普通仓库。
2. **不修改 `wrangler.toml`**：该文件顶层 `[vars].REQUIRE_AUTH` 必须与上游一致为 `"false"`。强制登录由部署命令 `--var "REQUIRE_AUTH:true"` 注入。理由：命令行 `--var` 在同名变量覆盖配置文件值（Cloudflare. "Workers Commands."）。若改源码，上游同步必然冲突。
3. **专有工作流使用上游不存在的新文件名**：`deploy-account.yml`、`sync-upstream-standalone.yml`、`deploy-on-sync.yml`。上游自带的 `deploy.yml` 等有 `if: github.repository_owner == 'newbietan'` 守卫，在本账号下自动跳过，保留不改动。
4. **每个仓库只存本账号一套凭证**：统一命名为 `CF_API_TOKEN`、`CF_ACCOUNT_ID`、`ADMIN_PASSWORD_HASH`。这样三份部署工作流字节级一致，且结构上无法跨账号覆盖——历史上 s.208 曾被带 `author_email` 的外部 `wrangler deploy` 覆盖为 `REQUIRE_AUTH=false`，物理隔离正是为解决该问题。
5. **GITHUB_TOKEN 的 push 不触发其他 workflow**：同步后必须显式 `gh workflow run` 触发部署，或用 `workflow_run` 事件桥接。

---

## 2. 工作流说明

| 文件 | 适用仓库 | 触发 | 作用 |
|---|---|---|---|
| `.github/workflows/deploy-account.yml` | A / B / 208（三份字节级一致） | push main（忽略 workflows/md/docs）+ `workflow_dispatch` | 单账号部署：`pnpm exec wrangler deploy --var "REQUIRE_AUTH:true"`，再 `wrangler secret put ADMIN_PASSWORD_HASH`，最后回读 CF API 校验绑定 |
| `.github/workflows/sync-upstream.yml` | 仅 A（上游自带） | cron `20 20 * * *`（北京时间 04:20）+ `workflow_dispatch` | GitHub 原生 `merge-upstream`，依赖 `vars.AUTO_SYNC_UPSTREAM=true` |
| `.github/workflows/deploy-on-sync.yml` | 仅 A | `workflow_run` 监听 "Sync upstream" 成功 | 桥接触发 `deploy-account.yml` |
| `.github/workflows/sync-upstream-standalone.yml` | 仅 B / 208 | cron `20 20 * * *` + `workflow_dispatch` | `git fetch + merge upstream/main`，备份恢复专有工作流，push 后显式触发部署 |

### 2.1 同步工作流的冲突处理

普通仓库（B/208）用 tarball 播种，首次 merge 需 `--allow-unrelated-histories`（已写入工作流，之后历史连通）。同步工作流含 `Guard private filenames` 步骤：若上游出现 `deploy-account.yml` 或 `sync-upstream-standalone.yml` 同名文件则失败退出，不静默覆盖。merge 前备份两个专有文件，merge 后恢复并提交。

---

## 3. 凭证与密钥（重要：仓库中无明文）

### 3.1 GitHub Secrets（每仓库恰好 3 个）

| Secret 名 | 内容 | 获取方式 |
|---|---|---|
| `CF_API_TOKEN` | 用户级 API Token | 用该账号 Global Key 调用 `POST /accounts/{account_id}/tokens` 创建；权限组：Workers CI Write `2e095cf436e2455fa62c9a9c2e18c478`、Workers Scripts Read `1a71c399035b4950a1bd1466bbe4f420`、Workers Scripts Write `e086da7e2179491d91ee5f35b3ca210a`、Workers Routes Write `28f4b596e7d643029c524985477ae49a`、Account Settings Read `c1fde68c7bcc44588cbb6ddbc16d6480`；resources 为 `{"com.cloudflare.api.account.<ACCOUNT_ID>":"*"}`；请求体顶层键必须是 `policies` 数组 |
| `CF_ACCOUNT_ID` | 上表 Account ID | CF Dashboard 或 `GET /accounts` |
| `ADMIN_PASSWORD_HASH` | 管理员密码哈希 | `printf '%s' '<密码>' \| node scripts/hash-password.mjs --stdin \| sed -n '4p'`；格式 `pbkdf2$sha256$600000$<salt>$<verifier>`；三个仓库 salt 各不相同 |

写入方式：`gh secret set <NAME> --repo SKLDFHIENM/<repo>`，从 stdin 读值，避免明文进入命令行历史。

### 3.2 仓库变量

仅 A 需要 `AUTO_SYNC_UPSTREAM=true`（`gh variable set AUTO_SYNC_UPSTREAM --repo SKLDFHIENM/CloudSSH-A --body true`）。B/208 的自建同步工作流不读取该变量。

### 3.3 明文处理原则

明文管理员密码与 CF Global Key **绝不写入任何仓库文件、工作流、日志或本文**。丢失凭证时按上述方式重新生成 Token / 哈希并写入 Secrets，不要从本文寻找明文。

---

## 4. 标准操作（AI 可直接照做）

### 4.1 手动触发部署

```bash
gh workflow run deploy-account.yml --repo SKLDFHIENM/<repo> --ref main
gh run list --repo SKLDFHIENM/<repo> --workflow deploy-account.yml --limit 3
```

成功标准：job success，且 `Verify bindings` 步骤输出
`REQUIRE_AUTH=true / DEBUG_MODE=false / IDLE_TIMEOUT=30m / ADMIN_PASSWORD_HASH=secret_text`。

### 4.2 手动触发上游同步

```bash
# A（原生 fork）
gh workflow run sync-upstream.yml --repo SKLDFHIENM/CloudSSH-A --ref main
# B / 208（自建同步）
gh workflow run sync-upstream-standalone.yml --repo SKLDFHIENM/CloudSSH-B --ref main
gh workflow run sync-upstream-standalone.yml --repo SKLDFHIENM/CloudSSH-208 --ref main
```

同步工作流在 `changed=false`（已是最新）时不会触发部署，这是正确行为。

**触发时效的重要事实（2026-12-01 核实）**：三个仓库的同步都不是"上游一更新就立即触发"，而是 `schedule: cron '20 20 * * *'`（北京时间 04:20）+ `workflow_dispatch`。上游推送代码不会发 webhook 到这些仓库。上游更新后，通常在下一个定时周期（次日 04:20）拉取；需要立即同步则手动触发。A 的定时执行还依赖 `vars.AUTO_SYNC_UPSTREAM=true`（已设置）；手动触发不受该变量限制。

**配置持久性（2026-12-01 端到端验证）**：手动触发 A 的 `Sync upstream` → success → `deploy-on-sync.yml` 经 `workflow_run` 自动触发 `deploy-account.yml` → success → 绑定复核 `REQUIRE_AUTH=true`、`ADMIN_PASSWORD_HASH=secret_text`。`wrangler.toml` 与上游一致为 `false`，Secrets 存于 GitHub 不在代码中，DO 用户数据独立——上游代码同步不会丢失任何配置。唯一风险是本地 `wrangler deploy` 覆盖。

### 4.3 绕过本地网络限制推送文件

若 `git push` 报 `Recv failure: Connection was reset`，用 Contents API 直推（现场取 SHA，不要硬编码）：

```bash
SHA=$(gh api "repos/SKLDFHIENM/<repo>/contents/<path>?ref=main" --jq .sha)
gh api --method PUT "repos/SKLDFHIENM/<repo>/contents/<path>" \
  -f message='<commit message>' \
  -f content="$(base64 -w0 <localfile>)" -f sha="$SHA" -f branch=main
```

### 4.4 验证实例健康

```bash
# 公开配置（无需登录）
curl -sS https://<域名>/api/config
# 期望 authMode=password, githubAuthRequired=true, passwordHashInvalid=false

# 绑定（需 Token，从 GitHub Secrets 取值，不落盘）
curl -sS -H "Authorization: Bearer $CF_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts/cloudssh/bindings"
```

---

## 5. 用户数据复刻（跨实例）

### 5.1 架构事实

用户保存的服务器信息位于各账号独立的 `UserDBDO` SQLite `servers` 表；主题、快捷键、片段、known_hosts、AI/MCP 配置也在该 DO。三个账号的 DO 完全隔离。

### 5.2 无法自动迁移的部分及原因

1. `GET /api/servers` **不返回 `credential` 字段**（源码 `src/worker/user-db.ts` 中 SELECT 排除该列）。
2. 私钥以 AES-256-GCM 加密，主密钥 `encryption_secret` 是每个 DO 实例随机生成的（`user-db.ts` 中 `system_config` 表），跨实例无法解密。
3. 仓库中不存在 `/api/export`、`/api/import`、`/api/backup` 路由；线上探测这些路径返回的是前端首页（text/html），属 SPA 回退，不是 API。

结论：**服务器私钥必须在目标实例重新录入**，任何其他声称能自动导出的说法都与当前源码矛盾。

### 5.3 可迁移的数据与操作步骤

可迁移：服务器非敏感字段（name/host/port/username/auth_method/region/os/tags）、命令片段、known_hosts 指纹、主题、移动端快捷键。
不可迁移：SSH 私钥、AI API Key（GET 仅返回 last4）、MCP 凭据。

登录方式（明文密码不落盘）：`/api/config` 下发 `passwordAuth.salt` 与 `iterations`，客户端做 PBKDF2 预拉伸：

```js
const key = crypto.pbkdf2Sync(password, Buffer.from(salt.replace(/-/g,'+').replace(/_/g,'/'),'base64'), iterations, 32, 'sha256').toString('base64url');
// POST /api/auth/password/login with { key }, header Origin: https://<域名>
// 取 Set-Cookie 作为后续 /api/* 的会话凭证
```

迁移步骤：
1. 登录源站与目标站，各取 session cookie。
2. GET 源站 `/api/servers`、`/api/snippets`、`/api/known-hosts`、`/api/user/theme`、`/api/user/mobile-shortcuts`。
3. POST 到目标站同名接口。服务器创建时 `auth_method=publickey` 要求 `credential` 非空，可用占位符 `REPLACE_WITH_PRIVATE_KEY` 建记录，**之后必须在 UI 中替换为真实私钥**。
4. 验证三站 GET 结果一致。

### 5.4 本科目已完成的迁移（2026-12-01）

s.208 的两台服务器已复刻到 s.205 与 s.206：
- `88` → `35.212.139.88:22`，用户 `srver`，publickey，region `apac-se`，os `debian`
- `166` → `34.3.98.166:22`，用户 `groobett`，publickey，region `apac-se`，os `ubuntu`
- 命令片段 `SUDO = sudo -i`；known_hosts 2 条指纹。
- 三站管理员登录均 200，配置一致。
- **待办**：s.205 / s.206 上两台服务器的私钥仍为占位符，需用户在 UI 中手动替换，否则无法实际 SSH 连接。

---

## 6. 域名绑定方式（三站不同）

| 域名 | Zone | 绑定方式 |
|---|---|---|
| `s.208.dpdns.org` | `208.dpdns.org`（S208 账号） | Worker Custom Domain（原已配置） |
| `s.205.dpdns.org` | `205.dpdns.org`（A 账号） | Worker Route `s.205.dpdns.org/* → cloudssh` + proxied AAAA `s.205.dpdns.org → 100::`（2026-12-01 修复后，不再依赖通配 CNAME） |
| `s.206.dpdns.org` | `206.dpdns.org`（B 账号） | Worker Route `s.206.dpdns.org/* → cloudssh`；新建 proxied AAAA 记录 `s.206.dpdns.org → 100::` |

注意：Cloudflare 不允许在已有 CNAME 的主机名上创建 Custom Domain，所以三站均用 Route 或 Custom Domain 组合，而非纯 Custom Domain。

**2026-12-01 故障记录（s.205 无法访问）**：`*.205.dpdns.org` 的通配 CNAME 指向 Tunnel `9bb53a13-...`（名称 `51`），该 Tunnel 状态为 `down`。s.205 原先没有自己的明确 DNS 记录，访问完全依赖通配 CNAME + Worker Route；从部分网络路径无法访问。修复方式为新增明确 DNS 记录 `s.205.dpdns.org AAAA 100:: proxied=true`（与 s.206 一致），消除对 down Tunnel 的依赖。核查命令：
```
GET /client/v4/zones/<zone_id>/workers/routes
GET /client/v4/zones/<zone_id>/dns_records?name=s.205.dpdns.org
GET /client/v4/accounts/<account_id>/cfd_tunnel?per_page=50   # 看隧道 status
```
诊断要点：状态码 200 不等于链路健康，必须同时核对实际返回内容（`title=CloudSSH`、`/api/config` 字段）与 DNS 记录是否命中 down 的 Tunnel。

---

## 7. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 部署后 `REQUIRE_AUTH=false` | 有旁路 `wrangler deploy` 未带 `--var`，或有人改了 wrangler.toml | 检查 CF 部署记录是否有 `author_email`；重跑 `deploy-account.yml`；不要改 wrangler.toml |
| 2026-12-01 实际案例：s.208 强制登录反复失效（至少 3 次） | 带 `author_email=13619448855@qq.com` 的本地 `wrangler deploy` 反复覆盖 Actions 部署，把 `REQUIRE_AUTH` 打回 `false`。发生时间 UTC 05:50、07:53、11:18，间隔不固定；每次修复后仍会再次发生。`/api/config` 显示 `githubAuthRequired=false` | 触发 `gh workflow run deploy-account.yml --repo SKLDFHIENM/CloudSSH-208 --ref main` 恢复；部署后 Verify bindings 通过、`githubAuthRequired=true` 即修复。**根因是存在一个持续的本地/外部部署源，必须由用户定位并停用；单纯重跑部署只能治标**。结论：部署必须全部走 GitHub Actions，不要在本地执行 wrangler deploy |
| 同步报 `unrelated histories` | 普通仓库首次 merge | 确认 `sync-upstream-standalone.yml` 含 `--allow-unrelated-histories` |
| 同步报 404 `workflow not found on default branch` | `gh workflow run` 未指定仓库，被推断到 upstream | 命令加 `--repo "$GITHUB_REPOSITORY"` |
| `git push` 连接重置 | 本环境 github.com 直连不稳定 | 用 Contents API（见 4.3） |
| 登录报 `Forbidden origin` / `Invalid key format` | 缺 Origin 头 / 提交明文密码而非 PBKDF2 key | 见 5.3 登录流程 |
| Secret 被覆盖 | 同名 var 与 secret 共存 | 确保 `REQUIRE_AUTH` 只用 var、`ADMIN_PASSWORD_HASH` 只用 secret |
| 某域名部分网络可访问、部分不可访问 | Worker Route 与 down 状态 Tunnel 的通配 CNAME 共存，DNS 解析路径不一致 | 为该 hostname 添加明确 AAAA `100::` proxied 记录覆盖通配 CNAME（见第 6 节故障记录）；核查 Tunnel status |
| 状态码 200 但内容不对 | 通配 CNAME 把请求导向其他 Worker 或默认页 | 验证返回内容 `title=CloudSSH`、`/api/config` 的 `authMode=password`，而非只看 HTTP 状态码 |

---

## 8. 参考来源（MLA）

1. Cloudflare. "Workers Commands." *Cloudflare Docs*, https://developers.cloudflare.com/workers/wrangler/commands/workers/. Accessed 1 Dec. 2026.
2. Cloudflare. "Secrets." *Cloudflare Docs*, https://developers.cloudflare.com/workers/configuration/secrets/. Accessed 1 Dec. 2026.
3. Cloudflare. "Custom Domains." *Cloudflare Docs*, https://developers.cloudflare.com/workers/configuration/routing/custom-domains/. Accessed 1 Dec. 2026.
4. Cloudflare. "Durable Objects." *Cloudflare Docs*, https://developers.cloudflare.com/durable-objects/. Accessed 1 Dec. 2026.
5. GitHub. "Events That Trigger Workflows." *GitHub Docs*, https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows. Accessed 1 Dec. 2026.
6. GitHub. "REST API Endpoints for Repository Contents." *GitHub Docs*, https://docs.github.com/en/rest/repos/contents. Accessed 1 Dec. 2026.
7. Stack Overflow. "What happens when forking multiple times on GitHub?" https://stackoverflow.com/q/33218248. Accessed 1 Dec. 2026.
8. newbietan. "CloudSSH source code." *GitHub*, https://github.com/newbietan/CloudSSH. Accessed 1 Dec. 2026.
