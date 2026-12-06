# Supabase Auth 与独立 Go 平台服务接入调研

- 日期：2026-12-06
- 状态：完成（纯调研与架构评估，未改动业务代码）
- 分支：`feat/supabase-auth-7f2b`
- 关联文档：
  - `docs/official/architecture/index.md` / `frontend.md` / `desktop.md`
  - `docs/dev/decisions/0006-host-bridge-shells.md`
  - `docs/dev/decisions/0010-server-auth-model.md`
  - `docs/dev/investigation/2026-08-29-htmlcard-iframe-trust/README.md`
  - `docs/dev/investigation/2026-11-22-browser-matrix/README.md`
  - `docs/dev/investigation/2026-11-22-storage-inventory/README.md`

---

## 0. 已对齐的产品与工程前提

| 维度 | 结论 |
|---|---|
| 一期登录方式 | **仅 GitHub OAuth**（保留 `provider` 参数位供后续扩展；免配自定义 SMTP，避开 Supabase 内置邮件限制） |
| 架构形态 | **独立后端服务（Go BFF / 平台网关）**，前端不直连 Supabase |
| 平台服务语言与目录 | **Go**，顶层 **`services/cloud/`**（独立 `go.mod`，不进 npm `workspaces`），承接平台控制面（登录、云同步、自建 Tunnel、云端 Agent Runtime 调度代理） |
| Go 侧 Session 存储 | **方案 B（Supabase Postgres 服务端 Session 表）**，Cookie 仅存不透明随机 `sid`；表放独立 `cloud` schema（不暴露给 PostgREST） |
| 一期宿主范围 | **仅 `packages/browser` 启用**，经 `HostBridge.auth` + `feature-registry` 抽象，供未来 `desktop` 复用 |
| 环境拆分 | Dev：`https://xgqluspkzcacfaazuynl.supabase.co`；Prod：`https://vrzbbifoxuyyvqknbrrj.supabase.co` |
| 域名规划 | 当前 `spherse.mengru.work`（API 暂定 `api-dev.spherse.mengru.work` / `api.spherse.mengru.work`），未来可无缝迁移根域名至 `spherse.org`（全环境变量驱动 + Host-Only Cookie） |
| 部署约束结论 | 不推荐 Cloudflare Workers（Go WASM 限制重，不支持原生 socket / 长连接）；不推荐中国大陆境内 VPS（ICP 备案 + `.org` 后缀限制 + 出站连 Supabase 延迟与稳定性问题）；**推荐标准 Docker 部署到与 Supabase 同 Region 的海外近岸节点（香港/新加坡 VPS + Caddy 自动 HTTPS，或 Fly.io / Cloud Run）** |
| HTML 卡片同源沙箱风险 | 一期先记录风险，不阻塞登录落地 |

---

## 1. 必要性评估：独立 Server（BFF）vs 前端直连 Supabase

### 结论

如果只做「浏览器端加一个登录按钮」，独立 server 并非必须；**但结合 Spherse 明确的平台路线（云同步 + 自建 Tunnel + 云端 Agent Runtime），从一期登录就起独立 Server（Go BFF）是净收益显著更优的决策**：

