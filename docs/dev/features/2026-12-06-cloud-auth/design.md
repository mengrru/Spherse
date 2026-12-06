# 云端账号登录与 Go 平台服务底座（一期：GitHub OAuth）

- 日期：2026-12-06
- 状态：reviewed（已通过设计审查并完成修订，待用户确认后进入实现）
- 前置调研：`docs/dev/investigation/2026-12-06-supabase-auth/README.md`
- 关联决策：`docs/dev/decisions/0006-host-bridge-shells.md`、`docs/dev/decisions/0007-contracts-in-code.md`、`docs/dev/decisions/0009-app-exports-whitelist.md`、`docs/dev/decisions/0020-unified-surface-feature-gate.md`

---

## 1. 背景与目标

Spherse 浏览器本地版（`packages/browser`）采用 SharedWorker + OPFS / IndexedDB 的 local-first 架构，后续需要补齐账号体系以支撑数据云同步、自建 Tunnel 中继与云端 Agent Runtime 等平台能力。

本期（一期）聚焦最小垂直闭环：
1. 在仓库顶层新建独立 Go 平台服务 **`services/cloud/`**，作为 Spherse 云端控制面与 Auth BFF 底座。
2. 后端对接 **Supabase Auth（仅 GitHub OAuth，PKCE）** 与 **Supabase Postgres 服务端 Session 存储（方案 B）**，前端零 Supabase SDK 依赖、零前端 token 落盘。
3. 在 `packages/app` 通过 `HostBridge.auth` 抽象账号能力，在 Settings 弹窗新增 **「账号」Tab**；一期仅在 `packages/browser` 启用，未配置云服务地址时静默降级为纯本地模式。

### 明确非目标（Out of Scope）

- 云端数据同步（OPFS / IDB 同步协议、冲突合并、云端存储）——二期基于本服务 Auth 中间件演进。
- 自建 Tunnel 中继、云端 Agent Runtime 调度。
- Desktop（Electron）与 Web（移动端远程壳）的登录实现（一期仅通过 `HostBridge.auth` 预留抽象，不启用 UI）。
- Email OTP / Google / Apple / 密码登录（一期仅 GitHub OAuth，接口保留 `provider` 扩展位）。
- 浏览器端同源 `HtmlCard` / 预览 iframe 沙箱加固（已登记为已知风险，另立安全专项处理）。

---

## 2. 总体架构与边界

```mermaid
flowchart LR
  subgraph Browser["packages/browser (spherse.mengru.work)"]
    App["@spherse/app\nSettings -> AccountPanel\nAuthNoticeBridge"]
    Bridge["BrowserHostBridge.auth\n(fetch credentials:include\n+ BroadcastChannel)"]
    App --> Bridge
  end

  subgraph Cloud["services/cloud (Go, api[-dev].spherse.mengru.work)"]
    API["HTTP API / Middleware\nCORS -> RateLimit -> CSRF -> Auth"]
    SM["SessionManager\n(singleflight + DB Lease/CAS)"]
    SB["SupabaseClient + JWKS Verifier"]
    API --> SM
    SM --> SB
  end

  subgraph Supabase["Supabase Project (Dev / Prod)"]
    GoTrue["Supabase Auth (GoTrue)\n/auth/v1/* + ES256 JWKS"]
    PG["Postgres\ncloud.sessions (独立 schema)"]
  end

  GitHub["GitHub OAuth"]

  Bridge -- "HTTPS + SameSite=Lax HttpOnly Cookie" --> API
  SM -- "pgx/v5 ExecMode (Supavisor 6543)" --> PG
  SB -- "REST + JWKS" --> GoTrue
  GoTrue <--> GitHub
```

### 2.1 跨层依赖与隔离红线

1. **Monorepo 隔离**：`services/cloud/` 是独立 Go module（`github.com/mengrru/Spherse/services/cloud`），**不加入**根 `package.json` 的 npm `workspaces`，不影响现有 `npm run lint` / `build` / `typecheck` / `test` 与 Electron E2E。
2. **离线与测试零耦合**：`packages/browser` 未设置 `VITE_CLOUD_API_BASE_URL` 时，`bridge.auth` 为 `undefined`，不发起任何云端请求，Settings 不渲染「账号」Tab。
3. **跨语言契约单一来源**：`services/cloud/openapi.yaml` 与 `packages/contracts/src/cloud-auth.ts`（TypeBox schema + parser）共同约束 `/v1/auth/*` 边界，双方单测共享同一组典型 JSON golden 样本防漂移；前端消费响应一律经 `@spherse/contracts` 的 parser 校验。
4. **域名无关设计**：所有前端与服务端 Origin、回调地址均由环境变量注入，Session Cookie 保持 **Host-Only（不设置 `Domain` 属性）**。当前使用 `spherse.mengru.work` + `api-dev.spherse.mengru.work` / `api.spherse.mengru.work`，未来迁移至 `spherse.org` + `api.spherse.org` 仅需改配置与 Supabase 白名单，代码零改动。

---

## 3. Go 平台服务设计（`services/cloud/`）

### 3.1 目录结构

采用模块化单体（Modular Monolith）结构，按领域划分 `internal/`，为二期 `internal/sync`、`internal/tunnel` 留出并列目录位：

