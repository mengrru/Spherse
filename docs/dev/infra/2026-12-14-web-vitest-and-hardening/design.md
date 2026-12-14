# `packages/web` 安全与可靠性加固 + Vitest 单元测试套件设计

- 日期：2026-12-14
- 状态：Reviewed（已吸纳 Design Review 全部 15 条反馈，进入实现）
- 关联：`docs/dev/backlog.md`（「修复 `packages/web` Deep-link 自动连接与明文传输缺陷」「为 `packages/web` 建立 Vitest 单元测试套件并接入 `npm run verify`」「BrowserPage render 期 navigate 重定向疑似失效」）、`docs/dev/features/2026-09-29-mobile-connect-ux/design.md`

---

## 1. 背景与现状核实

`packages/web`（约 1,180 LOC）是移动端 PWA 壳，此前为全仓唯一 0 测试 workspace，且存在若干已确认的安全与可靠性缺陷。逐项对照真实源码核实如下：

1. **`packages/web/src/pages/MobileConnectPage.tsx`（L40–81）**：
   - **深链无确认自动连接**：`useEffect` 读取 `?base=&token=&targetPath=` 后立即触发 `handleConnect`。任何外部钓鱼链接（`#/?base=https://evil.example&token=...`）均可无确认接管连接、覆盖本地保存的桌面端连接并向外发请求（`App.tsx:94` 刻意将 `/?` 保留给连接页消费，已连状态下同样会落入此页）。同时未校验 `base` 格式与协议，且仅含孤立 `?token=` 时不剥离敏感参数。
   - **`targetPath` 未校验**：`navigate(targetPath, { replace: true })` 直接消费来自深链和扫码的原始值，未拦截协议相对路径（`//evil.com`）、反斜杠路径（`/\evil.com`）、绝对 URL、`javascript:` 或递归深链 `/?base=...&token=...`。
   - **未验证即写 `localStorage`**：`handleConnect` 第 43 行在 `restoreProjects` 之前调用 `persistConnection(conn)`；鉴权失败（401）、网络错误或非法 URL 都会提前覆盖破坏已保存连接。另外 `/api/connection/info` 属于 server 侧 `PUBLIC_PATHS`（免鉴权），与 `restoreProjects` 并行运行会在 401 失败路径上误弹版本警告或版本墙。
   - **状态机与竞态**：`let finish` 闭包先引用后赋值；缺少同步防重入与卸载守卫；`hasSavedConnection` 仅挂载时读一次；深链 `useEffect` 空依赖不响应同页 hash 变化。
2. **`packages/web/src/pages/connect/ManualPanel.tsx`（L27–99）**：
   - **允许非本地明文 `http://` 且无 URL 校验**：只要非空即允许提交，放行公网明文 `http://`、局域网 `http://`、非 `http(s)` 协议与非法 URL 字符串。
   - **Token 明文展示**：`ClearableField` 硬编码 `type="text"`，且 `<FieldLabel>` 与 `<Input>` 缺少 `htmlFor` / `id` 绑定。
3. **`packages/web/src/version-guard.tsx`（L57–70）**：
   - **`clearTimeout` 未放 `finally`**：`fetch` 异常/中断时跳过第 67 行 `clearTimeout(timeout)` 造成 10s 定时器泄漏；且 `res.json()` 在 `clearTimeout` 之后，未受同一超时保护。
   - **启动检查竞态与会话 dismiss 卡死**：`main.tsx:9` 启动期 fire-and-forget 的 `runWebVersionGuard()` 可能晚于连接页的新服务器检查返回并覆盖 UI；若旧检查先挂载遮罩（`pendingOnDismiss = null`）或同会话曾点过「暂不升级，继续使用」（`overlayDismissed = true`），重连不兼容服务端时会导致 `MobileConnectPage` 卡死在连接页。
