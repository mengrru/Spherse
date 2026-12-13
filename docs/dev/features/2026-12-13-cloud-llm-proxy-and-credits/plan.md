# 实现计划：Spherse Cloud LLM 代理、免费积分计费与统一供应商接入

对应设计文档：`docs/dev/features/2026-12-13-cloud-llm-proxy-and-credits/design.md`

## Phase 0：Design Doc 审查
- [x] 派发 subagent 审查 `design.md`，按 critical / important / medium / minor 分级处理反馈并修订设计文档（已修订全部 5 critical / 7 important / 4 medium / 4 minor 发现）

## Phase 1：`services/cloud` 底座加固
- [x] `internal/crypto/cipher.go`：`ParseKeyRing` 错误脱敏 + 导出域分离派生密钥方法
- [x] `internal/config/config.go`：生产 `DATABASE_URL` / `MIGRATION_DATABASE_URL` `sslmode` 校验 + 新增 LLM Proxy & Credits 配置项
- [x] `internal/supabase/client.go` & `jwks.go`：池化 Transport、禁止全部重定向、drain 响应体、`JWKSVerifier` 区分退休 `kid` 与网络不可用
- [x] `internal/session/manager.go`：`refreshSingleflight` 无竞态纳入 `bgWG`，退休 `kid` 走静默刷新
- [x] `internal/httpapi/middleware.go` & `auth_handlers.go` & `router.go`：`statusRecorder.Unwrap()`、LRU `ipRateLimiter` + `AllowN(now, 1)`、`withPanicRecovery`、`withMaxBodyBytes`、`frame-ancestors 'none'`、生产 `__Host-spherse_sid` / `__Host-spherse_oauth_tx` 前缀
- [x] 补齐底座加固单测

## Phase 2：`services/cloud` LLM Token、积分账本与 DeepSeek 流式代理
- [x] `internal/crypto/llmtoken.go`：5 分钟受限 HS256 LLM Bearer Token 签发与验签
- [x] `internal/db/migrations/0002_init_cloud_credits.sql`：建表（`credit_accounts` / `credit_reservations` / `credit_ledger`）+ 表与序列权限隔离及 RLS
- [x] `internal/credits/`：`pricing.go`、`store.go`（PostgresStore + 统一锁序预扣/session 校验/结算含 `expired -> settled`/释放/GC）、`service.go` + 完整单测
- [x] `internal/llm/`：`types.go`、`registry.go`、`deepseek.go`（白名单字段、`stream_options.include_usage`、动态 `max_tokens` 收敛）、`proxy.go`（SSE 零缓冲透传 + 断连估算 + 后台结算 `bgWG`）+ 完整单测
- [x] `internal/httpapi/`：`POST /v1/auth/llm-token`、`GET /v1/credits/balance`、`POST /v1/llm/chat/completions` + CORS/CSRF/限流/路由测试
- [x] `cmd/cloud/main.go`、`.env.example`、`openapi.yaml` 同步更新
- [x] 运行 `cd services/cloud && go vet ./... && go test -race -count=1 ./... && go build ./...`

## Phase 3：Contracts / Core / RPC / Browser 接入
- [x] `packages/contracts`：新增 `cloudLlmTokenResponse`、`cloudCreditsBalanceResponse`、`auth.type: "cloud"`、`ErrorEventCode.InsufficientCredits`、`settings.syncCloudAuth`
- [x] `packages/core`：`ModelCatalog` & `ModelsService` 接入 `spherse` 云供应商（克隆完整 DeepSeek `compat`/`inputLimits`、CORS 头抑制、401 安全单次刷新重试、runtime configured）+ 单测与导出快照更新
- [x] `packages/rpc`：`ModelSettingsPort` 禁止持久化 `spherse` key、合并 runtime configured、实现 `syncCloudAuth`（空默认模型自动设为 `spherse/deepseek-flash`、登出清空 `spherse/*` 并经 `run-config-fanout` 同步在跑项目）、`classifyRunError(402)` + 单测与契约测试
- [x] `packages/browser`：修复 `channel.ts` DedicatedWorker 4D Gate 裂脑、DedicatedWorker `CloudTokenProvider` + 注册 `spherse`；主线程 `BrowserHostBridge.auth` 新增 credits balance 状态与刷新，串行协调 `syncCloudAuth` 后通知 UI + 启动期主动触发 `getAuthState()` + 单测

## Phase 4：App Settings UI、Chat 402 体验与三语 i18n
- [x] `packages/i18n`：按 `i18n` skill 新增 `zh-CN` / `zh-TW` / `en` 文案并通过 `npm run check:i18n`
- [x] `packages/app`：`HostBridge` 类型扩展、`CloudProviderCard`（未登录跳账户 Tab / 已登录展示积分与刷新 / 耗尽态）、`Settings` 文本模型 Tab & 账户 Tab 联动与模型名搜索、`useSettingsForm` 认证态联动
- [x] `packages/app`：`classifyErrorMessageString(402)`、`ErrorMessageSection(InsufficientCredits)`（默认展开 + 打开设置 + 隐藏重试）、实时 turn 结束后静默刷新积分
- [x] 补齐前端组件与单测

## Phase 5：验证、审查、文档同步与提 PR
- [x] 全量跑 `go vet` / `go test -race` / `go build` + `npm run verify` + 受影响 Browser & Desktop E2E
- [ ] Commit 并按 `code-review` skill 派 subagent 审查，按分级修复问题并追加 commit
- [ ] 按 `doc-sync` skill 更新 `docs/official/`、package READMEs 与 `docs/dev/backlog.md`
- [ ] Push 分支、创建 PR、在 PR 评论区贴出分级 review report，并通过 `hc send t4` 同步进度