| 对比维度 | 前端直连 Supabase（`@supabase/supabase-js`） | 独立 Go Server（BFF 模式） |
|---|---|---|
| 前端依赖与锁定 | `packages/browser` 引入 `@supabase/supabase-js`、暴露 Supabase URL/Publishable Key | 前端零 Supabase 依赖，仅调用 Spherse 自己的 `/v1/auth/*`；Supabase 成为可替换的底层 IdP |
| 凭据安全（关键） | `refresh_token` 落在 `localStorage`，同源 JS（含同源 HTML Card）可直接窃取 | `refresh_token` 留在服务端/加密 `HttpOnly` Cookie，前端 JS 不可见 |
| 路由与静态部署 | 需在前端处理 `?code=` 回调并规避 `HashRouter` 冲突 | 回调落在 Go 服务端 `/v1/auth/callback`，换完 token 后 `302` 干净跳回前端 `#/` |
| SharedWorker 云同步衔接 | 主线程管刷新并经 MessagePort 同步 JWT 给 Worker | 同站 `HttpOnly` Cookie 下，主线程与 SharedWorker 均可直接 `credentials: "include"` 访问 Go API |
| 平台能力演进 | Supabase 无法承接 Tunnel 中继与云端 Agent 调度，后续仍必建后端 | 登录作为最小垂直切片，提前打通 Go 服务骨架、部署、TLS、域名、JWKS 鉴权中间件 |
| 额外成本 | 无额外后端进程与运维 | 需要部署托管 Go 服务、配置同根域子域名（保证 Same-Site Cookie）、维护跨语言契约 |

### 为什么仍保留 Supabase Auth 作为 Go 背后的身份引擎？

即便有了 Go Server，**仍建议用 Supabase Auth 作为底层 IdP，而不是在 Go 里手写 `oauth2` + 自建用户表**：
1. 开箱获得多 Provider OAuth 适配、同邮箱账号关联（identity linking）、Refresh Token 轮换与重放检测、防爆破限流、Dashboard 用户管理。
2. `auth.users` 与后续可能用到的 Supabase Postgres / RLS / Storage 天然打通，无需自建第二套用户主键映射。
3. Go 只负责「BFF 会话边界 + 平台业务 API + JWKS 验签」，代码量极小且职责单一。

---

## 2. Go 语言与 Monorepo 架构评估

### 2.1 Go 对平台路线四项能力的适配度

| 平台能力 | Go 适配度 | 架构定位建议 |
|---|---|---|
| **登录（Auth BFF）** | ★★★★★ | Go 1.22+ 标准库 `net/http` + `golang-jwt/jwt/v5` + `keyfunc`（JWKS 缓存验签），单二进制极简稳健 |
| **数据云同步** | ★★★★★ | 并发流式处理 OPFS 文件 blob、增量事件同步、WebSocket/SSE 通知、配额与限流，内存占用低（空闲 ~20MB） |
| **自建 Tunnel 中继** | ★★★★★ | Go 是网络代理/隧道领域最成熟栈（`cloudflared`/`frp`/`ngrok`/`tailscale` 均用 Go），可直接替代桌面端不稳定的 `trycloudflare.com` Quick Tunnel |
| **云端 Agent Runtime** | ★★★☆☆（分工清晰则 ★★★★★） | **切忌用 Go 重写 `@spherse/core`**（核心运行时与 `pi-agent-core`/`pi-ai`/`cordis` 均为 TS/Node）。正确分工：**Go 做控制面/网关/容器编排/代理，Node worker 容器跑现有 `@spherse/core` + `@spherse/rpc`** |

### 2.2 Monorepo 目录与工程边界建议

根 `package.json` 的 `"workspaces"` 全是 TS/JS 包（`packages/*`），ESLint / TypeScript / Vitest 均面向 `packages/`：

- **建议目录位置**：顶层 **`services/cloud/`**（而非 `packages/cloud/`），不加入 `package.json` 的 `workspaces`，避免干扰 `npm run build` / `npm run typecheck` / `npm run lint`。
- **独立工具链与 CI**：`services/cloud/go.mod`，独立 GitHub Actions job（仅当 `services/cloud/**` 变更时触发 `go test ./...`、`go vet ./...` / `golangci-lint`），不拖慢纯前端/桌面 PR。
- **跨语言契约（TS ↔ Go）**：
  - 边界 API 集合很小（一期仅 3-4 个 auth 端点），建议在 `services/cloud/openapi.yaml`（或 `docs/contracts/`）维护轻量 OpenAPI 3.1 规范作为单一权威源，Go 侧与 `packages/contracts` TypeBox 侧各自校验 + 契约测试对齐，不引入重型跨语言 RPC 框架（如 gRPC-web）。
