# Spherse Cloud LLM 代理、免费积分计费与统一供应商接入

- 日期：2026-12-13
- 状态：reviewed（已通过设计审查并完成全部 critical / important / medium / minor 修订）
- 前置基建：`docs/dev/features/2026-12-06-cloud-auth/design.md`、`docs/dev/decisions/0021-go-cloud-platform-supabase-bff.md`
- 关联决策：`docs/dev/decisions/0006-host-bridge-shells.md`、`docs/dev/decisions/0007-contracts-in-code.md`、`docs/dev/decisions/0020-unified-surface-feature-gate.md`

---

## 1. 背景与目标

`services/cloud/` 一期（PR #202）已落地基于 Supabase Auth + Postgres 服务端会话的 GitHub OAuth BFF。本期在其上构建 **Spherse Cloud LLM 代理与免费积分计费闭环**，让浏览器版已登录用户开箱即用价值 1 元人民币的 DeepSeek V4.1 Flash（`deepseek-flash`）免费额度，同时建立可扩展至多供应商与未来 Desktop 端的统一平台架构。

### 本期目标

1. **认证通道（方案 B）**：由 `services/cloud` BFF 新增 `POST /v1/auth/llm-token`，为已登录会话签发 5 分钟短期受限 LLM Proxy Bearer Token（`aud: "spherse-llm-proxy"`, `scope: "llm:invoke"`, 必带 `sid` = 64-hex `sid_hash`）。`/v1/llm/*` 采用标准 `Authorization: Bearer` 鉴权，推理热路径与 Supabase 解耦，并在预扣费事务内顺带校验 `cloud.sessions` 存活以实现登出秒级吊销。
2. **计费与不可变账本（`services/cloud`）**：
   - `1 元人民币 = 100 积分`，底层以 **`1 积分 = 1,000,000 micro-credits`（`BIGINT`）** 存储；新登录用户幂等获赠 `100 积分`（`100,000,000 micro-credits`）。
   - 统一按 DeepSeek V4.1 Flash 峰值折算固定费率计费（配置化，默认缓存未命中 `200 积分/1M`、缓存命中 `4 积分/1M`、输出 `800 积分/1M`）。
   - 严格防透支预扣（全量 prompt/tools 估算输入费 + 仅基于本请求自身 `reserved` 计算 `upstreamMaxTokens` + 请求参数严格白名单）、SSE 零缓冲透传并解析 DeepSeek `usage` 结算、异常/预建连后断连估算结算、超时预扣 GC 与 `expired -> settled` 补扣、append-only `credit_ledger` 审计流水与 HTTP `402 insufficient_credits` 契约；严禁记录或落盘用户对话明文或原始上游错误正文。
   - 多供应商扩展抽象（`ProviderAdapter` + 配置化 `ModelRegistry`），当前仅接入并放行 DeepSeek `deepseek-flash`。
3. **`services/cloud` 底座加固**：随本期一并收口 `docs/dev/backlog.md` 中全部 `services/cloud` 安全与健壮性缺口（`statusRecorder.Unwrap()`、LRU 限流器与 `AllowN(now, 1)`、panic recovery、`http.MaxBytesReader` + 413 映射、池化 Transport + 禁全部重定向 + drain 响应体、`refreshSingleflight` 无竞态纳入 `bgWG`、`ParseKeyRing` 全量脱敏、`frame-ancestors 'none'`、生产 `DATABASE_URL` `sslmode` 双格式校验、`JWKSVerifier` 区分退休 `kid` 与网络不可用并触发静默刷新、`__Host-` 生产 Cookie 前缀含 `oauth_tx`）。
4. **Core / Contracts / RPC / App / Browser 全链路接入**：
   - 在 `packages/core` 的 `ModelCatalog`/`ModelsService` 中以平行内置供应商 `spherse` 接入（完整克隆 `deepseek-flash` 模型定义与 DeepSeek `compat`/`inputLimits`、不持久化 API Key、防御性清除 `User-Agent`/`X-Stainless-*` 并安全支持 401 单次刷新重试）；
   - 修复 `packages/browser/src/channel.ts` 在 DedicatedWorker 中读取 `globalThis.location.hostname` 避免 4D Gate 裂脑；启动期主动触发 `getAuthState()` 并在 `BrowserHostBridge.auth` 内部串行协调 `settings.syncCloudAuth` 后再通知 UI 订阅者，消除 Settings 竞态；修复 `run-config-fanout.ts` 允许清空打开项目的 `defaultModel`；
   - 严格受 `cloud-auth` 4D Feature Gate（`BROWSER_ONLY` + `NON_PROD_CHANNELS` + `VITE_CLOUD_API_BASE_URL`）门控；
   - Settings 文本模型 Tab 置顶展示 `Spherse` 卡片（未登录展示免费额度引导与跳转账户 Tab 按钮；已登录无 API Key 框，展示剩余积分保留两位小数与刷新入口，搜索支持按模型名 `deepseek` 匹配）；Chat 收到 `402` 展开展示三语友好提示与「打开模型设置」按钮并隐藏重试按钮。

