# Design: 彻底修复 iOS Safari 后台 Jetsam 重载恢复旧版 HTML 导致 Feature 消失

- 日期：2026-12-16
- 状态：implemented（已完成设计评审、实现、独立 code review 全部 critical/important/medium 反馈修复与文档同步）
- 分支：`fix/browser-resume-feature-loss-v2`（基于 `origin/dev` `67a47ee8`）
- 关联：[2026-12-16-browser-resume-missing-features](../2026-12-16-browser-resume-missing-features/design.md)（PR #243）

---

## 1. 复现新证据与最终根因

PR #243 + #244（`67a47ee8`）于 2026-12-16 03:43 部署上线、`https://spherse.app/` 已实测返回 `cache-control: no-cache, no-store, must-revalidate` 后，用户在 iOS Safari 浏览器标签页上确认：
1. **整页一起退回旧版**：不仅是 `AgentRow` `+` 按钮（PR #232）和账号功能（PR #233），连 PR #244 的 112.5% 字体放大与 PR #242 的窄侧栏也一起退回旧版，手动刷新后全部恢复；
2. **新开全新标签页仍 100% 复现**；
3. **精确复现触发点**：切后台使用其他 App 一段时间后，iOS Jetsam 回收后台 WebContent 进程，切回 Safari 时**页面自动重新加载**后立即退回旧版（而非短切后台的内存态保留）。

结合现网产物反查与 WebKit 缓存机制，100% 锁定根因：
1. **编译产物铁证**：直接反查线上 `https://spherse.app/assets/main-CoeUNIMC.js`，`cloud-auth` 规则为 `{ surfaces: new Set(["browser"]) }`、`VITE_CLOUD_API_BASE_URL` 固化为 `"https://api.spherse.app"`、`SettingsTabs` 的账号 Tab 条件 `cloudAuthFeature && Boolean(bridge.auth)` 是编译期常量 `true`——现网新 bundle 绝不可能隐藏账号 Tab，出现退回只能是加载了 `v0.7.0` 之前的旧 `index.html` 与 `immutable`（1 年）旧 JS bundle。
2. **全仓 SW 历史排除**：`packages/browser/src/sw/index.ts` 全历史仅拦截 `${assetBase()}api/projects/`，从未写入 `CacheStorage`；`packages/web` 的 Workbox SW 仅在 `spherse.mengru.work/web/` 与 `/dev/web/`，从未部署到 `spherse.app`。
3. **真正根因（WebKit `NetworkCache` `no-store` 不驱逐既有旧槽 + Jetsam 自动重载复用磁盘缓存）**：
   - `2026-12-13`（`v0.7.0`）之前，`GET https://spherse.app/` 返回 `public, max-age=0, must-revalidate`（无 `no-store`），iOS Safari 将 pre-v0.7.0 的 `index.html` 写入源级共享磁盘缓存 `NetworkCache`。
   - PR #243 将 `/` 改为 `no-cache, no-store, must-revalidate` 后，新开标签页或手动刷新拿回的新版响应因带 `no-store` **不会被 WebKit 写回磁盘缓存，也不会覆写/驱逐原来已存在的 pre-v0.7.0 旧缓存槽**。
   - 切后台被 iOS Jetsam 回收后，Safari 自动重载该标签页时走 `ReturnCacheDataElseLoad` / 会话恢复磁盘缓存路径，直接读出未被驱逐的 pre-v0.7.0 旧 `index.html` → 命中 1 年 `immutable` 旧 JS bundle → 全量退回旧版；手动刷新绕过缓存拿到新版，但因 `no-store` 仍不覆写旧槽，形成 100% 稳定复现的死循环。

---

## 2. 双层根治设计

### 2.1 第一层（核心）：`sw.js` 接管同源 SPA 入口导航，Network-First 强制绕过浏览器 HTTP 磁盘缓存