- **离线/测试解耦红线**：
  - `packages/browser` 在未配置云服务地址（如本地开发、Vitest、Playwright E2E）时，必须默认降级为纯 local-first（隐藏或禁用云登录入口），**不得要求本地跑 Go 进程才能通过 `npm run verify` 或浏览器单测**。

---

## 3. 核心技术机制：Go BFF + Supabase Auth（OAuth PKCE）

### 3.1 域名与同站 Cookie 设计（核心前提）

Spherse 已有自定义根域名 `spherse.mengru.work`，这是 BFF 模式能顺畅落地的决定性优势：

| 环境 | 前端地址 | Go 平台服务域名 | 对应 Supabase 项目 |
|---|---|---|---|
| Local Dev | `http://localhost:5173` | `http://localhost:8787` | `xgqluspkzcacfaazuynl.supabase.co` |
| Hosted Dev | `https://spherse.mengru.work/dev/browser/` | `https://api-dev.spherse.mengru.work` | `xgqluspkzcacfaazuynl.supabase.co` |
| Hosted Prod | `https://spherse.mengru.work/browser/` | `https://api.spherse.mengru.work` | `vrzbbifoxuyyvqknbrrj.supabase.co` |

**为什么必须共享根域（`*.mengru.work`）？**
- `spherse.mengru.work` 与 `api.spherse.mengru.work` 拥有相同 eTLD+1（`mengru.work`），属于 **Same-Site（同站）但 Cross-Origin（跨源）**。
- 如果 Go API 部署在无关域名（如 `xxx.fly.dev` / `xxx.onrender.com`），浏览器将其视为 **Cross-Site 第三方 Cookie**——Safari ITP 与 Firefox ETP 默认拦截 `SameSite=None` 第三方 Cookie，导致登录态在 Safari / iOS PWA 下失效。
- 在同站子域名下：
  - **Host-Only Cookie（不设 `Domain` 属性）**：`api-dev.spherse.mengru.work` 与 `api.spherse.mengru.work` 的 Cookie **天然物理隔离**，dev/prod 绝不互踩。
  - Cookie 属性：`HttpOnly; Secure; SameSite=Lax; Path=/`（本地 `http://localhost` 开发时关闭 `Secure`）。
  - 前端请求携带 `fetch(url, { credentials: "include" })` 即可自动附带 Cookie。
  - **CORS + CSRF 防护**：
    - Go 严格校验 `Origin` 白名单（`https://spherse.mengru.work`；dev 允许 `http://localhost:5173`），响应 `Access-Control-Allow-Origin: <origin>` + `Access-Control-Allow-Credentials: true`（严禁 `*`）。
    - 所有写操作（`POST /v1/auth/logout` 等）校验 `Origin` 头（且可叠加自定义头如 `X-Spherse-Client: browser` 强制触发预检），彻底防 CSRF。

### 3.2 OAuth + PKCE 完整时序（Go BFF）