### 明确非目标（Out of Scope）

- 积分周期刷新、充值支付渠道、账单明细页面。
- 除 DeepSeek 外的其他供应商实际接入（仅完成 `ProviderAdapter` + 路由表抽象）。
- Desktop / Web 端云登录 UI 与 `prod` 渠道放量（`cloud-auth` 继续保持 `local | dev`）。
- 防多 GitHub 小号注册的复杂风控策略。

---

## 2. 总体架构与认证通道（方案 B）

```mermaid
flowchart LR
  subgraph BrowserMain["packages/browser 主线程 + @spherse/app"]
    Settings["Settings\nText Models / Account Tab"]
    ChatUI["Chat UI\n402 ErrorSection"]
    AuthApi["BrowserHostBridge.auth\n(Cookie /v1/auth/me\n/v1/credits/balance\n串行 syncCloudAuth)"]
    Settings --> AuthApi
    ChatUI --> AuthApi
  end

  subgraph BrowserWorker["packages/browser DedicatedWorker"]
    RPC["BrowserRpcApp\nsettings.syncCloudAuth\nsettings.getModels"]
    Models["@spherse/core\nModelsService (spherse provider)"]
    TokCache["In-Memory LLM Token Cache\n(POST /v1/auth/llm-token)"]
    RPC --> Models
    Models --> TokCache
  end

  subgraph Cloud["services/cloud (Go)"]
    AuthAPI["/v1/auth/* & /v1/credits/balance\n(Cookie + CSRF + RequireAuth)"]
    LLMAPI["/v1/llm/chat/completions\n(IP Limit + Bearer + User Limit + SSE)"]
    Credits["Credits Service\n(Grant / Reserve / Settle / Release / GC)"]
    Adapter["LLM Proxy & ProviderAdapter\n(DeepSeekAdapter)"]
    AuthAPI --> Credits
    LLMAPI --> Credits
    LLMAPI --> Adapter
  end

  subgraph External["外部依赖"]
    PG["Postgres (cloud schema)\nsessions / credit_accounts\ncredit_reservations / credit_ledger"]
    DS["DeepSeek Official API\n/chat/completions"]
  end

  BrowserMain -- "RPC (postMessage)" --> BrowserWorker
  AuthApi -- "Cookie (SameSite=Lax)" --> AuthAPI
  TokCache -- "Cookie + CSRF 换 5m JWT" --> AuthAPI
  Models -- "Authorization: Bearer <5m JWT>" --> LLMAPI
  Credits --> PG
  Adapter -- "DEEPSEEK_API_KEY + SSE" --> DS
```

### 2.1 短期受限 Bearer Token 规范（`internal/crypto/llmtoken.go`）

- **子密钥派生与零滞留**：`ParseKeyRing` 在解析每个 `<id>:<base64>` 时立即计算 `llmSigningKey = HMAC-SHA256(rawKey, "spherse-llm-proxy-token-v1")`，随后清空 `rawKey` 字节切片，内存仅保存 `cipher.AEAD` 与派生后的 `llmSigningKey`。
- **Token 结构**：`HS256` JWT，header 携带 `kid`；claims 包含：
  - `iss`: `"spherse-cloud"`
  - `aud`: `["spherse-llm-proxy"]`
  - `sub`: `<user_id>`（非空）
  - `sid`: `<64-char lowercase hex of SHA256(rawSID)>`（**必填**，验签时强制解码为 32 字节 `[]byte` 匹配 `cloud.sessions.id BYTEA`）
  - `scope`: `"llm:invoke"`（必填精确匹配）
  - `iat`, `exp`（TTL = `5m`，leeway = `15s`）