新增自包含模块 `packages/browser/src/sw/navigation.ts`（不 import `../storage-scope.ts` 避免 Rollup 拆共享 chunk，仅用 WebWorker / DOM / Node 共有的 Fetch 类型与最小结构化 `NavCacheStorage` 接口，保证同时通过 `tsconfig.sw.json` 与 `tsconfig.test.json`），并接入 `packages/browser/src/sw/index.ts`：

1. **为什么有效**：
   - `https://spherse.app/sw.js` 注册在根作用域 `/`，且自身响应头为 `no-cache, no-store, must-revalidate` 并带 `skipWaiting()` + `clients.claim()`；
   - Service Worker 的 `fetch` 拦截优先级**高于** Safari 的 HTTP `NetworkCache`——即使磁盘里还躺着旧版 `index.html`，Safari Jetsam 自动重载触发导航时请求会先进入 `sw.js`，不会触碰 `NetworkCache`；
   - 同时连带解决 GitHub Pages `/dev/browser/` 固定 `max-age=600` 的旧 HTML 缓存问题。
2. **精准导航匹配（`isAppEntryNavigation(request, url, origin, base)`）**：
   - 仅当 `request.mode === "navigate"`、`request.method === "GET"`、`url.origin === origin`；
   - 显式排除 `${base}api/projects/`（由既有 preview 逻辑返回 403）与 `${base}sandbox/`（本地开发/预览同源沙箱 `bridge.html`）；
   - **仅匹配** `url.pathname === base` 或 `url.pathname === `${base}index.html``（不匹配无尾斜杠的 `/dev/browser`，让服务端正常 301 重定向至 `/dev/browser/`，防止 `./favicon.svg` / `./manifest.webmanifest` 相对路径错解析）。
3. **Network-First + iOS Safari 重定向/解码/状态码清洗（`handleAppNavigation`）**：
   - 发起直连网络请求，显式透传/补齐 `Accept` 头（保证 Vite dev `indexHtmlMiddleware` 与 CDN 正常返回 HTML，不透传 `If-None-Match` / `If-Modified-Since` / `Cache-Control`）：
     ```ts
     fetchImpl(
       new Request(request.url, {
         method: "GET",
         cache: "no-store",
         credentials: "same-origin",
         redirect: "follow",
         headers: {
           Accept: request.headers.get("accept") || DEFAULT_HTML_ACCEPT,
         },
       }),
     )
     ```
     保留原始 `request.url`（OAuth 回调 `?auth=signed_in` 不丢失）。
   - 统一经 `sanitizeNavigationResponse(res)` 清洗响应：
     - 处理 `NULL_BODY_STATUSES`（`101`/`204`/`205`/`304`）传 `null` body，其余读 `await res.arrayBuffer()`；
     - 克隆响应头并**删除 `content-encoding` 与 `content-length`**（`arrayBuffer()` 已解压，保留会导致浏览器解码失败）；
     - 重建干净 `Response`（`redirected === false`，规避 iOS Safari 拒绝 SW 返回 `redirected: true` 导航响应的已知 WebKit Bug）。
   - 仅当 `res.status === 200 && res.type !== "opaque" && body !== null && contentType.includes("text/html")` 时：
     - 用已读出的 `body: ArrayBuffer` 与剥离 `vary` 的 `cachedHeaders` **同步构造**待缓存 `Response`（彻底避免 `Response.clone()` 锁体竞态与 `Vary: *` 导致 `cache.put` 失败）；
     - 以 `cacheWrite` Promise 返回（key 为规范入口 URL `new URL(base, origin).href`，不含 query；内部 `try/catch` 吞掉 Private Mode / QuotaExceeded 异常）。
   - `handleAppNavigation` 返回 `Promise<{ response: Response; cacheWrite?: Promise<void> }>`，由 `sw/index.ts` 在 `fetch` 事件处理器内**同步**注册 `event.respondWith(p.then((r) => r.response))` 与 `event.waitUntil(p.then((r) => r.cacheWrite).catch(() => {}))`（避免 WebKit 异步调 `waitUntil` 抛 `InvalidStateError`，且不阻塞导航响应返回）。
   - 若网络响应非 `200`（如 5xx）或 `fetch` 抛出异常（断网）：
     - 尝试 `cache.match(canonicalEntryUrl, { ignoreVary: true })` 返回最近一次成功的 HTML 副本；
     - 若缓存未命中：有响应则返回清洗后的响应，无响应则重抛交由浏览器展示离线页。
