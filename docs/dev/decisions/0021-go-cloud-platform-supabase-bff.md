# ADR-0021：独立 Go 平台服务（`services/cloud/`）+ Supabase Auth BFF + Postgres 服务端 Session

- 状态：accepted
- 日期：2026-12-06
- 影响：`services/cloud/`、`packages/contracts`、`packages/app`（`HostBridge.auth`、`cloud-auth` Feature Gate、Settings 账号 Tab）、`packages/browser`、`.github/workflows/cloud-ci.yml`

## 背景

浏览器本地版（`packages/browser`）需要引入账号登录作为后续云端数据同步、自建 Tunnel 中继与云端 Agent Runtime 等平台能力的身份底座。直接让前端集成 `@supabase/supabase-js` 会带来三类问题：① 前端绑定 Supabase 厂商 SDK 与密钥配置；② `refresh_token` 落入 `localStorage`，在 `packages/browser` 同源 `HtmlCard` 沙箱现状下暴露长期凭据风险；③ OAuth 回调与 `HashRouter` 及静态子路径部署耦合，且未来 Tunnel / 同步仍必须建设独立后端。

## 决策

- **独立 Go 平台服务**：顶层新建 `services/cloud/`（独立 `go.mod`，不加入根 `package.json` 的 npm `workspaces`，独立 CI），作为平台控制面与 Auth BFF；云端 Agent Runtime 未来仍由 Node worker 复用 `@spherse/core`，Go 负责网关、鉴权、同步与隧道中继。
- **Supabase Auth BFF + Postgres 服务端 Session**：前端不直连 Supabase，仅通过同站 Host-Only `HttpOnly; SameSite=Lax` Cookie 访问 `services/cloud` 的 `/v1/auth/*`；Go 后端执行 GitHub OAuth PKCE、本地 ES256/RS256 JWKS 验签，并在独立 Postgres `cloud` schema（开启 RLS 并回收 Data API 角色权限）保存 AES-256-GCM（带 AAD）加密的 token 与短事务租约/CAS 刷新态。
- **前端抽象与门控**：经 `@spherse/contracts` 的 `cloud-auth` schema 校验响应，`HostBridge.auth` 承载宿主通道，四维 Feature Gate 新增 `"cloud-auth"`（`BROWSER_ONLY`），未配置云端 URL 时静默降级为纯 local-first。

## 后果

- 正：前端零 Supabase 依赖、零 token 落盘；同站 Cookie 天然兼容多 Tab、SharedWorker 与未来域名迁移（`spherse.org`）；为后续云同步与 Tunnel 统一鉴权中间件（`RequireAuth`）。
- 负：需运维独立 Go 服务与同根域子域名；跨语言边界需同步维护 `openapi.yaml` 与 `@spherse/contracts`。

## 原始记录

- `docs/dev/investigation/2026-12-06-supabase-auth/README.md`、`docs/dev/features/2026-12-06-cloud-auth/design.md`