- **签发端点**：`POST /v1/auth/llm-token` 走 `withAuthRateLimit` + `withCSRF` + `RequireAuth`，返回 `200 { "token": "<jwt>", "expiresAt": "<RFC3339>" }`，附带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。
- **推理端点鉴权**：`/v1/llm/*` 跳过 `withCSRF`，先经按 IP 限流再执行 `RequireLLMToken`（不读 Cookie），解析通过后执行按用户限流。

---

## 3. Go 平台服务设计（`services/cloud`）

### 3.1 数据库 Schema（`0002_init_cloud_credits.sql`）

全部表与序列显式 `REVOKE ALL` from `PUBLIC`/`anon`/`authenticated` 并开启 `ROW LEVEL SECURITY`：

```sql
CREATE TABLE IF NOT EXISTS cloud.credit_accounts (
  user_id UUID PRIMARY KEY,
  balance_micro BIGINT NOT NULL CHECK (balance_micro >= 0),
  reserved_micro BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micro >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cloud.credit_reservations (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES cloud.credit_accounts(user_id),
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  reserved_micro BIGINT NOT NULL CHECK (reserved_micro >= 0),
  status TEXT NOT NULL CHECK (status IN ('held', 'settled', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cloud_credit_reservations_user_held
  ON cloud.credit_reservations (user_id)
  WHERE status = 'held';

CREATE INDEX IF NOT EXISTS idx_cloud_credit_reservations_expires_held
  ON cloud.credit_reservations (expires_at)
  WHERE status = 'held';

CREATE TABLE IF NOT EXISTS cloud.credit_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES cloud.credit_accounts(user_id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('signup_grant', 'usage_debit', 'adjustment')),
  delta_micro BIGINT NOT NULL,
  balance_after_micro BIGINT NOT NULL CHECK (balance_after_micro >= 0),
  reference_id TEXT NOT NULL,
  provider TEXT,
  model_id TEXT,
  prompt_tokens INTEGER,
  cache_hit_tokens INTEGER,
  cache_miss_tokens INTEGER,
  completion_tokens INTEGER,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_cloud_credit_ledger_type_ref UNIQUE (entry_type, reference_id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_credit_ledger_user_created
  ON cloud.credit_ledger (user_id, created_at DESC);

REVOKE ALL ON TABLE cloud.credit_accounts, cloud.credit_reservations, cloud.credit_ledger FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC;
-- 同 0001 使用 DO 块安全 REVOKE anon / authenticated 对表与序列的权限，并 ENABLE ROW LEVEL SECURITY
```

### 3.2 锁序、防透支预扣与结算不变量

1. **全库唯一锁序（防 AB-BA 死锁）**：所有涉及账户与预扣的事务，**永远先锁 `cloud.credit_accounts`（`SELECT ... FOR UPDATE`），再读/写 `cloud.credit_reservations`**；后台 GC 先查出存在过期 `held` 记录的去重 `user_id` 列表，再按单用户开独立小事务（先锁 `credit_accounts` 再批量将过期 `held` 置 `expired` 并退回 `balance_micro`）。
2. **短事务隔离**：`Reserve` 事务在打开上游 DeepSeek HTTP 连接之前**必须提交**，绝不在流式传输期间占用 `pgxpool` 连接。
3. **精度与费率**：
   - `MicroCreditsPerCredit = 1_000_000`，`DefaultInitialGrantMicro = 100_000_000`（100 积分 = ¥1.00）；
   - 默认 `deepseek-flash` 峰值固定费率（可经 `CLOUD_LLM_PRICING_JSON` 覆盖，启动校验所有费率 `>= 0`）：
     - `InputMissMicroPer1M = 200_000_000`（200 积分/1M）
     - `InputHitMicroPer1M = 4_000_000`（4 积分/1M）
     - `OutputMicroPer1M = 800_000_000`（800 积分/1M）
   - 计费公式：每项采用 `math/big` 精确计算 `ceil(tokens * rateMicroPer1M / 1_000_000)`，杜绝 `int64` 溢出与小额归零。