4. **生命周期与子路径隔离清理（`sw/index.ts` + `cleanupOldNavCaches`）**：
   - `install`：`event.waitUntil(swScope.skipWaiting())`；
   - `activate`：`event.waitUntil(Promise.all([cleanupOldNavCaches(swScope.caches, base), swScope.clients.claim()]))`；
   - `cleanupOldNavCaches` 内部 `try/catch` 兜底（绝不阻塞 `clients.claim()`），严格只删 `name.startsWith("spherse-nav-") && name.endsWith(`:${base}`) && name !== navCacheName(base)`，**绝不触碰**同源下 `packages/web` 的 `workbox-*` 缓存。
5. **SW 注册与前台更新探测（`packages/browser/src/main.tsx`）**：
   - `navigator.serviceWorker.register(...)` 传入 `updateViaCache: "none"`；
   - 在 `onResume` 回调中（按同款 `typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker` 守卫）顺带触发 `navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL).then((reg) => reg?.update()).catch(() => {})` 主动拉齐最新 `sw.js`。

### 2.2 第二层（自愈 HTTP 磁盘缓存槽）：修正 Prod Cloudflare Pages `_headers`

改动文件：`.github/workflows/deploy-browser-prod.yml`

将 `/` 与 `/index.html` 的缓存头从 `no-cache, no-store, must-revalidate` 调整为：
```
/
  Cache-Control: no-cache, must-revalidate

/index.html
  Cache-Control: no-cache, must-revalidate

/sw.js
  Cache-Control: no-cache, no-store, must-revalidate

/assets/*
  Cache-Control: public, max-age=31536000, immutable
```
- **为什么去掉 HTML 上的 `no-store`**：
  - 让无 SW 场景（首次访问 SW 尚未激活、Safari 无痕模式、微信 WebView）以及已被污染的 Safari `NetworkCache` 在首次拿到新版 `200 OK` 时，能**立刻用新版 HTML 覆写驱逐旧槽**；
  - `no-cache, must-revalidate` 保证常规导航必须携带 ETag 校验；移除 `no-store` 不会回退 bfcache 安全（Web Locks 与 PR #243 `browser-resume-probe` 的 `pageshow(persisted)` 已完整覆盖）；
  - 已激活 SW 后，Jetsam `ReturnCacheDataElseLoad` 自动重载由第一层 `sw.js` Network-First（`cache: "no-store"`）彻底截断，不会再退回旧槽。

---