```mermaid
sequenceDiagram
    participant B as Browser (spherse.mengru.work/dev/browser/)
    participant G as Go Cloud Server (api-dev.spherse.mengru.work)
    participant S as Supabase Auth (GoTrue)
    participant P as OAuth Provider (GitHub / Google)

    B->>G: 浏览器顶层导航 GET /v1/auth/login?provider=github&return_to=...
    Note over G: 1. 校验 return_to 在允许的前端白名单内（防开放重定向）<br/>2. 生成 PKCE code_verifier / code_challenge(S256) + state<br/>3. 写入短效 HttpOnly Cookie（5min，含 verifier / state / return_to）
    G-->>B: 302 Redirect → S /auth/v1/authorize?provider=github&redirect_to=G/v1/auth/callback&code_challenge=...&code_challenge_method=s256
    B->>S: 重定向至 Supabase Authorize
    S-->>B: 302 Redirect → P 授权页
    B->>P: 用户确认授权
    P-->>B: 302 Redirect → S /auth/v1/callback?code=...
    S-->>B: 302 Redirect → G /v1/auth/callback?code=<supabase_auth_code>
    B->>G: 携带上述短效 HttpOnly Cookie 访问回调
    G->>S: POST /auth/v1/token?grant_type=pkce<br/>Header: apikey: <SUPABASE_PUBLISHABLE_KEY><br/>Body: { auth_code, code_verifier }
    S-->>G: 200 { access_token (JWT), refresh_token, expires_in, user }
    Note over G: 4. 清除短效 PKCE Cookie<br/>5. 写入正式 Session HttpOnly Cookie（SameSite=Lax）
    G-->>B: 302 Redirect → return_to (如 https://spherse.mengru.work/dev/browser/#/)
    B->>G: 应用加载调用 GET /v1/auth/me (credentials: include)
    G-->>B: 200 { authenticated: true, user: { id, email, name, avatarUrl, provider } }
```

**关键工程细节**：
1. **HashRouter 零冲突**：OAuth 回调不经过前端 URL，前端既不需要解析 `?code=`，也不碰 `#/` hash 路由，更无需改 GitHub Pages 的 `404.html`。
2. **回调失败处理**：若用户取消授权或 OAuth 出错，Supabase 会带 `?error=...&error_description=...` 回跳到 Go `/v1/auth/callback`；Go 清除临时 Cookie 后重定向回 `return_to` 并附加受控错误码（如 `#/?auth_error=cancelled` 或通过 query `?auth_error=...`，由前端消费后 `replaceState` 清理并弹 toast）。
3. **开放重定向防护**：`return_to` 必须经 Go 严格白名单校验（仅允许配置的前端 origin + path 前缀），绝不无条件信任 query 中的跳转目标。
4. **JWT 本地验签（JWKS）**：
   - Supabase 新项目采用非对称 JWT 签名密钥（`ES256` / `RS256`），公钥发布在：
     `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`
   - Go 侧使用 `github.com/golang-jwt/jwt/v5` + `github.com/MicahParks/keyfunc/v3`（或 `v2`）本地缓存 JWKS 并强制限定 `WithValidMethods([]string{"ES256", "RS256"})`，验证 `aud` / `iss` / `exp`，**每次请求本地零 RTT 验签**；仅在 `access_token` 过期时调用 Supabase `POST /auth/v1/token?grant_type=refresh_token` 刷新。

### 3.3 Go 侧 Session 存储两种方案对比

| 方案 | 原理 | 优点 | 缺点 / 注意点 |
|---|---|---|---|
| **方案 A：无状态加密 Cookie（推荐一期起步）** | Go 用服务端密钥（AES-256-GCM）加密 `{ access_token, refresh_token, expires_at, user_meta }` 存入 `HttpOnly` Cookie | 零外部依赖（无需立刻接 Postgres/Redis），单二进制即跑 | ① 需留意 Cookie 4KB 体积上限（Supabase JWT + refresh token 通常 ~1.2-1.8KB，需监控 `user_metadata` 膨胀）；② 并发请求同时触发刷新时，需在 Go 内存按 `refresh_token` hash 做 `singleflight` 合并（配合 Supabase 10s reuse grace window）；③ 无法单方面从服务端强制踢出某台设备 |
| **方案 B：服务端 Session 表（二期云同步自然演进）** | Cookie 仅存 32B 随机 `sid`；Session 记录（`sid` → `user_id` + 加密后的 Supabase tokens）存 Postgres（可复用 Supabase Postgres） | Cookie 极小、支持多端会话管理/即时吊销、多实例水平扩展下并发刷新靠行锁完全无竞态 | 一期需引入 DB 连接与 schema migration |