4. **严格输入估算、白名单与基于本请求 `reserved` 的 `max_tokens` 收敛**：
   - `DeepSeekAdapter` 解析请求 JSON 后仅白名单转发安全字段（`messages`、`tools`、`tool_choice`、`response_format`、`temperature`、`top_p`、`stop`、`presence_penalty`、`frequency_penalty`、`thinking`、`reasoning_effort`、`stream`），强制 `model = spec.UpstreamModel`、`n = 1`（拒绝 `n > 1`）、将 `max_completion_tokens` 折入 `requestedMaxTokens` 并剥离、当 `stream: true` 时强制覆盖 `stream_options: { "include_usage": true }`（`stream: false` 时显式删除 `stream_options`）。
   - 输入估算覆盖完整序列化 prompt 面：`messages` 内文本 + `tool_calls` + `reasoning_content` + `tools` + `tool_choice` + `response_format` 的 UTF-8 字节 `/3`（`image_url` 块不按 base64 字节计、固定按 `2000` tokens/张计），最小 `100` tokens；计算 `estInputCost = CalculateCost(cacheHit=0, cacheMiss=estInputTokens, output=0)`。
   - 预扣校验（`Reserve` 事务内）：
     - 若提供 `sidHash`（32 字节），先校验 `SELECT 1 FROM cloud.sessions WHERE id = $1 AND user_id = $2 AND session_expires_at > now()`，不存在则返 `ErrSessionRevoked`（`401`）；
     - 幂等确保账户已领券；锁定账户行；检查活跃 `held` 预扣数 `< MaxConcurrentStreamsPerUser`（默认 3，超限返 `429`）；
     - 要求 `balance_micro >= estInputCost + minOutputCost`（`minOutputTokens = 64`），不足即返 `ErrInsufficientCredits`（`402`）；
     - 设 `reserveOutputCap = 16384`（默认可配），`desiredOutputTokens = min(requestedOrDefaultMaxTokens, reserveOutputCap)`，`desiredReserve = estInputCost + CalculateCost(0, 0, desiredOutputTokens)`，实际预扣 `reserved = min(balance_micro, desiredReserve)`；
     - **严格仅基于本请求自身 `reserved` 计算上游 `max_tokens`**（绝不读取与其他并发流共享的未预扣 `balance_micro`）：`outputBudget = reserved - estInputCost`，`upstreamMaxTokens = min(requestedOrDefaultMaxTokens, floor(outputBudget * 1_000_000 / outputRate))`；若 `upstreamMaxTokens < 64` 返 `402`；
     - 扣减 `balance_micro -= reserved`、`reserved_micro += reserved`，写入 `credit_reservations (status='held', expires_at=now()+15m)`。
5. **流式超时、结算与 `expired -> settled` 防逃单**：
   - 入口即调用 `rc := http.NewResponseController(w); _ = rc.SetWriteDeadline(time.Time{}); _ = rc.SetReadDeadline(time.Now().Add(60 * time.Second))` 解除 `http.Server` 15s 读写超时对大请求与 TTFB/非流式的误杀；
   - 上游流采用独立 `http.Client{ Timeout: 0 }`（池化 `Transport` + `ResponseHeaderTimeout: 90s` + 禁全部重定向），单次流硬上限 `streamMaxDuration = 8m`（严格小于 `reservationTTL = 15m`），每次 SSE 写出前设置 `60s` 写超时（防慢速读 Slowloris）；
   - SSE 使用 `bufio.Reader.ReadBytes('\n')`（单行 4MB 上限）逐行零缓冲透传 + `rc.Flush()`；处理 `\r\n` 与 `data:` 后可选空格；
   - DeepSeek `usage` 解析：`cacheHit = max(prompt_cache_hit_tokens, prompt_tokens_details.cached_tokens)`，若 `prompt_cache_miss_tokens == 0 && prompt_tokens > cacheHit` 则回退 `cacheMiss = prompt_tokens - cacheHit`，负数一律钳制为 0；
   - **断连与错误结算**：
     - 仅在真正上游返回非 2xx 或建连前错误（且客户端未主动取消）时 `Release` 全额退还；
     - 一旦上游请求已发出后客户端取消（含预建连后断连与流中途断连），即使未收到 `usage` 也按 `estInputTokens + max(0, emittedOutputBytes/3)` 估算结算（`settlement_mode: "estimated_disconnect"`）；
   - **`Settle` 状态机**：
     - `held -> settled`：扣 `actual`（超出 `reserved` 部分最多追扣至 `balance_micro = 0`，差额记 `metadata.uncollected_micro`），退还 `reserved - actual`，减 `reserved_micro`；
     - **`expired -> settled`（防超时逃单）**：不空返！将状态改为 `settled`，直接从 `balance_micro` 扣减 `min(actual, balance_micro)`（不动 `reserved_micro`），差额记 `metadata.uncollected_micro`；
     - `settled` / `released`：幂等返回。
   - **优雅关停**：`main.go` 收到信号后先取消 `drainCtx`（中止在跑 SSE 流使其在 `srv.Shutdown` 内触发同步/登记式结算），再执行 `srv.Shutdown(15s)` → `cancelGC()` → `WaitBackground()`（等待 `sessionMgr`、`creditsSvc`、`llmProxy` 全部 `bgWG` 完成）→ `pool.Close()`。