4. **`packages/web/src/host-bridge-web.tsx`（核实）与其他边界**：
   - `saveBlob` 的 `URL.revokeObjectURL` 已修复为 60s 延迟释放（L218），本次补充回归单测。
   - `readWebConnection()` 未校验存储数据运行时类型与 URL 合法性（存量非回环明文 `http://` 连接可绕过 D2，损坏 JSON 值可抛 `TypeError`）。
   - `clearConnection`（L197）与 `VersionBlockOverlay.tsx:47` 的 `localStorage.removeItem` 未包 `try/catch`。
   - `ScanPanel.tsx:136` `getUserMedia` catch 分支缺少 `if (cancelled) return;`，`handleFileChange` 缺少卸载守卫。
   - **`packages/app/src/pages/BrowserPage.tsx`（L20–23，同在 backlog）**：在 render 期直接调用 `navigate(...)`（React Router 反模式），导致 web 壳访问 `/project/:id/browser` 时无法重定向、停在空白路由。
5. **测试空白**：`packages/web` 无 `vitest.config.ts`、`vitest.setup.ts`、`src/test/jest-dom.d.ts`、`test` script 及任何单元测试，未接入 `npm run verify`（现已由 Turborepo `turbo run build typecheck test` 编排）。

---

## 2. 已确认的核心决策

与用户确认的 4 项产品与安全决策：

- **D1（深链确认 — A1）**：所有经 URL 深链（`?base=&token=`）进入的连接请求一律要求用户显式点击一次「确认连接」；不做自动连接豁免，第一时间剥离 URL 中的敏感参数。
- **D2（URL 协议策略 — B1）**：统一严格策略——仅允许 `https://` 与本地回环 `http://`（`localhost` / `127.0.0.1` / `::1` / `[::1]`）；所有非回环 `http://`（含局域网私有 IP）、非 `http(s)` 协议、内嵌凭据（`user:pass@`）与畸形 URL 一律拒绝。该校验统一应用于手动输入、深链、扫码及 `readWebConnection()` 冷启动恢复（存量不合规连接自动失效回落连接页）。
- **D3（`targetPath` 白名单 — C1）**：仅放行解析后同源且路径匹配 `/project/<non-empty-id>...` 的合法站内路由（对齐桌面端 `MobileAccessPanel.tsx:110` 实际生成规则），并丢弃 `hash` 片段；其余非法或非项目路径一律安全忽略，回落到 `/project/${firstProjectId}` 或 `/`。
- **D4（顺带修复 `BrowserPage.tsx`）**：将 `packages/app/src/pages/BrowserPage.tsx` render 期 `navigate` 改为 `<Navigate to={...} replace />`，并升级 `save-export-degradation.test.tsx` 为真实路由重定向断言。

---

## 3. 详细设计

### 3.1 连接校验纯逻辑：`packages/web/src/pages/connect/connect-validation.ts`

新增纯函数模块（零 React/DOM 依赖），统一作为手动输入、深链、扫码与持久化读取的唯一校验事实源：

```ts
export type BaseUrlValidationError =
  | "invalid-url"
  | "insecure-http"
  | "embedded-credentials";

export type BaseUrlValidationResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; reason: BaseUrlValidationError };

export function validateConnectBaseUrl(raw: string): BaseUrlValidationResult;
export function baseUrlErrorTranslationKey(reason: BaseUrlValidationError): TranslationKey;
export function sanitizeTargetPath(raw: string | null | undefined): string | undefined;
```