## 3. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| 用户 iOS Safari 磁盘已有 pre-v0.7.0 旧 `index.html`，切后台被 Jetsam 杀掉后回前台自动重载 | 已激活新 `sw.js` 拦截 `navigate` 走 `fetch(..., { cache: "no-store" })` 直连网络拿最新 HTML；无 SW 场景因 `/` 去掉 `no-store`，此前一次正常访问已覆写磁盘旧槽 |
| 访问 `/index.html` 被 Cloudflare Pages 308 重定向到 `/` | `sw.js` 跟随重定向后经 `sanitizeNavigationResponse` 重建非重定向 `Response`（`redirected === false`、剥离 `content-encoding`/`content-length`），iOS Safari 不报导航错误 |
| 访问无尾斜杠 `/dev/browser` | `isAppEntryNavigation` 不拦截，交由服务端 301 重定向至 `/dev/browser/` 后再进入 SW，相对路径 `./favicon.svg` / `./manifest.webmanifest` 解析正确 |
| OAuth 登录回跳 `/?auth=signed_in#/project/p1` | `sw.js` 用原始 `request.url` 发起网络请求，`window.location.search` 完整保留 `?auth=signed_in`，缓存落规范 key `https://spherse.app/` |
| 断网或源站 5xx 时切回前台 Jetsam 重载 | 从 `spherse-nav-v1:/`（`ignoreVary: true`）返回最近一次成功的 HTML 副本 |
| 源站返回 `204`/`205`/`206`、非 HTML 或带 `Vary: *` | 空 body 状态码不抛 `TypeError`；非 `200` / 非 `text/html` 不污染离线缓存；缓存头剥离 `vary` 避免 `cache.put` 拒存 |
| 同源子路径部署 `/dev/browser/` 与 `/web/` 共存（`spherse.mengru.work`） | `sw.js` 仅匹配 `/dev/browser/` 入口，缓存名带 `:/dev/browser/`，清理仅删同前缀同 base 旧版本，绝不误删 `workbox-*` |
| 本地开发/预览同源 `/sandbox/bridge.html` 与 `/api/projects/*/preview/*` | 均被 `isAppEntryNavigation` 排除，保持既有 sandbox 与 preview 行为不变 |
| Safari 无痕模式或 `CacheStorage` 抛 `QuotaExceededError` | 全部 `CacheStorage` 调用内部兜底，不影响导航响应与 SW `activate` |

---

## 4. 测试与验证计划

1. **新增单测 `packages/browser/src/__tests__/sw-navigation.node.test.ts`**：
   - 路径匹配矩阵：`/`、`/index.html`、`/dev/browser/`、`/dev/browser/index.html`、带 query `?auth=signed_in`；排除无尾斜杠 `/dev/browser`、POST、非 `navigate`、跨源、`/api/projects/...`、`/sandbox/bridge.html`、`/assets/...`；
   - Network-First 行为：验证 `cache: "no-store"`、`credentials: "same-origin"`、`Accept` 头透传与默认值、不透传 `If-None-Match`、剥离 `content-encoding` / `content-length`、清洗 `redirected: true` 与 `204`/`304` 空 body 状态码；
   - 缓存与降级：验证 `200 text/html` 写入规范 URL key（剥离 `vary`）、`206` / 非 HTML 不入缓存、网络抛错与 5xx 降级读缓存（`ignoreVary: true`）、缓存为空时透传/重抛、`CacheStorage` 异常不影响导航返回；
   - `cleanupOldNavCaches`：只清同前缀同 base 的旧版本缓存，保留当前版本、其他 base 版本及 `workbox-*` 缓存，且 `CacheStorage` 抛错不中断 `activate`。
2. **Browser Playwright E2E（`packages/browser/e2e/browser-runtime.spec.ts`）**：
   - 新增 E2E 用例：等待 `navigator.serviceWorker.controller !== null` 后重新导航 `/`，验证页面正常加载且 `spherse-nav-v1:/` 写入规范入口 HTML 缓存（均用 `expect.poll` 防异步竞态）。
3. **验证链**：
   - 全量 `npm run verify`（含 `tsconfig.sw.json`、`tsconfig.test.json`、`check:docs`、`check:hygiene`）；
   - `npm run test:e2e --workspace=packages/browser`。

---

## 5. 文档同步计划

完成后按 `doc-sync` 同步：
- `docs/official/architecture/desktop.md`（browser 壳 SW 导航 Network-First 与 `_headers` 策略）
- `docs/official/project-structure.md`（更新 `packages/browser/src/sw/` 简述）
- `docs/dev/bugfix/2026-12-16-browser-resume-missing-features/design.md`（补充关联至本 v2 跟进）

---

## 6. Design Review 处理记录