> 建议：一期单实例部署可先用 **方案 A（AES-GCM 加密 Cookie + 内存 `singleflight` 刷新去重）**，并在 Go 内以 `SessionStore` 接口封装；二期引入云同步数据库时无缝切到 **方案 B（Postgres SessionStore）**，前端零感知。

### 3.4 多 Tab 同步与 SharedWorker 衔接

- **多 Tab 同步**：
  - 同一浏览器所有 tab 共享 `api.spherse.mengru.work` 的 `HttpOnly` Cookie。
  - Tab A 登出或重新登录后，通过浏览器 `BroadcastChannel("spherse-auth" + storageKeyScope())` 广播 `{ type: "auth-changed" }`，其他 tab 收到后重新 `GET /v1/auth/me` 同步 UI 状态（无需把 token 放进 `localStorage`）。
  - Tab 从后台切回可见时（`visibilitychange`）可按需轻触发状态对齐。
- **SharedWorker 未来云同步衔接**：
  - 同源 SharedWorker 发起 `fetch("https://api.spherse.mengru.work/v1/sync/...", { credentials: "include" })` 会自动携带同站 `HttpOnly` Cookie，**SharedWorker 甚至无需自己管理任何 token**。
  - 若未来云同步 / Tunnel 走 WebSocket（`wss://api.spherse.mengru.work/v1/sync/ws`），可先经 `POST /v1/auth/ws-ticket`（走 Cookie 鉴权）换取 30 秒一次性短期 ticket 再建连，避免 Cookie 在 WS 跨端环境下的兼容差异（也能与未来 Desktop 端统一）。

---

## 4. 安全边界与风险台账

### 4.1 已知风险记录：Browser 版同源 HTML 卡片沙箱

- **现状证据**：`packages/app/src/features/chat/HtmlCard.tsx:195`、`welcome-page/index.tsx:80`、`custom-side-panel/index.tsx:71` 均使用 `sandbox="allow-scripts allow-same-origin"`；而 `packages/browser` 的预览由同源 Service Worker（`packages/browser/src/sw/index.ts`）提供。
- **独立 Go BFF 带来的缓解**：
  - 相比前端直连 Supabase，**`refresh_token` 和 `access_token` 均不再暴露于 `localStorage`/JS**，恶意卡片无法直接窃取长期刷新凭据带走离站滥用。
- **残留风险（已确认一期仅记录）**：
  - 同源脚本仍可在页面打开期间以 ambient credentials 方式调用 `fetch("https://api.spherse.mengru.work/...", { credentials: "include" })`（若不加额外隔离）。
  - **后续加固路径**：在 `packages/browser` 中去掉预览 iframe 的 `allow-same-origin`，或为预览内容启用独立沙箱子域名（结合 `docs/dev/investigation/2026-08-29-htmlcard-iframe-trust/README.md` 的 ticket 方案）。

### 4.2 敏感本地数据与云同步边界（前置约定）

结合 `docs/dev/investigation/2026-11-22-storage-inventory/README.md`：
- `spherse-model-settings.json`（LLM API Keys）与 `agents/{slug}/mcp.json` 含明文密钥。
- **架构红线**：后续云同步设计中，第三方模型 API Key 与 MCP 密钥**默认不进入明文云同步**（仅在用户明确启用客户端加密 E2EE 或显式选择时另行处理）。

### 4.3 Local-First 状态机与账号切换隔离

- **未登录即可完整使用**：`GET /v1/auth/me` 网络失败或后端未配置时，静默视为未登录/离线，**绝不阻塞本地项目打开与对话**。
- **账号切换隔离原则（为二期预留）**：
  - 本地已有 OPFS/IDB 项目默认归属 `local`；一期登录仅建立身份态，不动本地项目目录。
  - 登出时仅撤销云端会话，不删本地项目；未来开启云同步时，每个同步项目绑定 `cloudOwnerUserId`，防止账号 A 登出后账号 B 登录导致数据串号。

---