规则细节：
- `validateConnectBaseUrl(raw)`：
  1. 若 `typeof raw !== "string"` 或 `raw.trim() === ""` 或包含控制字符 `[\u0000-\u001f\u007f]`（防止 WHATWG `new URL` 静默剥离 `\t`/`\r`/`\n`）→ `invalid-url`。
  2. 若 `trimmed.includes("?") || trimmed.includes("#")`（防空 `?`/`#` 与 query/fragment 污染拼接）→ `invalid-url`。
  3. 用 `new URL(trimmed)` 解析；失败 → `invalid-url`。
  4. 仅允许 `protocol === "https:"` 或 `protocol === "http:"`；其他 → `invalid-url`。
  5. 若 `parsed.username !== ""` 或 `parsed.password !== ""` → `embedded-credentials`。
  6. 若 `parsed.protocol === "http:"`：归一化 `hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase()`，仅当 `hostname` 属于 `{"localhost", "127.0.0.1", "::1"}` 放行；否则 → `insecure-http`。
  7. 二次检查 `parsed.search !== "" || parsed.hash !== ""` → `invalid-url`。
  8. 返回 `ok: true`，`normalizedUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}``（同时规范化协议/主机名大小写、默认端口与尾部斜杠）。
- `sanitizeTargetPath(raw)`：
  1. 空值 / 非字符串 / 含控制字符 `[\u0000-\u001f\u007f]` → `undefined`。
  2. 必须以单个 `/` 开头，不得以 `//` 开头，不得包含反斜杠 `\`。
  3. 用虚构 origin 解析：`const parsed = new URL(trimmed, "https://spherse.invalid")`，验证 `parsed.origin === "https://spherse.invalid"`。
  4. 校验 `parsed.pathname` 匹配 `/^\/project\/[^/]+(?:\/.*)?$/`（杜绝 `/project/` 与 `/project//` 空项目段绕过）。
  5. 丢弃 `parsed.hash`（避免污染 `App.tsx:48` 的 `routeProjectId` 匹配），仅返回 `${parsed.pathname}${parsed.search}`。

### 3.2 验证通过后再写 `localStorage` 与连接状态一致性

涉及 `host-bridge-web.tsx`、`version-guard.tsx`、`MobileConnectPage.tsx` 协同：

1. **`packages/web/src/host-bridge-web.tsx`**：
   - 抽取纯函数 `resolveWebChannel({ pathname, hostname, mode })` 与 `resolveScopedStorageKey(key, pathname)`，使 `"local"` / `"dev"` / `"prod"` 与 `:dev` 键隔离可确定性单测。
   - 维护模块级内存兜底 `memoryConnection: { baseUrl: string; token: string } | null`：
     - `readWebConnection()`：优先读 `localStorage`（JSON 解析失败或 `localStorage` 异常回落 `memoryConnection`）；校验运行时类型（`baseUrl` 为 string、`token` 为非空 string）并通过 `validateConnectBaseUrl(baseUrl)`，不合规（含存量非回环明文 `http://`）返回 `null`（fail-closed 回落连接页）。
     - `persistWebConnection(conn)`：对 `conn.baseUrl` 规范化、写入 `memoryConnection`，并在 `try/catch` 中写 `localStorage` 返回 `boolean`。即使隐私模式/配额满导致 `localStorage.setItem` 失败，同会话内 `bridge.getServerBaseUrl()` / `bridge.getServerAccessToken()` 与 `useBusStore.init(bridge)` 仍经 `memoryConnection` 读取已验证连接，彻底避免 `useAppStore` 与 `useBusStore` 脑裂。
     - `clearWebConnection()`：清空 `memoryConnection = null` 并在 `try/catch` 中 `localStorage.removeItem(WEB_CONNECTION_STORAGE_KEY)`，供 `bridge.clearConnection` 与 `VersionBlockOverlay.tsx` 共用。
   - 新增 `createCandidateWebHostBridge(baseBridge: HostBridge, conn: { baseUrl: string; token: string }): HostBridge`：
     - 复用 `createWebProjectApi(() => Promise.resolve(normalizedBase), () => Promise.resolve(conn.token))`，覆写 `getServerBaseUrl` / `getServerAccessToken` / `project`，其余能力继承 `baseBridge`；全程不碰 `localStorage` 与 `memoryConnection`。