```text
services/cloud/
├── cmd/cloud/main.go               # 启动装配：加载配置、建 DB 连接池、执行迁移、拉起 JWKS 缓存与 HTTP Server、优雅关停
├── internal/
│   ├── config/config.go            # 环境变量加载、启动期强校验与 return_to 白名单解析
│   ├── crypto/cipher.go            # AES-256-GCM 加解密（多 keyID 版本前缀 + AAD 域隔离）
│   ├── db/
│   │   ├── pool.go                 # pgxpool 初始化（pgx.QueryExecModeExec 兼容 Supavisor 6543）
│   │   ├── migrate.go              # 启动期单事务 pg_advisory_xact_lock 顺序执行内嵌 SQL 迁移
│   │   └── migrations/
│   │       └── 0001_init_cloud_sessions.sql
│   ├── supabase/
│   │   ├── client.go               # GoTrue REST 客户端：AuthorizeURL / ExchangePKCE / RefreshToken / Logout + 结构化错误码解析
│   │   └── jwks.go                 # 非对称 JWT 本地验签（ES256/RS256，keyfunc 后台刷新 + 未知 kid 限频刷新，校验 iss/aud/exp）
│   ├── session/
│   │   ├── store.go                # SessionStore 接口 + PostgresSessionStore 实现
│   │   └── manager.go              # Create / Resolve（singleflight + 短事务 Lease/CAS 刷新）/ Revoke（先删后通知）/ 分批 GC
│   └── httpapi/
│       ├── router.go               # Go 1.22+ net/http.ServeMux 路由注册
│       ├── middleware.go           # RequestID / slog / CORS(含 OPTIONS) / RateLimit / CSRF / AuthContext
│       ├── auth_handlers.go        # /v1/auth/{login,callback,me,logout} + 统一 Cookie 构造器
│       └── health.go               # /healthz（进程存活）、/readyz（DB ping + JWKS 就绪）
├── openapi.yaml                    # 云端 HTTP 边界契约
├── Dockerfile                      # 多阶段构建（golang builder → distroless/static）
├── go.mod
└── go.sum
```

### 3.2 数据库 Schema 设计（方案 B：Supabase Postgres）

**安全隔离原则**：在 Postgres 中建立独立 schema `cloud`（不放 `public`），回收 `PUBLIC`/`anon`/`authenticated` 在 schema、表与未来默认对象上的全部权限，并对 `cloud.sessions` 开启 RLS（不建任何 `anon`/`authenticated` policy）作为纵深防御与 Supabase Security Advisor 合规保证。`services/cloud` 通过专用连接串（生产建议使用最小权限角色或受保护的直连/Pooler 凭据）访问 `cloud` schema。

```sql
-- 0001_init_cloud_sessions.sql
CREATE SCHEMA IF NOT EXISTS cloud;

REVOKE ALL ON SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA cloud FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA cloud FROM authenticated';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS cloud.sessions (
  id                 BYTEA PRIMARY KEY,                 -- SHA-256(raw_sid_cookie)，库泄漏也不可反推原始 Cookie
  user_id            UUID NOT NULL,                     -- 对应 Supabase auth.users.id（不建跨 schema FK，便于本地纯 Postgres 测试）
  email              TEXT,
  display_name       TEXT,
  avatar_url         TEXT,
  provider           TEXT NOT NULL,                     -- 如 'github'
  access_token_enc   BYTEA NOT NULL,                    -- AES-256-GCM(AAD: keyID|access|sidHash)
  refresh_token_enc  BYTEA NOT NULL,                    -- AES-256-GCM(AAD: keyID|refresh|sidHash)
  access_expires_at  TIMESTAMPTZ NOT NULL,              -- 取自验签后 JWT 的 exp claim
  session_expires_at TIMESTAMPTZ NOT NULL,              -- 滑动过期上限（默认 30 天）
  refreshing_until   TIMESTAMPTZ,                       -- 短事务刷新租约，防止跨实例并发刷新与长事务持锁
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_user_id
  ON cloud.sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_expires_at
  ON cloud.sessions (session_expires_at);

REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM anon';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON TABLES FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON TABLES FROM authenticated';
  END IF;
END
$$;

ALTER TABLE cloud.sessions ENABLE ROW LEVEL SECURITY;
```

**Supavisor Transaction Pooler（6543 端口）严格兼容设计**：
- **连接池执行模式**：`pgxpool` 强制配置 `ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec`（无名 extended protocol，无 cached prepared statement，原生兼容 Supavisor 6543 且保留 `BYTEA`/`UUID`/`TIMESTAMPTZ` 二进制参数绑定，不退化为文本拼接 `SimpleProtocol`）。
- **迁移并发锁**：迁移元数据表 `cloud.schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`；启动迁移在**单个事务内**使用**事务级锁 `pg_advisory_xact_lock(key)`**（随 `COMMIT`/`ROLLBACK` 自动释放，绝不使用 Session 级 `pg_advisory_lock` 以免污染 Transaction Pooler）。同时支持可选环境变量 `MIGRATION_DATABASE_URL`（直连 / Session Pooler 5432），为未来需执行非事务 DDL（如 `CREATE INDEX CONCURRENTLY`）预留出口。
- **分批过期清理（GC）**：后台 goroutine 每小时分批清理过期行，单批上限 1000 行且不阻塞热行：
  ```sql
  DELETE FROM cloud.sessions
  WHERE id IN (
    SELECT id FROM cloud.sessions
    WHERE session_expires_at < now()
    LIMIT 1000
    FOR UPDATE SKIP LOCKED
  );
  ```
  后台 GC 与异步 `last_seen_at` 更新均注册进服务级 `sync.WaitGroup` 并使用独立短超时 context，优雅关停时先停止接收新请求、等待后台任务收敛后再 `pool.Close()`。

### 3.3 Cookie、加密与安全防护