## 5. 前端抽象与未来平台接口预留

### 5.1 `HostBridge` 抽象（`packages/app/src/lib/host-bridge.ts`）

```ts
export type OAuthProvider = "github" | "google";

export interface AuthUser {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  provider: string | null;
}

export type AuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "signed-in"; user: AuthUser };

export interface AuthHostApi {
  readonly providers: readonly OAuthProvider[];
  getState(): Promise<AuthState>;
  onAuthStateChange(cb: (state: AuthState) => void): () => void;
  signInWithOAuth(provider: OAuthProvider): Promise<void>;
  signOut(): Promise<void>;
}
```

- `feature-registry.ts` 新增 `"cloud-auth"`，一期仅对 `"browser"` 开启（且运行时当 `bridge.auth` 未装配时自动隐藏 UI，保证无云服务配置的纯本地构建零侵入）。
- 未来 Desktop 接入同一 Go 服务时：Electron `main` 打开系统浏览器访问 `GET /v1/auth/login?provider=...&client=desktop`，Go 回调经自定义协议 `spherse://auth/callback?ticket=...`（或本地 loopback）换取 Desktop Bearer/Refresh Token 存安全存储（`safeStorage`），`packages/app` UI 层完全零改动。

### 5.2 Go 服务一期最小 API 面（`services/cloud`）

| 端点 | 方法 | 职责 |
|---|---|---|
| `/healthz` | `GET` | 健康检查（部署探针） |
| `/v1/auth/login` | `GET` | 参数 `provider`、`return_to`；校验白名单、生成 PKCE + state、写临时 Cookie 并 302 跳转 Supabase `/auth/v1/authorize` |
| `/v1/auth/callback` | `GET` | 校验 state、用 `code` + `code_verifier` 调 Supabase `/auth/v1/token?grant_type=pkce`、写 Session `HttpOnly` Cookie 并 302 跳回前端 |
| `/v1/auth/me` | `GET` | 校验 Session Cookie（JWKS 本地验签，临期/过期自动 singleflight 刷新并旋转 Cookie），返回 `{ authenticated, user? }` |
| `/v1/auth/logout` | `POST` | 校验 Origin/CSRF、通知 Supabase `/auth/v1/logout`（best-effort）、清除 Session Cookie |

> 后续演进自然扩展：`/v1/sync/*`（OPFS/IDB 增量同步）、`/v1/tunnel/*`（桌面端隧道注册与反代中继）、`/v1/runtime/*`（云端 Agent 容器调度与 RPC 代理），全部复用同一套 Go Auth Middleware（从 Cookie 或 Bearer 解析 `userID` 写入 `context.Context`）。

---

## 6. 环境配置、部署与 Supabase 运维约束清单

### 6.1 环境变量规划

**Go 平台服务（`services/cloud`，后端私有配置）**：
- `CLOUD_ENV`：`dev` | `prod`
- `PORT` / `PUBLIC_BASE_URL`：如 `https://api-dev.spherse.mengru.work`
- `SUPABASE_URL`：
  - dev: `https://xgqluspkzcacfaazuynl.supabase.co`
  - prod: `https://vrzbbifoxuyyvqknbrrj.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY`：对应环境的 Publishable Key（调用 GoTrue `/auth/v1/token`、`logout` 的 `apikey` 头）
- `SESSION_ENC_KEY`：32-byte 随机密钥（AES-256-GCM 加密 Session Cookie，支持多 key 平滑轮换）
- `ALLOWED_ORIGINS`：如 `https://spherse.mengru.work`（dev 含 `http://localhost:5173`）
- `ALLOWED_RETURN_PREFIXES`：如 `https://spherse.mengru.work/dev/browser/`（防开放重定向）

**前端构建（`packages/browser`，公开变量）**：
- `VITE_CLOUD_API_BASE_URL`：
  - 本地 dev：`http://localhost:8787`（可选，未设则关闭登录入口）
  - GitHub Pages dev：`https://api-dev.spherse.mengru.work`
  - GitHub Pages prod：`https://api.spherse.mengru.work`