2. **`packages/web/src/version-guard.tsx`**：
   - 引入单调递增 `guardGeneration` 与 `activeController: AbortController | null`：新一次 `runWebVersionGuard` 调用时中止前一次未完成请求并递增值，旧响应迟到直接丢弃并返回 `"ok"`，消除与 `main.tsx:9` 启动检查的竞态。
   - `runWebVersionGuard(onDismiss?: () => void, overrideConn?: { baseUrl: string; token?: string }): Promise<AppVersionCompatibility>`：
     - 优先使用 `overrideConn`，否则回退 `readWebConnection()`。
     - 将 `clearTimeout(timeout)` 放入包裹 `fetch` 与 `res.json()` 的 `try ... finally` 块中，确保任何错误/中断/早返回均 100% 释放定时器。
     - 当 `result === "incompatible"`：
       - 若 `overlayDismissed === true`（同会话已点过暂不升级）：直接返回 `"ok"`（**绝不调用 `onDismiss`**，由调用方单次执行 `finish()`，避免双重 toast/navigate 与静默卡死）；
       - 若 `overlayHost` 已挂载：更新 `pendingOnDismiss = onDismiss ?? pendingOnDismiss` 并返回 `"incompatible"`（保证最新调用方在用户点击暂不升级后仍能继续导航）；
       - 否则挂载 `VersionBlockOverlay` 并返回 `"incompatible"`。
   - 导出 `resetWebVersionGuard()`（中止在途请求、卸载 `overlayRoot`、移除 `overlayHost`、复位全部模块状态），供单测 `afterEach` 干净隔离。

3. **`packages/web/src/pages/MobileConnectPage.tsx` 的 `handleConnect` 编排**：
   - 增加 `connectingRef`（同步防重入）与 `mountedRef`（卸载守卫）。
   - 入口先用 `validateConnectBaseUrl(conn.baseUrl)` 与 `conn.token.trim() !== ""` 校验（统一兜底所有入口），并用 `sanitizeTargetPath(targetPath)` 清洗 `targetPath`。
   - 构造 `candidateBridge = createCandidateWebHostBridge(bridge, normalizedConn)`。
   - **步骤 1（鉴权与连通性验证）**：`const firstProjectId = await restoreProjects(candidateBridge, { initialGate: false });`
     - 若抛错（401 / 网络不可达 / 超时），进入 `catch` 弹失败 toast，`localStorage`、`memoryConnection`、`hasSavedConnection`、bus 与 version-guard **全部未被污染**。
   - **步骤 2（持久化与总线初始化）**：`restoreProjects` 成功后：
     - 调用 `persistWebConnection(normalizedConn)` 并 `if (mountedRef.current) setHasSavedConnection(true)`。
     - 启动 `void useBusStore.getState().init(bridge)`。
   - **步骤 3（版本检查与导航）**：
     - 先定义 `finish` 函数（带 `mountedRef.current` 检查，消除原 `let finish` 先引用后赋值竞态）。
     - 调用 `const compatibility = await runWebVersionGuard(finish, normalizedConn)`。
     - 若 `!mountedRef.current` 返回；若 `compatibility === "incompatible"` 由遮罩接管；否则调用 `finish()` 跳转至 `safeTargetPath ?? (firstProjectId ? /project/${firstProjectId} : "/")`。

### 3.3 深链确认交互与组件拆分（`MobileConnectPage.tsx` + `ConfirmDeepLinkPanel.tsx`）

- 将深链确认卡片抽为独立展示组件 `packages/web/src/pages/connect/ConfirmDeepLinkPanel.tsx`，保持 `MobileConnectPage.tsx` 在 150 行软阈值附近。
- `MobileConnectPage.tsx` 的 `useEffect` 依赖 `[searchParams, setSearchParams, t]`：
  - 只要 `searchParams` 包含 `base`、`token` 或 `targetPath` 中任一敏感参数（具体为 `has("base") || has("token")`）：
    1. **立即从 URL 剥离** `base`、`token`、`targetPath`（`setSearchParams(cleaned, { replace: true })`），避免 token（即便孤立 `?token=`）残留地址栏或历史记录。
    2. 若缺少 `base` 或 `token.trim() === ""`，直接忽略并结束（不进入确认态）。
    3. 校验 `validateConnectBaseUrl(base)`：不合法则 `toast.error(t(baseUrlErrorTranslationKey(result.reason)))` 并结束。
    4. 合法则 `setMode("menu")` 并 `setPendingDeepLink({ baseUrl: result.normalizedUrl, token: token.trim(), targetPath: sanitizeTargetPath(path) })`，**不发起任何网络请求、不写 `localStorage`**。