### 3.3 HTTP 端点、错误契约与既有 Backlog 全量加固

- 端点总览：
  - `POST /v1/auth/llm-token`：Cookie (`RequireAuth`) + CSRF + Auth LRU 限流 + 64KB body 限制 → `200 { token, expiresAt }`。
  - `GET /v1/credits/balance`：Cookie (`RequireAuth`) + Auth LRU 限流 → 内部幂等调用 `EnsureAccountWithSignupGrant` → `200 { balanceMicro, reservedMicro, initialGrantMicro, scale, currency }`（`Cache-Control: no-store`）。
  - `POST /v1/llm/chat/completions`：先 IP LRU 限流 → `RequireLLMToken`（Bearer）→ 用户 LRU 限流 → 10MB `MaxBytesReader`（超限精确映射 `413`）→ DeepSeek 代理；余额不足返回 `402 {"error":{"code":"insufficient_credits","type":"insufficient_credits","message":"Your free Spherse credits have been exhausted."}}`。
  - `HandleCallback` 登录成功后**尽力而为（best-effort）**调用 `EnsureAccountWithSignupGrant`（失败仅记 warn，不阻断登录）。
  - 若 `DEEPSEEK_API_KEY` 未配置，`/v1/llm/*` 返回 `503 {"error":{"code":"llm_proxy_disabled","message":"LLM proxy is not configured"}}`，不影响 `/v1/auth/*` 与 `/v1/credits/*`。
- **一并收口的 `services/cloud` 既有 Backlog 项**：
  1. `statusRecorder` 实现 `Unwrap() http.ResponseWriter` 并记录 `wroteHeader`；`withPanicRecovery` 置于 `withCORS` 内侧（保留 `X-Request-Id`/安全头/CORS，已写头后不再二次写 500）。
  2. `ipRateLimiter` 改为 `container/list` 有界 LRU 淘汰（4096 满时淘汰最老项）并改用 `AllowN(now, 1)`，覆盖 `/v1/auth/`、`/v1/credits/` 与 `/v1/llm/`。
  3. `withSecurityHeaders` 全路由补 `Content-Security-Policy: frame-ancestors 'none'`，并对 `/v1/auth/*`、`/v1/credits/*`、`/v1/llm/*` 统一加 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`（SSE 响应显式设 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`）。
  4. `ParseKeyRing` 错误不输出原始 `item` 或超长 `id`（改报条目索引），防止密钥泄漏到日志。
  5. `config.Load` 在 `CLOUD_ENV=prod` 校验 `DATABASE_URL` 及非空 `MIGRATION_DATABASE_URL` 的 `sslmode` 为 `require`/`verify-ca`/`verify-full`（兼容 URI 与 libpq `key=value` 两种写法）。
  6. `supabase.Client` 与 LLM 客户端均使用池化 `http.Transport`（`MaxIdleConns: 100`, `MaxIdleConnsPerHost: 32`）并禁用全部重定向；`Logout`/`postToken` 关闭前 drain 有界响应体。
  7. `JWKSVerifier` 通过包装 `http.RoundTripper` 精确追踪 JWKS HTTP 请求的原子 `lastSuccessNano` / `lastErrNano`，区分已退休 `kid`（返回 `ErrUnknownKID`，`session.Manager.verifyFastPath` 将其视为 `needRefresh = true` 无感刷新而非登出或 503）与 JWKS 网络不可用（`ErrJWKSUnavailable` → 503）。
  8. `session.Manager.refreshSingleflight` 在返回前由互斥锁 + `shuttingDown` 同步登记 `bgWG.Add(1)`，根除 `Add` 与 `Wait` 并发竞态。
  9. 当 `cfg.SecureCookies()` 为真时，会话 Cookie 使用 `__Host-spherse_sid`（`Path=/`），OAuth 事务 Cookie 使用 `__Host-spherse_oauth_tx`（`Path=/`）；`HandleLogout` 同步清除旧名 `spherse_sid` 避免残留。

