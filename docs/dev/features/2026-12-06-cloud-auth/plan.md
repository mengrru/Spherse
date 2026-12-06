# 实施计划：云端账号登录与 Go 平台服务底座（一期：GitHub OAuth）

关联设计：`docs/dev/features/2026-12-06-cloud-auth/design.md`

## Phase 1：Go 平台服务底座（`services/cloud/`）

- [x] 1.1 初始化 `services/cloud/go.mod`、`openapi.yaml`、`Dockerfile` 与基础目录结构
- [x] 1.2 实现 `internal/config`（环境变量加载、强校验、`return_to` 严格防绕过校验与安全 query 拼接）及单测
- [x] 1.3 实现 `internal/crypto`（AES-256-GCM 多 key 轮换 + AAD 域隔离）及单测
- [x] 1.4 实现 `internal/db`（`pgxpool` + `QueryExecModeExec`、内嵌 SQL `0001_init_cloud_sessions.sql`、`pg_advisory_xact_lock` 单事务迁移）及迁移测试
- [x] 1.5 实现 `internal/supabase`（GoTrue REST 客户端：AuthorizeURL / ExchangePKCE / RefreshToken / Logout + 结构化错误码；JWKS ES256/RS256 本地验签）及 `httptest` 单测
- [x] 1.6 实现 `internal/session`（`SessionStore` 接口 + `PostgresSessionStore`、`SessionManager` 的 `singleflight.DoChan` + 租约/CAS 刷新 + 先删后通知登出 + 分批 GC + 优雅关停）及单测
- [x] 1.7 实现 `internal/httpapi`（middleware 链：`RequestID → Logging → SecurityHeaders → CORS → RateLimit → CSRF`、`/v1/auth/{login,callback,me,logout}`、`/healthz`、`/readyz`、`RequireAuth`、`cmd/cloud/main.go`）及全路由单测
- [x] 1.8 新增 `.github/workflows/cloud-ci.yml`，运行 `go vet ./...` 与 `go test -race ./...`

## Phase 2：跨层契约与前端集成（`contracts` / `i18n` / `app` / `browser`）

- [x] 2.1 新增 `packages/contracts/src/cloud-auth.ts`、`src/__tests__/cloud-auth-contracts.test.ts` 并在 `src/index.ts` 导出
- [x] 2.2 更新 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 新增账号 Tab 与回调提示三语文案
- [x] 2.3 更新 `packages/app/src/lib/feature-registry.ts`（新增 `"cloud-auth"` 为 `BROWSER_ONLY`）、`feature-registry.test.ts`、`host-bridge.ts`（新增 `AuthHostApi` 与 `HostBridge.auth`）与 `test/host-bridge.ts`
- [x] 2.4 实现 `packages/app/src/features/settings/AccountPanel.tsx`、`AuthNoticeBridge.tsx`，接入 `features/settings/index.tsx`（含 `settingsModalTab` 同步与 TabsList 宽度适配）和 `App.tsx`，补充 Testing Library 测试
- [x] 2.5 实现 `packages/browser/src/auth/cloud-auth.ts`、`src/storage-scope.ts` 接入 `host-bridge-browser.tsx`，补充 `src/__tests__/cloud-auth.node.test.ts`，并更新 `.github/workflows/deploy-browser-dev.yml`

## Phase 3：全量验证、Commit、Code Review 与文档同步

- [x] 3.1 运行 `cd services/cloud && go vet ./... && go test -race ./...` 与全仓 `lint` / `build` / `typecheck` / 受影响单测 / `check:i18n`
- [x] 3.2 Commit 实现，加载 `code-review` skill 派 sub-agent 审查并处理反馈
- [x] 3.3 加载 `doc-sync` skill 同步 `docs/official/`、ADR 与 `docs/dev/backlog.md`