- `ConfirmDeepLinkPanel` 渲染：
  - 标题：`mobile-connect.confirmTitle`
  - 正文：`mobile-connect.confirmDescription`
  - 高亮只读展示 `pendingDeepLink.baseUrl`（`font-mono break-all`）
  - 当当前已保存连接 `savedBaseUrl`（经 `readWebConnection()` 已归一化）存在且 `savedBaseUrl !== pendingDeepLink.baseUrl` 时，展示替换提醒：`mobile-connect.confirmReplaceNotice`（插值 `{currentBaseUrl}`）
  - 操作按钮：
    - 「确认连接」（`mobile-connect.confirmConnect`）：清空 `pendingDeepLink` 并调用 `handleConnect(...)`
    - 「取消」（`common.cancel`）：清空 `pendingDeepLink`、`setMode("menu")`；若 `useAppStore.getState().activeProjectId` 存在则 `navigate(/project/${activeProjectId}, { replace: true })` 回到原项目。

### 3.4 `ManualPanel.tsx` 与 `ScanPanel.tsx` 加固

- **`ManualPanel.tsx`**：
  - `<form noValidate onSubmit={handleSubmit} ...>` 显式加 `noValidate`，保留移动端 URL 键盘（`type="url" inputMode="url"`）同时避免原生校验截断自定义 `FieldError`。
  - 失焦或尝试提交时，若 `baseUrl.trim() !== ""` 且 `validateConnectBaseUrl(baseUrl)` 不通过，通过 `@spherse/app/ui/field` 的 `FieldError` 展示 i18n 错误并给 `<Field data-invalid>` 与 `<Input aria-invalid>` 标记；提交时阻断 `onSubmit`。
  - `token` 输入框默认 `type="password"`、`autoComplete="off"`，右侧使用单个 RTL 安全 flex 容器（`absolute end-2 top-1/2 -translate-y-1/2 flex items-center gap-1`）放置显示/隐藏切换按钮（`EyeIcon` / `EyeOffIcon`，`aria-label` 对应 `mobile-connect.showToken` / `mobile-connect.hideToken`）与清除按钮（`XIcon`），输入框留足 `pe-16`。
  - 为 `ClearableField` 补齐 `useId()` 绑定 `<FieldLabel htmlFor={id}>` 与 `<Input id={id}>`。
- **`ScanPanel.tsx`**：
  - `start()` catch 分支增加 `if (cancelled) return;`。
  - 增加 `mountedRef` 保护 `handleFileChange` 异步解码完成后的回调与 toast。
  - 解析 `parseConnectPayload(payload)` 后校验 `conn.token.trim() !== ""` 与 `validateConnectBaseUrl(conn.baseUrl)`；不合法时按 `baseUrlErrorTranslationKey(reason)` 给出明确提示（实时扫码写 `notice`、图片识别弹 `toast.error`），且不置 `detectedRef.current = true`，不锁死后续扫描。

### 3.5 `packages/app/src/pages/BrowserPage.tsx` 修复

- 将 render 期 `navigate(`/project/${projectId}`, { replace: true }); return null;` 替换为 `<Navigate to={`/project/${projectId}`} replace />`（移除 `useNavigate`）。
- 更新 `packages/app/src/features/chat/save-export-degradation.test.tsx`，使用 `<Routes>` 定义 `/project/:projectId` 与 `/project/:projectId/browser` 路由，断言 web 壳访问 `/project/p1/browser` 时真正完成重定向至 `/project/p1`。

### 3.6 `@spherse/i18n` 新增文案（同步 `zh-CN` / `zh-TW` / `en`）