- 注意：**前端无需再配置任何 `VITE_SUPABASE_*` 变量**！

### 6.2 Supabase & OAuth 控制台配置清单（Dev / Prod 各配一套）

1. **OAuth Provider 控制台（GitHub OAuth App / Google Cloud Console）**：
   - Callback URL 填 Supabase 固定地址：
     - Dev：`https://xgqluspkzcacfaazuynl.supabase.co/auth/v1/callback`
     - Prod：`https://vrzbbifoxuyyvqknbrrj.supabase.co/auth/v1/callback`
   - 将生成的 Client ID / Client Secret 填入对应 Supabase 项目的 `Authentication > Providers`。
2. **Supabase Dashboard（`Authentication > URL Configuration`）**：
   - `Redirect URLs` Allow List 只需放行 Go 回调地址（不再暴露一堆前端子路径）：
     - Dev 项目：`http://localhost:8787/v1/auth/callback`、`https://api-dev.spherse.mengru.work/v1/auth/callback`
     - Prod 项目：`https://api.spherse.mengru.work/v1/auth/callback`
3. **Supabase Free Plan 注意事项**：
   - 免费额度：50,000 MAU / 2 个活跃项目（正好覆盖 Dev + Prod 两个项目）。
   - **7 天无活跃自动休眠（Auto-Pause）**：Free 项目连续 7 天无请求会自动暂停，Dev/测试环境若偶发使用可能踩坑（可在 Go 服务或监控里留意，或正式上线切 Pro）。
   - **OAuth 品牌展示**：未使用 Supabase Pro Custom Domain 时，Google 授权同意页会显示 `*.supabase.co`（GitHub 仅显示你在 GitHub OAuth App 里填的应用名与图标，体验明显更友好）。

---

## 7. 已收口决策与部署约束补充

### 7.1 已拍板决策

1. **OAuth Provider**：一期仅接 **GitHub**（接口保留扩展位）。
2. **目录位置**：顶层 **`services/cloud/`**（与 `packages/` 对称，独立 `go.mod` 与 CI）。
3. **Session 存储**：直接采用 **方案 B（Supabase Postgres Session 表）**——独立 `cloud` schema（不暴露给 PostgREST）、`pgx/v5` 兼容 Supavisor Transaction Pooler（6543 端口，禁用 prepared statement 冲突模式）、token 字段库内加密存储、并发刷新串行化防竞态。
4. **域名演进**：先用 `api-dev.spherse.mengru.work` / `api.spherse.mengru.work`，未来可迁至 `spherse.org` + `api.spherse.org`，全部 URL/Origin 走环境变量配置。

### 7.2 托管环境评估补充

- **不推荐 Cloudflare Workers 跑 Go**：需编成 WASM（TinyGo/JS 桥接），受 128MB 内存 / 10ms CPU 限制且无原生 TCP/Socket，不适配 `pgx`、长连接同步与未来 Tunnel 中继。
- **不推荐中国大陆境内云服务器**：TLS 证书本身不麻烦（Caddy/Certbot 自动签发），但存在两道硬门槛：① **ICP 备案**（未备案阻断 80/443，且未来换 `.org` 后缀通常无法常规备案）；② **跨境出站链路**（方案 B 每次请求查海外 Supabase Postgres + 调 Supabase Auth，境内机房直连延迟高且易抖动）。
- **推荐方案**：提供标准多阶段 `Dockerfile`，部署在**与 Supabase 同 Region 的海外近岸节点**（例如阿里云/腾讯云香港或新加坡轻量服务器 + Caddy 自动 HTTPS，免备案、国内直连快、与 Supabase 同区查库仅 1-5ms；或 Fly.io `sin`/`hkg` / Google Cloud Run）。