---

## 4. Core / Contracts / RPC / Browser / App 接入设计

### 4.1 Contracts（`@spherse/contracts`）
- `packages/contracts/src/cloud-auth.ts`：新增 `cloudLlmTokenResponse`、`cloudCreditsBalanceResponse`（`balanceMicro`/`reservedMicro`/`initialGrantMicro`/`scale` 均为 `Type.Integer({ minimum: 0 })`，`currency: Type.Literal("credits")`）及 parser 并从 `index.ts` 导出。
- `packages/contracts/src/settings.ts`：`providerCatalogItem.auth.type` 增加 `Type.Literal("cloud")`。
- `packages/contracts/src/websocket.ts`：`ErrorEventCode.InsufficientCredits = "INSUFFICIENT_CREDITS"`。
- `packages/contracts/src/rpc-methods.ts`：新增 app 级方法 `settings.syncCloudAuth`（`{ authenticated: boolean }` → `{ ok: boolean, defaultModel: string }`）。

### 4.2 Core（`@spherse/core`）
- `packages/core/src/types.ts`：`ProviderCatalogItem.auth.type` 同步增加 `"cloud"`；导出 `CloudProviderConfig`、`CloudAuthStatus`（`"unknown" | "signed-in" | "signed-out"`）。
- `packages/core/src/services/models/catalog.ts` & `models-service.ts`：
  - 导出常量 `SPHERSE_CLOUD_PROVIDER_ID = "spherse"`、`SPHERSE_CLOUD_DEFAULT_MODEL_ID = "deepseek-flash"`、`SPHERSE_CLOUD_DEFAULT_MODEL = "spherse/deepseek-flash"`；
  - 完整克隆 `deepseekProvider()` 的 `deepseek-flash` 模型定义（保留 `compat`、`reasoning`、`thinkingLevelMap`、`input`、`inputLimits`、`contextWindow`、`maxTokens`、`cost`），仅覆写 `provider: "spherse"` 与 `baseUrl: config.baseUrl`；
  - 流包装器：① 使用 `new Headers(init?.headers)` 清除 `user-agent` 与所有 `x-stainless-*`（防御性处理 OpenAI SDK 增量头），同时透传 `options?.fetch ?? globalThis.fetch`；② 遇 `401` 且请求体可重放（非 `Request` 实例、非 `ReadableStream`）且未 abort 时，先 `await res.body?.cancel().catch(() => {})`，调 `onTokenInvalidated?.()` 重取新 token（若为空则返回原 401）后重试一次；
  - `auth.apiKey.resolve()` 在 `cloudAuthStatus === "signed-out"` 时直接返回 `undefined`；在 `"signed-in"` 或冷启动 `"unknown"` 窗口调用 `getToken()`（避免首屏 `/v1/auth/me` 未完即发消息的冷启动竞态）；
  - `getSupportedProviders()` 当云供应商已注册时将 `spherse` 置于首位（`auth: { type: "cloud", envKeys: [] }`）；
  - `ModelsHandle` 暴露 `configureCloudProvider`、`setCloudAuthStatus`、`isCloudProviderEnabled`、`getRuntimeConfiguredProviders`；同步更新 `packages/core/src/__tests__/exports.test.ts`。

### 4.3 RPC（`@spherse/rpc`）
- `packages/rpc/src/model-settings/normalize.ts` & `store.ts`：在加载规范化与写入合并两处均剥离 `providers.spherse`，并在 `customProviders` 中拒绝保留 ID `"spherse"`。
- `packages/rpc/src/model-settings/run-config-fanout.ts`：移除 `if (defaultModel)` 拦截，始终向所有打开项目传播 `sessions.setDefaultModel(defaultModel || undefined)`，保证登出清空默认模型后在跑项目立即生效。
- `packages/rpc/src/model-settings/port.ts`：
  - `sanitize()` 合并 `models.getRuntimeConfiguredProviders?.()`；
  - 新增 `syncCloudAuth(authenticated: boolean)`：当 `!models.isCloudProviderEnabled?.()` 时严格 no-op；否则更新 `models.setCloudAuthStatus(authenticated ? "signed-in" : "signed-out")`，并在 `authenticated === true && !defaultModel` 时自动设为 `spherse/deepseek-flash`，在 `authenticated === false && defaultModel.startsWith("spherse/")` 时清空 `defaultModel`（均经 `apply` 落盘并 fanout）。