| Cookie 名称 | 作用域与属性 | 内容 | 生命周期 |
|---|---|---|---|
| `spherse_oauth_tx` | Host-Only, `HttpOnly`, `SameSite=Lax`, `Path=/v1/auth/callback`, `Secure`（非本地 HTTP dev） | AES-256-GCM 加密的 JSON：`{ code_verifier, provider, return_to, expires_at }` | 5 分钟（`Max-Age=300`），回调后复用统一构造器严格按同 `Path` 立即清除 |
| `spherse_sid` | Host-Only, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure`（非本地 HTTP dev） | 32 字节密码学随机数的 base64url（43 字符），DB 仅存其 SHA-256 哈希 | 30 天滑动续期（`Max-Age=2592000`） |

> 注：一期为保持 dev/prod Cookie 名称一致暂不启用 `__Host-` 前缀，统一以「Host-Only + `Path=/` + `Secure`（生产强制）」保障等价边界。

**AES-256-GCM 密钥轮换与 AAD 域隔离（`SESSION_ENC_KEYS`）**：
- 格式：`v1:<base64-32bytes>[,v0:<base64-32bytes>]`；首个 key 用于新写入加密，全部 key 用于解密；密文布局为 `keyIDLen(1B) || keyID || nonce(12B) || ciphertext+tag`。
- **AAD 绑定**：所有加密/解密必须传入上下文 AAD——
  - `spherse_oauth_tx`：`keyID + "|oauth_tx"`
  - `access_token_enc`：`keyID + "|access|" + hex(sidHash)`
  - `refresh_token_enc`：`keyID + "|refresh|" + hex(sidHash)`
  防止密文在不同列、不同会话或 Cookie 与 DB 之间被替换重放。

**中间件顺序、HTTP Server 防护与安全头**：
- **严格中间件顺序**：
  `RequestID → StructuredLogging → SecurityHeaders → CORS(含 OPTIONS 短路 204) → RateLimit → CSRF(仅非 GET/HEAD/OPTIONS) → RouteHandler`
  （确保浏览器 `OPTIONS` 预检在 CORS 层直接短路返回 `204`，不被 CSRF 校验拦截。）
- **CORS**：响应始终输出 `Vary: Origin`。仅当请求 `Origin` 精确命中 `ALLOWED_ORIGINS` 时才输出 `Access-Control-Allow-Origin: <origin>` 与 `Access-Control-Allow-Credentials: true`；预检允许方法 `GET, POST, OPTIONS` 与请求头 `Content-Type, X-Spherse-Client`。
- **CSRF（针对 `POST /v1/auth/logout` 等非安全方法）**：双重校验——① 请求 `Origin` 必须在 `ALLOWED_ORIGINS` 内（缺失则 `403`）；② 必须携带 `X-Spherse-Client: browser`。
- **Auth 端点安全响应头**：所有 `/v1/auth/*` 响应统一附加 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`（防止回调 URL 中的 `?code=` 经 Referer 外泄）。
- **HTTP Server 防 DoS**：显式配置 `ReadHeaderTimeout: 5s`、`ReadTimeout: 15s`、`WriteTimeout: 15s`、`IdleTimeout: 60s`、`MaxHeaderBytes: 64 << 10`；在 `/v1/auth/*` 启用按客户端 IP 的轻量令牌桶限流（防恶意伪造 Cookie 穿透查库）。

**`return_to` 严格校验与安全拼接**：
1. 最大长度 ≤ **2048 字节**（确保加密后的 `spherse_oauth_tx` 远小于浏览器 4096B Cookie 上限）。
2. 禁止控制字符（`\r`/`\n`/`\x00`）与反斜杠 `\`。
3. 经 `net/url.Parse` 解析后：必须是绝对 URL、无 `UserInfo`、`CLOUD_ENV=prod` 仅允许 `https`（dev 允许 `http`/`https`）。
4. 禁止编码路径绕过（`u.RawPath != ""` 拒绝）与路径穿越段（将 `u.Path` 按 `/` 切分，任一段为 `.` 或 `..` 即拒绝）。
5. 按 **scheme + host 精确相等 + 路径段边界前缀匹配** 命中 `ALLOWED_RETURN_PREFIXES`：将配置前缀归一化为带尾斜杠形式（如 `/dev/browser/`），允许 `u.Path` 等于去掉尾斜杠的精确路径（`/dev/browser`）或以带尾斜杠前缀开头（`/dev/browser/...`），拦截 `/dev/browser-evil`。
6. `Fragment` 仅允许为空或以 `/` 开头（适配 `HashRouter`）。
7. 回调回跳附加 `auth` / `auth_error` 参数时，一律基于解析后的 `url.URL` 使用 `q := u.Query(); q.Set(...); u.RawQuery = q.Encode()`，完整保留原 `Fragment` 与其他 query，严禁字符串直拼。

### 3.4 OAuth + PKCE 协议与 Session 刷新细节

**已实测前置验证（2026-12-06）**：
- Dev（`xgqluspkzcacfaazuynl.supabase.co`）与 Prod（`vrzbbifoxuyyvqknbrrj.supabase.co`）两个项目的 `/auth/v1/.well-known/jwks.json` **均已实测返回非空 `ES256`（P-256）公钥**。
- JWKS 验签使用 `github.com/golang-jwt/jwt/v5` + `github.com/MicahParks/keyfunc/v3`：限定 `jwt.WithValidMethods([]string{"ES256", "RS256"})`、`jwt.WithLeeway(30 * time.Second)`、校验 `iss == {SUPABASE_URL}/auth/v1`、`aud == "authenticated"`、`exp` 与 `sub`；启用带限频冷却的未知 `kid` 刷新，以平滑应对 Supabase 密钥轮换。

**Supabase GoTrue PKCE 约束**：`/auth/v1/authorize` 由 GoTrue 内部生成并校验 OAuth `state`，**不得**附加自定义 `state` query 参数；登录 CSRF 由加密 `HttpOnly` Cookie `spherse_oauth_tx` 中绑定的随机 PKCE `code_verifier` 保障。

#### 端点 1：`GET /v1/auth/login`
- Query：`provider`（一期仅允许 `"github"`）、`return_to`（可选，校验白名单；省略时取 `ALLOWED_RETURN_PREFIXES[0]`）。
- 生成 32B 随机 `code_verifier` → `code_challenge = base64url_raw(sha256(code_verifier))`，加密写入 `spherse_oauth_tx`（5 分钟有效），302 跳转：
  `{SUPABASE_URL}/auth/v1/authorize?provider=github&redirect_to={url.QueryEscape(PUBLIC_BASE_URL + "/v1/auth/callback")}&code_challenge={code_challenge}&code_challenge_method=s256`

#### 端点 2：`GET /v1/auth/callback`
- 无论成功失败，均以统一 Cookie 构造器清除 `spherse_oauth_tx`（严格匹配 `Path=/v1/auth/callback`）。
- 若 `spherse_oauth_tx` 缺失、解密失败或过期 → 302 跳回默认前端地址并附 `?auth_error=session_expired`。
- 一旦 `tx` 解密并二次校验 `tx.return_to` 通过，**后续任意错误均 302 跳回 `tx.return_to` 并附受控 `auth_error` 码**（绝不把用户困在 API 域名空白页）：
  - query 含 `error=access_denied` → `auth_error=cancelled`；其他 `error` 或 `code` 缺失 → `auth_error=oauth_failed`。
  - 下游换票失败、JWKS 验签失败或 DB 写失败 → 记录服务端 `ERROR` 日志并 302 跳回 `tx.return_to?auth_error=oauth_failed`。
- 正常分支：
  1. `POST {SUPABASE_URL}/auth/v1/token?grant_type=pkce`（`apikey: {SUPABASE_PUBLISHABLE_KEY}`，`{"auth_code": code, "code_verifier": tx.code_verifier}`）。
  2. JWKS 本地验签 `access_token`，提取 `claims.ExpiresAt.Time` 作为 `access_expires_at`，校验 `claims.Subject == user.ID`。
  3. 清洗用户信息：
     - `email` / `displayName`：`strings.TrimSpace` 后空串归一为 `nil`（`displayName` 依次取 `full_name` → `name` → `user_name` → `email`）。
     - `avatarUrl`：校验仅允许 `https://`（本地 dev 允许 `http://`）且长度 ≤ 2048，不合法归一为 `nil`。
  4. 生成 32B 随机 `sid` → `sidHash = sha256(sid)`，用带 `sidHash` 的 AAD 加密 `access_token` / `refresh_token`，插入 `cloud.sessions`。
  5. 若请求已带旧 `spherse_sid` Cookie，删除旧 session 行（防 session fixation 与残留）。
  6. 写入新 `spherse_sid` Cookie，302 跳回 `tx.return_to` 并通过 `url.URL` 安全附加 `auth=signed_in`。

#### 端点 3：`GET /v1/auth/me`（非长事务 Lease + CAS 刷新）
1. 读取 `spherse_sid` Cookie；缺失或解码失败 → `200 { "authenticated": false }`。
2. 按 `sha256(sid)` 查 `cloud.sessions`（`session_expires_at > now()`）；未命中 → 清 Cookie，返回 `200 { "authenticated": false }`。
3. **快路径**（`access_expires_at > now() + 60s`）：
   - 解密 `access_token` 并做 JWKS 本地验签：
     - 验签通过：若距 `last_seen_at` 超过 5 分钟，提交受控后台异步更新（带 2s 超时与 `WaitGroup`，不用 `r.Context()`）；返回 `200 { "authenticated": true, "user": ... }`。
     - 若返回 `jwt.ErrTokenExpired`：平滑落入下方刷新路径。
     - 若为其他签名/声明非法错误：记录 `WARN` 日志并清除该失效 session（返回 `{ "authenticated": false }`）。
4. **刷新路径**（`access_expires_at <= now() + 60s`）——**严禁在 DB 事务持锁期间发外部 HTTP 请求**：
   - 使用进程内 `singleflight.DoChan(sidHashHex, ...)` 合并同实例并发请求，并以 `select { case res := <-ch: ... case <-r.Context().Done(): ... }` 隔离单个请求取消，避免取消污染共享刷新任务；刷新内部使用 `context.WithoutCancel(ctx)` + 8s 独立超时。
   - **Step 1（短事务租约，<5ms）**：
     ```sql
     UPDATE cloud.sessions
     SET refreshing_until = now() + interval '15 seconds'
     WHERE id = $1
       AND session_expires_at > now()
       AND (refreshing_until IS NULL OR refreshing_until < now())
     RETURNING user_id, email, display_name, avatar_url, provider,
               access_token_enc, refresh_token_enc, access_expires_at;
     ```
     - 若未抢到租约（跨实例并发刷新中）：短暂退避重试重读 DB（如 150ms / 300ms / 600ms，至多 3 次）；若读取到已被刷新且未临期的 token 直接走快路径返回；若仍被占租约返回 `503 auth_upstream_unavailable`。
     - 若抢到租约但行已刷新（`access_expires_at > now() + 60s`）：清除 `refreshing_until = NULL` 并直接返回。
   - **Step 2（无 DB 连接占用）**：调 `POST {SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`。
   - **Step 3（精细错误区分 + CAS 写回，<5ms）**：
     - **明确 token 失效错误码**（GoTrue JSON `error_code` 或 `error` 命中 `refresh_token_not_found`、`refresh_token_already_used`、`invalid_grant`、`session_not_found`、`user_banned`）：`DELETE FROM cloud.sessions WHERE id = $1`，通知 handler 清 Cookie，返回 `200 { "authenticated": false }`（在未来 `RequireAuth` 业务接口则返回 `401`）。
     - **临时故障 / 配置故障**（`429`、非 token 失效类 `401`/`403` 如 invalid `apikey`、`5xx`、网络超时）：清除 `refreshing_until = NULL`，**保留库内 Session 与 Cookie**，记录 `ERROR` 告警日志，返回 `503 { "error": { "code": "auth_upstream_unavailable", "message": "..." } }`。
     - **刷新成功**：JWKS 验签新 `access_token`（取其 `exp`），重新加密新 token 对，执行严格 CAS 更新（`UPDATE` 而非 `UPSERT`，防止并发登出后把已删 session 复活）：
       ```sql
       UPDATE cloud.sessions
       SET access_token_enc = $2,
           refresh_token_enc = $3,
           access_expires_at = $4,
           session_expires_at = now() + interval '30 days',
           email = $5,
           display_name = $6,
           avatar_url = $7,
           refreshing_until = NULL,
           updated_at = now(),
           last_seen_at = now()
       WHERE id = $1 AND refresh_token_enc = $8;
       ```
       - 若 `RowsAffected == 0`（刷新期间用户已登出）：视为已登出，返回 `{ "authenticated": false }`。
       - 否则返回 `ResolveResult{ Authenticated: true, User: ..., RenewCookie: true }`，由 HTTP handler 为**所有**合并等待的请求统一写回续期后的 `Set-Cookie`。

#### 端点 4：`POST /v1/auth/logout`
- 经 CSRF 守卫（校验 `Origin` + `X-Spherse-Client: browser`）。
- **先原子删库，后异步/限时通知上游**（消除删库前的并发鉴权窗口）：
  1. 若存在 `spherse_sid` Cookie，先执行：
     `DELETE FROM cloud.sessions WHERE id = $1 RETURNING access_token_enc, access_expires_at;`
  2. 若命中记录且 `access_expires_at > now()`，解密 `access_token`，best-effort 调用 `POST {SUPABASE_URL}/auth/v1/logout?scope=local`（3s 超时，失败只记 `WARN` 不阻塞响应；若 `access_token` 已过期则跳过上游调用）。
  3. 清除 `spherse_sid` Cookie，返回 `204 No Content`（幂等）。

### 3.5 为未来平台能力预留的中间件

`internal/httpapi/middleware.go` 提供 `RequireAuth` 中间件，经同一 `SessionManager.Resolve` 校验会话，将 `AuthIdentity{ UserID, AccessToken, SessionID }` 注入 `request.Context()`（未登录返回 `401`，上游临时不可用返回 `503`）。二期 `/v1/sync/*`、`/v1/tunnel/*` 直接挂载即可；未来 Desktop 端接入时只需新增 Bearer/Ticket 认证路径，复用同一 `SessionManager`。

---

## 4. 跨层契约与前端设计（`packages/contracts` / `packages/app` / `packages/browser`）

### 4.1 边界契约（`packages/contracts/src/cloud-auth.ts` + `services/cloud/openapi.yaml`）

对齐 `packages/contracts/README.md` 规范：域文件导出 `schemas` 对象（无 `Schema` 后缀）由 `src/index.ts` spread 到根 `schemas`，同时导出 `Static<>` 派生类型与 parser：

```ts
export const cloudAuthProvider = Type.Union([Type.Literal("github")]);

export const cloudAuthUser = Type.Object({
  id: Type.String({ minLength: 1 }),
  email: Type.Union([Type.String(), Type.Null()]),
  displayName: Type.Union([Type.String(), Type.Null()]),
  avatarUrl: Type.Union([Type.String(), Type.Null()]),
  provider: Type.String({ minLength: 1 }),
});

export const cloudAuthMeResponse = Type.Union([
  Type.Object({ authenticated: Type.Literal(false) }),
  Type.Object({ authenticated: Type.Literal(true), user: cloudAuthUser }),
]);

export const cloudAuthErrorResponse = Type.Object({
  error: Type.Object({
    code: Type.String({ minLength: 1 }),
    message: Type.String(),
  }),
});

export const schemas = {
  cloudAuthProvider,
  cloudAuthUser,
  cloudAuthMeResponse,
  cloudAuthErrorResponse,
} as const;
```

- **Go 侧 JSON 序列化红线**：`CloudAuthUser` 结构体中的 `*string` 字段（`Email`、`DisplayName`、`AvatarUrl`）**严禁使用 `omitempty`**，确保 `nil` 显式序列化为 JSON `null`，与 TypeBox 必填可空字段严格对齐。

### 4.2 `HostBridge` 抽象与四维 Feature Gate（`packages/app/src/lib/host-bridge.ts`、`feature-registry.ts`）

直接从 `@spherse/contracts` 复用 `CloudAuthProvider` 与 `CloudAuthUser`（不重复声明）；严格遵循 **ADR-0020** 统一四维 Feature Gate 规范：
1. 在 `packages/app/src/lib/feature-registry.ts` 新增 `FeatureName` 成员 `"cloud-auth"`，规则为 `surfaces: BROWSER_ONLY`（`new Set<Surface>(["browser"])`），并同步更新 `feature-registry.test.ts` 的 `BROWSER_ENABLED` 矩阵。
2. 在 `HostBridge` 新增可选子 API `readonly auth?: AuthHostApi;`。
3. 所有消费点（`SettingsTabs`、`AuthNoticeBridge`）采用与 `mobile-access` / `desktop-prefs` 一致的双守：`useFeature("cloud-auth") && Boolean(bridge.auth)`（既受 `Surface` 门控矩阵约束，又在未配置云端 URL 时静默关闭）。

```ts
import type { CloudAuthProvider, CloudAuthUser } from "@spherse/contracts";
export type { CloudAuthProvider, CloudAuthUser };

export type CloudAuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "signed-in"; user: CloudAuthUser }
  | { status: "error"; code: "network" | "server" | "invalid_response" };

export type CloudAuthCallbackNotice =
  | { kind: "signed-in" }
  | { kind: "error"; code: "cancelled" | "session_expired" | "oauth_failed" };

export interface AuthHostApi {
  readonly providers: readonly CloudAuthProvider[];
  getAuthState(): Promise<CloudAuthState>;
  refreshAuthState(): Promise<CloudAuthState>;
  onAuthStateChange(callback: (state: CloudAuthState) => void): () => void;
  signInWithOAuth(provider: CloudAuthProvider): void;
  signOut(): Promise<void>;
  consumeCallbackNotice(): CloudAuthCallbackNotice | null;
}
```

在 `HostBridge` 上新增：`readonly auth?: AuthHostApi;`。

### 4.3 浏览器壳实现（`packages/browser/src/auth/cloud-auth.ts`）

- **启用条件与可测性**：
  - 在 `packages/browser/src/vite-env.d.ts` 声明 `VITE_CLOUD_API_BASE_URL?: string`。
  - `createBrowserAuthApi(options?)` 默认读取 `import.meta.env.VITE_CLOUD_API_BASE_URL`（trim 去尾斜杠），未配置时返回 `undefined`；支持可选注入 `apiBaseUrl`、`fetchImpl`、`navigate`、`storageScope` 以便单测零副作用验证（不触发 Playwright 真实页面跳转）。
- **OAuth 回调参数提前消费（消除与 `restoreProjects` 的 `replaceState` 竞态）**：
  - 在 `createBrowserAuthApi()` 构造阶段（即 `createAppRoot` 挂载 React Router **之前**）立即解析当前 `window.location.search` 中的 `auth`（仅认 `"signed_in"`）与 `auth_error`（映射 `"cancelled"` / `"session_expired"`，其余归 `"oauth_failed"`）。
  - 若命中，立刻调用 `window.history.replaceState(window.history.state, "", cleanUrl)` 剥离这两个 query 参数（完整保留实时 `pathname`、其他 query 与 `hash`），并将结果缓存于实例字段供 `consumeCallbackNotice()` 一次性读取。
- **状态机与刷新语义**：
  - 内存态 `currentState`（初值 `{ status: "loading" }`）+ in-flight 去重 `pendingRefresh`。
  - `getAuthState()`：当 `currentState.status` 为 `"loading"` 或 `"error"` 时自动触发 `refreshAuthState()`；否则直接返回缓存态。
  - `refreshAuthState({ silent?: boolean })`：请求 `GET ${apiBase}/v1/auth/me`（`credentials: "include"`, `Accept: "application/json"`, 10s `AbortController` 超时）：
    - `res.ok`（200）：经 `parseCloudAuthMeResponse` 校验 → 更新为 `signed-in` 或 `signed-out`（校验失败 → `error/invalid_response`）。
    - 非 `2xx`（含 `4xx`/`5xx`）：若 `!silent` 更新为 `error/server`；若 `silent`（如 `visibilitychange` 后台切回）且当前已是 `signed-in`，保留现有状态不闪烁报错。
    - 网络异常 / 超时：同上（`!silent` 更新为 `error/network`）。
  - `signInWithOAuth("github")`：复用归一化后的 `assetBase()`（确保尾斜杠，兼容 `./`）与当前 `window.location.hash` 拼出干净 `return_to`，调用 `navigate(`${apiBase}/v1/auth/login?provider=github&return_to=${encodeURIComponent(returnTo)}`)`。
  - `signOut()`：发 `POST ${apiBase}/v1/auth/logout`（`credentials: "include"`, `X-Spherse-Client: browser`），成功（`204`/`200`）置为 `signed-out` 并向 `BroadcastChannel` 广播；失败抛错给 UI 弹错误 toast。
- **多 Tab 同步（含兼容性保护）**：
  - 抽共用 `storageKeyScope()` 供 `host-bridge-browser.tsx` 与 `cloud-auth.ts` 复用；频道名为 `spherse:cloud-auth${storageKeyScope()}`。
  - `BroadcastChannel` 使用 `typeof BroadcastChannel !== "undefined"` + `try/catch` 防御（兼容旧环境/隐私模式/Node 单测）。
  - 收到跨 tab 同步消息时静默调用 `refreshAuthState({ silent: true })`；监听 `document.visibilitychange` 时若距上次拉取 >30s 则静默刷新。

### 4.4 前端 UI 交互（`packages/app/src/features/settings/`）

遵循已确认的 UI 约束：**登录入口收敛在 Settings 弹窗的「账号」Tab**。

1. **Settings 弹窗（`packages/app/src/features/settings/index.tsx`）**：
   - `const cloudAuthFeature = useFeature("cloud-auth");`
   - `const cloudAuthEnabled = cloudAuthFeature && Boolean(bridge.auth);`
   - 当 `cloudAuthEnabled` 为真时渲染 `<TabsTrigger value="account">` 与 `<TabsContent value="account"><AccountPanel /></TabsContent>`。
   - **修复既有 `settingsModalTab` 同步缺陷**：`SettingsTabs` 通过 `useEffect` 监听 `useAppUiStore((s) => s.settingsModalTab)` 变化，当外部（如 `AuthNoticeBridge`）在弹窗已打开状态下调用 `openSettings("account")` 时同步切到目标 tab；同时校验目标 tab 在当前允许集合内（`account` 仅在 `cloudAuthEnabled` 时有效、`mobile` 仅在 `mobileAccessEnabled` 时有效），无效则回退 `"models"`。
   - **多 Tab 宽度适配**：为 `TabsList` 增加横向溢出保护（`max-w-full overflow-x-auto`），并将弹窗宽度微调为 `sm:max-w-[520px]`，避免 6-7 个 Tab 在英文文案下被截断。

2. **账号面板（`packages/app/src/features/settings/AccountPanel.tsx`）**：
   - 自治组件，经 `useHostBridge().auth` 订阅状态（不建多余全局 Zustand store）。
   - 四态展示（语义 token、RTL 逻辑属性、`@spherse/i18n` 三语文案）：
     - `loading`：简洁加载提示。
     - `signed-out`：说明本地数据离线可用，登录账号用于后续云端同步等平台服务 +「使用 GitHub 登录」按钮（点击置 redirecting busy 态防双击）。
     - `signed-in`：头像 `<img>`（强制 `referrerPolicy="no-referrer"`，无图或 `onError` 回退首字母占位）+ 显示名 + 邮箱 + `GitHub` 徽标 +「退出登录」按钮（busy 态禁用，失败弹 `toast.error`）。
     - `error`：提示云服务暂不可用（不影响本地使用）+「重试」按钮调用 `refreshAuthState()`。

3. **OAuth 回调提示桥（`packages/app/src/features/settings/AuthNoticeBridge.tsx`）**：
   - 挂载在 `App.tsx` 根级（与 `UpdateNoticeBridge` 并列，不引入 `useRef` 到 `App.tsx`，满足 `App.structure.test.ts`）。
   - **等待 `useSettingsStore((s) => s.loaded)` 为 `true` 后**再消费 `bridge.auth.consumeCallbackNotice()`，确保英文/繁中用户的 toast 文案使用真实 locale 而非默认 `zh-CN`。
   - **验真后再报成功**：
     - `notice.kind === "signed-in"`：先 `await bridge.auth.refreshAuthState()` 确认后端 Cookie 实际生效：
       - 若返回 `status === "signed-in"` → 广播跨 tab 同步（在 `refreshAuthState` 或显式通知中触发）、弹 `toast.success(t("settings.account.signInSuccess"))` 并调用 `openSettings("account")`；
       - 若返回 `status === "signed-out"`（例如 Cookie 被浏览器策略拦截或伪造 URL）→ 弹 `toast.error(t("settings.account.cookieBlocked"))`，不误报成功；
       - 若返回 `status === "error"` → 弹 `toast.error(t("settings.account.signInVerifyFailed"))`。
     - `notice.kind === "error"`：按 `cancelled` / `session_expired` / `oauth_failed` 映射对应 i18n toast。

4. **i18n 文案（`packages/i18n`）**：
   - 在 `zh-CN.ts`（基准，逐条写清 UI 位置、上下文与交互状态注释）、`zh-TW.ts`、`en.ts` 新增 `settings.tabs.account` 与 `settings.account.*` 全套键，经 `npm run check:i18n` 校验。

---

## 5. 环境、配置与部署方案

### 5.1 环境变量表

**`services/cloud`（Go 服务端）**：

| 变量 | 必需 | 示例 / 说明 |
|---|---|---|
| `CLOUD_ENV` | 是 | `dev` / `prod` |
| `PORT` | 否 | 默认 `8787` |
| `PUBLIC_BASE_URL` | 是 | `https://api-dev.spherse.mengru.work`（本地 `http://localhost:8787`） |
| `SUPABASE_URL` | 是 | dev: `https://xgqluspkzcacfaazuynl.supabase.co`；prod: `https://vrzbbifoxuyyvqknbrrj.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | 是 | 对应 Supabase 项目的 Publishable Key（调用 GoTrue REST 的 `apikey` 头） |
| `DATABASE_URL` | 是 | Supabase Postgres 连接串（推荐 Supavisor Transaction Pooler 6543 + `sslmode=require`） |
| `MIGRATION_DATABASE_URL` | 否 | 可选直连 / Session Pooler 5432 连接串；未设时复用 `DATABASE_URL`（一期迁移全在单事务内经 `pg_advisory_xact_lock` 执行，直接兼容 6543） |
| `SESSION_ENC_KEYS` | 是 | `v1:<base64-32bytes>`（逗号分隔支持旧 key 轮换解密） |
| `ALLOWED_ORIGINS` | 是 | 逗号分隔：`https://spherse.mengru.work`（dev 含 `http://localhost:5173`） |
| `ALLOWED_RETURN_PREFIXES` | 是 | 逗号分隔：`https://spherse.mengru.work/dev/browser/`（dev 含 `http://localhost:5173/`） |
| `INSECURE_LOCAL_DEV` | 否 | 默认 `false`；仅本地 `http://localhost` 设为 `true`（关闭 Cookie `Secure` 标记），`CLOUD_ENV=prod` 时强行禁止为 `true`（启动报错退出） |
| `CLOUD_AUTO_MIGRATE` | 否 | 默认 `true` |

**`packages/browser`（Vite 构建期）**：

| 变量 | 必需 | 示例 / 说明 |
|---|---|---|
| `VITE_CLOUD_API_BASE_URL` | 否 | 由 CI 环境专属变量注入（如 `deploy-browser-dev.yml` 映射 `vars.CLOUD_API_BASE_URL_DEV` → `VITE_CLOUD_API_BASE_URL`；未来 prod 映射 `vars.CLOUD_API_BASE_URL_PROD`）；未设则隐藏账号功能 |

### 5.2 部署与运维要点

- **推荐拓扑**：海外近岸节点（优先与两个 Supabase 项目同 Region，如新加坡/香港轻量 VPS + Docker + Caddy 自动 HTTPS，或 Fly.io `sin`/`hkg`），免 ICP 备案且方案 B 查库延迟仅 1-5ms。
- **域名切换（未来迁至 `spherse.org`）**：更新 DNS（`api.spherse.org`）、Go 环境变量、Supabase Redirect URL 白名单与前端 CI 变量，零代码改动。
- **Supabase 与 GitHub 控制台一次性配置（Dev/Prod 各一套）**：
  1. GitHub OAuth App：Authorization callback URL 填 `https://<project-ref>.supabase.co/auth/v1/callback`。
  2. Supabase Dashboard → Authentication → Providers → GitHub：填入 Client ID / Secret。
  3. Supabase Dashboard → Authentication → URL Configuration → Redirect URLs：添加 `{PUBLIC_BASE_URL}/v1/auth/callback`（dev 另加 `http://localhost:8787/v1/auth/callback`）。

---

## 6. 行为边界与风险台账

| 场景 / 风险 | 处理策略 |
|---|---|
| 用户离线 / 云服务宕机 / Supabase 5xx / 429 / 配置错误 401 | 前端进入 `error` 态，不阻塞本地项目打开与对话；Go 刷新仅在明确 token 失效错误码时删库，其余上游故障一律保留 DB Session 并返回 `503` + `ERROR` 告警 |
| 多标签/多实例并发请求撞上 token 临期 | Go 进程内 `singleflight.DoChan`（隔离单请求取消）+ Postgres 短事务租约 `refreshing_until` + 无 DB 持锁 HTTP 刷新 + CAS `UPDATE` 写回；由 handler 为所有合并请求统一写续期 Cookie |
| 刷新进行中用户触发登出 | `logout` 先原子 `DELETE ... RETURNING`；刷新结束后的 CAS `UPDATE` 因 `RowsAffected == 0` 不会复活已删会话 |
| 超过 1 小时未活跃后点击登出 | 本地 `DELETE` 立即令 Spherse 会话彻底失效；因 `access_token` 已过期，跳过调用 Supabase `/auth/v1/logout`（有意权衡） |
| 同一浏览器 5 分钟内双标签同时发起登录 | 单槽 `spherse_oauth_tx` 后者覆盖前者，先发起者回调报 `oauth_failed`（一期可接受） |
| 浏览器同源 `HtmlCard` 沙箱风险（`allow-scripts allow-same-origin`） | **已登记为已知风险**：BFF 模式确保 `refresh_token`/`access_token` 永不落前端存储；同源 ambient Cookie fetch 残留风险随后续浏览器沙箱加固专项处理 |
| Supabase Free Plan 7 天休眠 | Dev 环境长期无流量可能触发 Free Plan 自动暂停导致 `/readyz` 与登录失败，需在 Dashboard 恢复或配轻探活/升 Pro |
| 未来云同步敏感数据边界与账号切换隔离 | `spherse-model-settings.json` 与 `mcp.json` 明文密钥默认排除在未来云同步外；一期登录/登出不碰 OPFS/IDB 本地项目，二期以 `cloudOwnerUserId` 隔离不同账号项目 |

---

## 7. 测试与验证策略

### 7.1 `services/cloud`（Go）
- **单元测试（纯内存，零外部依赖，`go test -race ./...`）**：
  - `internal/crypto`：AES-256-GCM 加解密、多 key 轮换、篡改密文与跨 AAD 解密拒收。
  - `internal/config`：缺项 fail-fast、`CLOUD_ENV=prod` 禁止 `INSECURE_LOCAL_DEV=true` 与 `http://` `return_to`、`return_to` 路径穿越（`..`/`. `/`%2f`/前缀绕过 `/dev/browser-evil`/超 2048B/非法 fragment）拒绝、安全 query 拼接保留原 query 与 hash。
  - `internal/supabase`：`httptest.Server` 模拟 GoTrue + 自签 ES256 JWKS，覆盖 PKCE 换票、refresh token 失效码 vs `429`/invalid `apikey`/`5xx` 区分、alg 降级攻击拒绝（`none`/`HS256`）、未知 `kid` 轮换刷新。
  - `internal/session`：mock `SessionStore` 验证 `singleflight` 并发去重 + 单请求取消隔离、租约抢占与退避、刷新中并发登出不复活 session、`logout` 先删后通知、过期 `access_token` 跳过上游登出。
  - `internal/httpapi`：全路由测试（`httptest`），覆盖 middleware 顺序（`OPTIONS` 预检不被 CSRF 拦）、CORS 白名单与 `Vary: Origin`、安全头（`no-store`/`nosniff`/`no-referrer`）、login 302 + cookie 属性、callback 各类成功/取消/下游失败均 302 回跳并按同 `Path` 清 cookie、me 快路径/刷新路径/全部合并请求均获续期 Cookie、JSON 契约测试（含全 `nil` 可空字段输出显式 `null` 而非省略）。
- **Postgres 集成测试（`//go:build integration`，可选本地 Postgres）**：验证 `0001_init_cloud_sessions.sql` 幂等迁移、`pg_advisory_xact_lock`、租约 CAS 更新、RLS 开启与分批 GC。

### 7.2 TypeScript 侧（`contracts` / `app` / `browser`）
- `packages/contracts/src/__tests__/cloud-auth-contracts.test.ts`：对齐 Go golden JSON 样本的正/负向 schema 与 parser 校验（特别覆盖 `email: null` 缺失 vs 显式 `null`）。
- `packages/app`：
  - `AccountPanel.test.tsx`（Testing Library + `createMockHostBridge`）：四态展示、`avatarUrl` `referrerPolicy="no-referrer"` 与 `onError` 占位、登出成功与失败 toast、`bridge.auth` 缺失时不渲染「账号」Tab、弹窗已打开时 `openSettings("account")` 正确切换 Tab。
  - `AuthNoticeBridge.test.tsx`：等待 `settingsStore.loaded` 后再发 toast；`signed-in` 必须先 `refreshAuthState()` 验真（验真成功才弹成功 toast + 打开账号 Tab；验真仍 `signed-out` 弹 Cookie 受阻错误 toast）；各类 `auth_error` 映射正确。
- `packages/browser/src/__tests__/cloud-auth.node.test.ts`（符合 `vitest.config.ts` 的 `src/**/__tests__/**/*.node.test.ts` 匹配与 `tsconfig.json` 排除规则）：未配 URL 返回 `undefined`；依赖注入 `fetchImpl`/`navigate` 验证 `credentials: "include"`、非 `2xx` 全部入 `error/server`、静默刷新不覆写已有 `signed-in`、`signOut` 带 `X-Spherse-Client` 头与 `BroadcastChannel` 容错、初始化期剥离 `?auth=` 保留实时 `#/...` hash。
- **全仓验证**：`npm run verify`（含 `check:i18n`）+ `cd services/cloud && go vet ./... && go test -race ./...`。