| 键 | `zh-CN`（基准） | `zh-TW` | `en` |
|---|---|---|---|
| `mobile-connect.confirmTitle` | 确认连接到服务器 | 確認連線至伺服器 | Confirm server connection |
| `mobile-connect.confirmDescription` | 即将通过外部链接连接到以下桌面端，请确认地址可信： | 即將透過外部連結連線至以下桌面端，請確認位址可信： | You are about to connect to the following desktop server via an external link. Please verify that the address is trusted: |
| `mobile-connect.confirmReplaceNotice` | 确认后将替换当前已保存的连接（{currentBaseUrl}） | 確認後將取代目前已儲存的連線（{currentBaseUrl}） | Confirming will replace your currently saved connection ({currentBaseUrl}) |
| `mobile-connect.confirmConnect` | 确认连接 | 確認連線 | Connect |
| `mobile-connect.invalidBaseUrl` | 请输入有效的服务器地址（如 https://... 或本地 http://localhost:...） | 請輸入有效的伺服器位址（如 https://... 或本機 http://localhost:...） | Please enter a valid server URL (e.g. https://... or local http://localhost:...) |
| `mobile-connect.insecureHttp` | 仅本地地址（localhost / 127.0.0.1 / ::1）允许 http://，远程连接请使用 https:// | 僅本機位址（localhost / 127.0.0.1 / ::1）允許 http://，遠端連線請使用 https:// | Only local addresses (localhost / 127.0.0.1 / ::1) may use http://; please use https:// for remote servers |
| `mobile-connect.embeddedCredentials` | 服务器地址不能包含用户名或密码 | 伺服器位址不可包含使用者名稱或密碼 | Server URL must not contain embedded credentials |
| `mobile-connect.showToken` | 显示访问令牌 | 顯示存取權杖 | Show access token |
| `mobile-connect.hideToken` | 隐藏访问令牌 | 隱藏存取權杖 | Hide access token |

复用已有键：`common.cancel`、`common.clear`、`common.loading`。

### 3.7 `packages/web` Vitest 套件接入与依赖卫生

- **`packages/web/package.json`**：
  - `scripts` 新增 `"test": "vitest run"`、`"test:watch": "vitest"`（与 Turborepo 对齐，不加 `pretest`）。
  - `devDependencies` 严格对齐 `packages/app/package.json` 版本范围以通过 `scripts/check-deps.mjs`：
    - `"@testing-library/jest-dom": "^6.9.1"`
    - `"@testing-library/react": "^16.3.3"`
    - `"@testing-library/user-event": "^14.6.6"`
    - `"@types/node": "^22.19.0"`
    - `"jsdom": "^29.1.1"`
    - `"vitest": "^4.1.6"`
- **`packages/web/vitest.config.ts`**：
  - `define: { __SPHERSE_WEB_VERSION__: JSON.stringify("0.1.0") }`
  - `resolve.alias`: `"@"` → `../app/src`（供 `@spherse/app/ui/*` 内部导入解析）。
  - `test`: `{ environment: "jsdom", testTimeout: 15000, setupFiles: ["./vitest.setup.ts"] }`。