- `packages/rpc/src/methods/settings-global-group.ts`：注册 `settings.syncCloudAuth`，同步更新 `method-schema-map.test.ts` 与 `method-result-samples.ts`。
- `packages/rpc/src/chat/classify-run-error.ts`：`status === 402` → `ErrorEventCode.InsufficientCredits`，并补充 `/no api key for provider/i` 归类 `ErrorEventCode.Auth`。

### 4.4 Browser 壳（`@spherse/browser`）
- 修复 `packages/browser/src/channel.ts`：使用 `typeof globalThis.location !== "undefined" ? globalThis.location.hostname : ""` 消除 DedicatedWorker 与主线程的 4D Gate 裂脑。
- Worker 侧（`packages/browser/src/worker/cloud-token-provider.ts` & `rpc-app.ts`）：按 `resolveBrowserChannel() !== "prod" && Boolean(apiBaseUrl)` 注册 `spherse` 供应商，Worker 内存缓存 5m token（in-flight 去重 + 提前 60s 刷新 + `clear()` 供登出与 401 失效调用）。
- 主线程侧（`packages/browser/src/auth/cloud-auth.ts` & `main.tsx`）：
  - `AuthHostApi` 扩展 `CloudCreditsState`、`getCreditsState()`、`refreshCredits()`、`onCreditsStateChange()`；
  - 在 `createBrowserAuthApi` 内部接入可选 `onSyncAuthToRuntime?: (authenticated: boolean) => Promise<void>`（由 `main.tsx` 绑定至共享 RPC `settings.syncCloudAuth`）：每当认证态落定为 `"signed-in"` 或 `"signed-out"`（严格跳过 `"loading"` 与 `"error"`，且对相同值去重）时，**先 `await onSyncAuthToRuntime(authenticated)` 再派发 `onAuthStateChange` 通知 UI**，彻底消除与 `useSettingsForm` 的时序竞态；
  - `main.tsx` 挂载时主动调用 `void bridge.auth?.getAuthState()` 驱动刷新页后的登录态恢复与 Worker 同步，并在 `lease.onTakenOver` 清理订阅。

### 4.5 Frontend UI 与 i18n（`@spherse/app` & `@spherse/i18n`）
- 4D Gate：保持 `"cloud-auth": { surfaces: BROWSER_ONLY, channels: NON_PROD_CHANNELS }` + `Boolean(bridge.auth)`。
- Settings 文本模型 Tab：
  - 搜索框同步匹配 `config.models` 的 `id`/`name`，输入 `deepseek` 可同时命中 `Spherse` 与 `DeepSeek`；
  - 新增 `CloudProviderCard`（当 `config.auth.type === "cloud" && cloudAuthEnabled` 时渲染）：未登录展示免费额度引导与跳转账户 Tab 按钮；已登录无 API Key 框，展示连接/耗尽徽标、保留 2 位小数余额（`0 < balanceMicro < 10_000` 显示 `< 0.01`）、进度条、手动刷新按钮与模型标签；
  - `AccountPanel` 登录后同步展示剩余积分概览；打开文本模型或账户 Tab 时若已登录自动刷新一次余额；
  - `useSettingsForm` 订阅 `bridge.auth.onAuthStateChange`（由于已串行在 `syncCloudAuth` 之后），认证态变化时自动重拉 `getModelSettings()` 刷新下拉框与默认模型。
- Chat 402 体验与余额自动刷新：
  - `classify-error.ts` 前置识别 `402` / `insufficient_credits` / `quota exhausted` → `ErrorEventCode.InsufficientCredits`，并补充 `/no api key for provider/i` → `ErrorEventCode.Auth`；
  - `ErrorMessageSection.tsx` 对 `InsufficientCredits` 默认展开展示友好提示 +「打开模型设置」按钮，并隐藏重试按钮；
  - `Chat` 组件监听实时 `run_status` 从运行变为结束（且本轮最后一条助手消息 `provider === "spherse"`，防抖 ≥2s，绝不在历史回放时触发）后静默调用 `bridge.auth?.refreshCredits?.()`。
- `@spherse/i18n`：补齐 `zh-CN` / `zh-TW` / `en` 三语并执行 `npm run check:i18n`。