### 7.3 CI 规划
- 新增 `.github/workflows/cloud-ci.yml`：仅在 `services/cloud/**` 变更时触发，执行 `go vet ./...`、`go test -race ./...` 与 `docker build` 校验。
- 修改 `.github/workflows/deploy-browser-dev.yml`：将 `vars.CLOUD_API_BASE_URL_DEV` 映射为构建环境 `VITE_CLOUD_API_BASE_URL`。

---

## 8. 预期变更文件清单

- **新增 `services/cloud/**`**：Go 服务骨架、SQL 迁移、Supabase GoTrue/JWKS 客户端、Postgres SessionStore、HTTP BFF 路由与中间件、单测、`openapi.yaml`、`Dockerfile`。
- **新增 `.github/workflows/cloud-ci.yml`**；**修改 `.github/workflows/deploy-browser-dev.yml`**。
- **新增 `packages/contracts/src/cloud-auth.ts`** 与 `packages/contracts/src/__tests__/cloud-auth-contracts.test.ts`，在 `src/index.ts` 合入 `schemas` 并导出类型与 parser。
- **修改 `packages/app/src/lib/feature-registry.ts`** 与 `feature-registry.test.ts`：新增 `"cloud-auth"`（`BROWSER_ONLY`）。
- **修改 `packages/app/src/lib/host-bridge.ts`**（复用 `@spherse/contracts` 类型）与 `src/test/host-bridge.ts`。
- **新增 `packages/app/src/features/settings/AccountPanel.tsx`**、`AuthNoticeBridge.tsx` 及测试；**修改 `packages/app/src/features/settings/index.tsx`** 与 `packages/app/src/App.tsx`。
- **新增 `packages/browser/src/auth/cloud-auth.ts`**、`packages/browser/src/vite-env.d.ts`、`packages/browser/src/__tests__/cloud-auth.node.test.ts`；抽共用 `storageKeyScope` 并在 `packages/browser/src/host-bridge-browser.tsx` 接入。
- **修改 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`**。
- **文档同步（实现完成后按 `doc-sync` 更新）**：`docs/official/project-structure.md`、`docs/official/architecture/index.md`、`docs/official/architecture/frontend.md`，以及新增 ADR 记录「独立 Go 平台服务 + Supabase Auth BFF」。