- **`packages/web/vitest.setup.ts`**：对齐 `packages/app/vitest.setup.ts`（`jest-dom`、`afterEach(cleanup)`、`IS_REACT_ACT_ENVIRONMENT`、`localStorage` 与 `matchMedia` stub）。
- **`packages/web/src/test/jest-dom.d.ts`**：`import "@testing-library/jest-dom/vitest";`（使 `packages/web/tsconfig.json` `typecheck` 识别 jest-dom matcher 类型，与 `packages/app` 一致）。
- **8 组测试文件（`packages/web/src/__tests__/`）**：
  1. `connect-validation.test.ts`：`validateConnectBaseUrl`（`https://`、回环 `http://`、`[::1]` / `[0:0:0:0:0:0:0:1]`、公网/局域网 `http://`、IPv4-mapped、`user:pass@`、控制字符 `\t/\r/\n`、空 `?`/`#`、非 http(s) 协议）与 `sanitizeTargetPath`（合法 `/project/...`、`/project//`、`//evil.com`、`/\evil.com`、`hash` 剥离、`/?base=...`、控制字符）。
  2. `host-bridge-web.test.tsx`：`resolveWebChannel`（`local`/`dev`/`prod`）、`resolveScopedStorageKey`（`:dev` 隔离）、`readWebConnection`（合法、损坏类型、存量明文 http 拒绝）、`persistWebConnection` 存储异常内存兜底、`clearWebConnection` 容错、`prefs` 迁移与异常、`openExternal` 协议白名单、`saveBlob` 60s 延迟 `revokeObjectURL`、`restoreProjects`（成功、部分 `/info` 失败、HTTP 错误、10s 超时清理）、`createCandidateWebHostBridge` 不碰 `localStorage`。
  3. `version-guard.test.tsx`：无连接短路、**`fetch` 与 `res.json()` 抛错 `finally` 必 `clearTimeout`**、10s 超时、四态版本兼容（`ok`、`patch-mismatch` 过期带更新按钮/未过期无按钮/去重、`unknown`、`incompatible` 遮罩渲染与刷新/重连/暂不升级交互）、**启动检查竞态丢弃过期响应**、**`overlayDismissed` 后不卡死且不双调 `onDismiss`**。
  4. `qr-decode.test.ts`：`BarcodeDetector` 缓存与构造异常降级、`detectWithDetector`、`drawScaled` 缩放与无 2D context、`jsQrFromImageData` 与动态加载失败后重试、`decodeImageFile` 双尺寸与 `finally` `bitmap.close()`。
  5. `ManualPanel.test.tsx`：必填禁提交、**`token` 默认 `type="password"` 及显隐切换**、**远程/局域网明文 `http://`、内嵌凭据、非法 URL 经 `noValidate` 走自定义 `FieldError` 阻断**、回环 `http://` 与 `https://` 正常提交、清除与返回交互。
  6. `MobileConnectPage.test.tsx`：深链立即剥离参数（含孤立 `?token=`）且**未确认不连接/不写 `localStorage`**、确认页展示目标地址与替换提醒、取消不污染且已有活跃项目时跳回原项目、确认后**仅在 `restoreProjects` 成功后落盘**（失败不破坏原连接、不触发版本墙）、**恶意 `targetPath` 忽略回落**、非法深链直接拒绝、不兼容版本延后跳转、防重复点击、模式切换（`afterEach` 完整清理 `useBusStore` / `disposeSharedRpcClients` / `useAppStore` / `resetWebVersionGuard`）。
  7. `ScanPanel.test.tsx`：无 `mediaDevices` / 权限拒绝 / 其他错误降级 UI、摄像头流播放与单次去重触发、卸载及 `getUserMedia` 竞态卸载必停 track 与清定时器/rVFC、扫码非法 URL（如远程 `http://`）给出具体提示且不锁死后续扫描、图片解码成功与失败提示。
  8. `sw-update-handler.test.ts`（`// @vitest-environment node`）：`node:vm` 沙箱执行 `public/sw-update-handler.js`，验证无关消息忽略、仅删除 `workbox-*` 且匹配 `registration.scope` 的缓存（保留另一 scope 及非 workbox 缓存）、`skipWaiting()` 与 `ports[0].postMessage({ ok: true })` 回执及无 port 兜底。

---

## 4. 非目标与风险

### 非目标
- 不将 `host-bridge-web.tsx:85` 的 `?token=` 查询参数改为 `Authorization: Bearer`（属于 `backlog.md` 另一条独立安全议题，牵涉 server CORS / 凭据隔离整体设计）。
- 不新增 `packages/web` 的 Playwright E2E（本任务聚焦 Vitest 单元测试与 `verify` 门禁）。

### 风险与缓解
| 风险 | 缓解措施 |
|---|---|
| `packages/web` 组件测试导入 `@spherse/app/ui/*` 触发 `@/` 内部解析或类型缺失 | `vitest.config.ts` 配 `@` alias 指向 `../app/src`；新增 `src/test/jest-dom.d.ts`；`vitest.setup.ts` 补齐 `matchMedia` 与 `localStorage` stub |
| 存量用户升级前已保存非回环明文 `http://` 连接 | `readWebConnection()` fail-closed 返回 `null`，自动引导回连接页使用 `https://` 重连 |
| `packages/web` 新增 `devDependencies` 与全仓版本漂移 | 严格复用 `packages/app/package.json` 精确版本范围，由 `npm run check:deps` 自动验真 |
| `packages/web` 单测污染全局 Zustand store / RPC 单例 / 裸 `createRoot` | 显式 `resetWebVersionGuard()` + `useBusStore.teardown()` + `disposeSharedRpcClients()` + `useAppStore` 重置 |