独立 subagent 对初稿审查发现 0 critical / 4 important / 2 medium / 2 minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | 匹配无尾斜杠 `/dev/browser` 并回合成 `200 OK` 会导致 `./favicon.svg` 等相对路径错解析 | 采纳：移除 `base.slice(0, -1)` 匹配，仅匹配 `base` 与 `${base}index.html`（§2.1） |
| I2 | important | 缺 `204`/`205`/`304` 空 body 守卫、`206`/`Vary: *` 缓存守卫及异步 `clone()` 锁体竞态 | 采纳：统一 `sanitizeNavigationResponse`，仅缓存 `200 text/html` 且由已读 `ArrayBuffer` 同步构缓存响应、剥离 `vary` 并用 `ignoreVary: true` 读取（§2.1） |
| I3 | important | `fetch` 中异步调用 `event.waitUntil` 在 WebKit 存在 `InvalidStateError` 风险，且 `install`/`activate` 缺少容错包裹 | 采纳：`handleAppNavigation` 返回 `{ response, cacheWrite }` 由 `fetch` 同步注册 `respondWith` + `waitUntil`；`install` 包 `skipWaiting()`；`cleanupOldNavCaches` 内部兜底不中断 `clients.claim()`（§2.1） |
| I4 | important | `new Request(request.url, ...)` 默认 `Accept: */*` 影响 Vite dev `indexHtmlMiddleware` 与部分 CDN | 采纳：透传/补齐 `Accept: text/html,...`，不透传条件缓存头（§2.1） |
| M1 | medium | `src/sw/navigation.ts` 需同时通过 `tsconfig.sw.json` 与 `tsconfig.test.json` 且不向 `dist/sw.js` 引入额外共享 chunk | 采纳：`navigation.ts` 保持零跨目录 import 与共享标准类型（§2.1） |
| M2 | medium | `main.tsx` `onResume` 中 SW 更新调用需与首屏保持一致的 `navigator.serviceWorker` 守卫 | 采纳：补齐三段守卫与 `.catch(() => {})`（§2.1） |
| m1–m2 | minor | E2E 同步等待 `controller` 与 `cache.put` 用 `expect.poll`；§2.2 补去掉 `no-store` 不影响 bfcache 说明 | 全部采纳并补入 §2.2、§4 |

---

## 7. Code Review 处置记录

独立 code review（subagent `V2 Code Reviewer`，基于 `67a47ee8..ccfc5e61`）产出 0 Critical / 2 Important / 3 Medium / 2 Minor：

| 编号 | 级别 | 审查要点 | 处置结论 |
|---|---|---|---|
| I1 | important | `handleAppNavigation` `200 OK` 分支中 `sanitizeNavigationResponse`（`res.arrayBuffer()`）在降级 `try/catch` 之外，传输中途断流无法回退缓存 | 已修复：将 `sanitizeNavigationResponse` 纳入 `try/catch`，读体失败时查缓存兜底，并补回归单测 |
| I2 | important | Playwright E2E 首跳后缓存为空再导航，无法区分 Network-First 与 Cache-First | 已修复：在 `controller !== null` 后预写入带 `stale-sentinel` 的旧 HTML 缓存，断言新导航渲染新壳且覆写清除哨兵 |
| M1 | medium | `isCacheableHtmlResponse` 未排除 0 字节 `200 text/html` 空响应体 | 已修复：增加 `body.byteLength === 0` 守卫并补单测 |
| M2 | medium | `sw/index.ts` 直接求值全局 `caches` 未做同步 `try/catch`，受限上下文抛 `SecurityError` 可能跳过 `clients.claim()` 或 `respondWith` | 已修复：抽取 `getAvailableCaches()` 同步容错封装 |
| M3 | medium | 单测缺 `304`、非 `ok` 非重定向无缓存、断网/5xx 读缓存异常、子路径 `base: "/dev/browser/"` 四类边界覆盖 | 已修复：全部补入 `sw-navigation.node.test.ts` |
| m1 | minor | `NULL_BODY_STATUSES` 在 `sw/index.ts` 与 `sw/navigation.ts` 重复定义 | 暂不合并：保持 `navigation.ts` 最小导出面，不额外导出内部常量 |
| m2 | minor | `isAppEntryNavigation` 中 `api/projects/` 与 `sandbox/` 显式前缀排除在精确匹配前冗余 | 保持现状：作为防未来放宽入口匹配时的显式纵深防御守卫 |
