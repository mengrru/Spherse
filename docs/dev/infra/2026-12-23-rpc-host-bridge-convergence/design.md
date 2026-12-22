# 协议双轨清零、宿主机边界收口与前端强类型 RPC 收敛

> 日期：2026-12-23
> 范围：按两个独立顺序 PR 落地——**PR1** 收口 REST 双轨残留、RPC 错误码、宿主契约类型归属、`ProjectHostApi` 拆分与三壳共享工具；**PR2** 彻底下线 `api-adapter.ts`（626 LOC）并将 `@spherse/app` 迁移至强类型 `TypedRpcClient` + 极薄 `ResourceClient`。

## 1. 背景与目标

`NodeFsPort` 迁入 `@spherse/storage/node`（PR #267）完成后，跨包协议与三壳适配层仍存在四处历史半截迁移：

1. **REST → WS RPC 双轨残留与错误码错配**
   - 死兼容路由 `/api/projects/:projectId/preview/__auth/:token/*` 在全仓生产代码中 0 调用方，却仍在全局鉴权链解析主 token（`routes/preview.ts`、`middlewares/auth.ts`、`preview-tickets.ts`、`browser/src/sandbox/opfs-preview.ts`、`sdk/src/runtime/events.ts`）。
   - 纯 JSON 端点滞留 HTTP：`DELETE /api/projects/:id/attachments`（Browser 已走 RPC `attachments.delete`，Server 未挂载）与 `POST /api/projects/:id/images/export`（纯 JSON `{ src, dest }`）。
   - `packages/web/src/host-bridge-web.tsx` 仍调 `@deprecated` 的 `GET /api/projects` 与 `GET /api/projects/:id/info`（且以 `?token=` 传参），而 Browser 已走 RPC `connection.projects` / `connection.projectInfo`。
   - `packages/rpc/src/methods/shared/errors.ts` 的 `toDataAppError` 将 HTTP 状态码 `409/404/400/422` 直接填入 `RpcAppError.code`，前端 `STATUS_BY_CODE` 仅认 `100/101/102/-32602`，导致全部 `data.*` 业务错误在客户端退化为 `500`；`packages/rpc` 内还散落大量魔数 `100/101/102/-32602/-32603`。
2. **Desktop 主进程反向依赖 React renderer 包**
   - `packages/desktop/electron/{settings,migrate-legacy-settings,preload,types,ipc/host-prefs,ipc/mobile}.ts` 从 `@spherse/app/host-bridge` 导入 `DesktopPrefs` / `GeneralPrefs` / `ThemeMode` / `MobileAccess*` / `Update*` / `RestoredProject` / `SaveDialogOptions`，而 `@spherse/app` 在 `packages/desktop/package.json` 仅作 `devDependencies`，形成主进程依赖 UI 包的职责倒置。
3. **`ProjectHostApi` 仍为 Desktop 形态，逼出 13 个壳 Stub 与三壳重复工具**
   - `ProjectHostApi` 要求 10 个桌面语义必填方法 + 4 个可选扩展方法 + `openMode: "create-name"` 借壳重载，导致 `web` 维护 7 个、`browser` 维护 6 个空 stub/throw。
   - `web` 与 `browser` 各自复制了 `openExternal`、`saveBlob`（timeout 漂移为 60s vs 5s）、`localStorage` prefs、`lastActiveProject` 与 `LOOPBACK_HOSTS` channel 判定；`eslint.config.js` 禁止壳深度导入 `@/*` 时漏配了 `packages/browser/src/**`。
4. **前端 626 LOC 手写 `api-adapter.ts` 绕过 `TypedRpcClient`（PR2）**
   - `@spherse/contracts` 已有 `rpcMethodSchemas` 单一来源、`@spherse/rpc` 已有 `createTypedRpcClient`，但 `@spherse/app` 仍手写 77 个方法名与 `schemas.*` 重复绑定，导致 9 处 `catching()` 无条件静默吞错、`agents.getTheme` 漏校验、`getSessionMessagesPage` 无 `limit` 时强转不兼容类型、`getContent` 与 `readContent` 双胞胎并存。

### 明确不做的事

- **保留物理上必须走 HTTP 的端点**：`GET /health`、`GET /api/connection/info`（供 Web 壳 WS 建连前做无鉴权版本预检，摘除 `@deprecated`）、`POST /api/projects/:id/preview-ticket`、`GET /api/projects/:id/preview(/__ticket/:ticket)/*`、`GET /api/projects/:id/download/*`、multipart `POST /api/projects/:id/upload/*` 与 `POST /api/projects/:id/attachments`。
- **暂不强拆 `@spherse/contracts` 对 `@spherse/core` 的单文件 type-only 依赖**（`websocket.ts:2-8`），避免把 `@earendil-works/pi-agent-core` 引入 `contracts`，留待后续 Chat 统一 `SessionEvent` 事实流时自然解除。
- **不在本系列改动 `RuntimeWorker` 状态机、Browser 沙箱桥、`useProjectDataStore` 或 HTML 宿主合并**（各自归属后续独立重构）。

---

## 2. PR1 设计：协议双轨清零、错误码统一与宿主边界收口

### 2.1 删除 `/preview/__auth/:token/*` 死兼容路由
- `packages/server/src/routes/preview.ts`：移除 `/api/projects/:projectId/preview/__auth/:token/*` 路由；仅保留 `/preview/__ticket/:ticket/*` 与 `/preview/*`。
- `packages/server/src/middlewares/auth.ts`：移除 `PREVIEW_AUTH_PREFIX`、`extractPreviewPathToken` 及路径主 token 认证分支；仅保留 `Authorization: Bearer`、`?token=` 与 `/preview/__ticket/:ticket/`。
- `packages/server/src/preview-tickets.ts`：`redactPreviewUrl` 仅脱敏 `/__ticket/[^/?]+` 与 query（已无 `__auth` 凭据路径）。
- `packages/browser/src/sandbox/opfs-preview.ts`：`decodePreviewRelPath` 移除 `__auth/` 剥离与嵌套校验分支，仅保留 `__ticket/`（若残留）。
- `packages/sdk/src/runtime/events.ts`：`resolveEventPath` 移除 `projectSegments[0] === "__auth"` 兼容分支，仅识别 `"__ticket"`。
- 清理并更新上述各包及 E2E 中仅测 `__auth` 的用例（保留防泄漏断言如 `expect(src).not.toContain("/__auth/")`）。

### 2.2 纯 JSON 端点迁入 WS RPC & 方法表重分区

| 原 REST 端点 | 新 RPC 方法 | 归属组 | 挂载端 |
|---|---|---|---|
| `DELETE /api/projects/:id/attachments` | `attachments.delete`（复用已有 schema） | 晋升至 `@spherse/rpc/methods` 的 `contentGroup`（`rpc-content`） | `server` + `browser` |
| `POST /api/projects/:id/images/export` | `images.export`（`rpcMethodSchemas["images.export"]`） | 新增 server 专属 `imagesExportGroup`（`packages/server/src/rpc/images-export-group.ts`） | `server` |
| `GET /api/projects`、`GET /api/projects/:id/info` | `connection.projects`、`connection.projectInfo`（已有） | `connectionGroup` | `server` + `browser` |

方法契约表 `rpcMethodSchemas`（`@spherse/contracts/src/rpc-methods.ts`）总计由 **91 → 92**：
- 基座方法：**85**（项目级 67 + 宿主级 18；`contentGroup` 含 `attachments.delete`）
- Server 专属：**2**（`skills.install`、`images.export`）
- Browser 专属：**5**（`attachments.upload`、`content.upload`、`browser.createProject`、`browser.importProject`、`browser.removeProject`；`packages/browser/src/worker/methods/attachments-group.ts` 仅保留 `attachments.upload`）

具体清理：
- 删除 `packages/server/src/routes/images.ts` 与 `routes/index.ts` 注册。
- 删除 `packages/server/src/routes/attachments.ts` 的 `fastify.delete(...)` 路由。
- 删除 `packages/server/src/routes/connection.ts` 的 `GET /api/projects` 与 `GET /api/projects/:projectId/info`，保留 `GET /api/connection/info` 并移除过时的 `@deprecated` 注释。
- `packages/app/src/lib/rpc/api-adapter.ts`（PR1 过渡内）：`deleteAttachment` 移除 `isLocalRuntimeBaseUrl` 分支，三端统一调 `attachments.delete`；`exportImage` 改调 `images.export`（PR2 中随 `api-adapter.ts` 整体退役）。

### 2.3 Web 壳 `restoreProjects` 迁至 WS RPC（含候选连接探活）
- 在 `packages/app/src/lib/rpc/shared.ts` 新增辅助函数 `createEphemeralRpcClient(baseUrl: string, accessToken: string | null): RpcClient`（构造 `maxRetries: 0` 的 `RpcWsTransport` + `RpcClient`，不入全局 `shared` 池：遇到 Fastify `onRequest` 401 拒绝握手触发浏览器 `CloseEvent 1006` 时立即 fail-fast reject 而非挂满 10s，调用方在 `finally` 中清除 10s 超时定时器并 `client.dispose()`）。
- `packages/web/src/host-bridge-web.tsx` 的 `restoreProjects` 通过 `@spherse/app/shell-utils` 的 `restoreProjectsViaRpc(rpcClient, { fallbackOnInfoError: true, timeoutMs: 10_000 })` 实现（在 `shell-utils` 内部包装 `createTypedRpcClient`，因此 `packages/web` 无需新增 `@spherse/rpc` 依赖）：
  - 普通桥（已保存连接）：`baseUrl === ""` 时返回 `[]`；否则经 `getSharedRpcClient(baseUrl, getToken)`（不传 `authority: "bridge"`，保留 `bus-store.ts` 为唯一 store-first `bridge` 权威以免覆盖同 host token 轮换重连链路）走共享 WS 通道调 `connection.projects` + `Promise.allSettled(connection.projectInfo)`。
  - 候选桥（`createCandidateWebHostBridge`）：使用 `createEphemeralRpcClient(normalizedBase, conn.token)` 执行完全相同的 RPC 恢复流程并在 `finally` 中 `dispose()`，验证真实 WS 连通性与 token 鉴权且不修改 `localStorage`、不污染 `shared` 池。
  - 错误信息保留可读诊断，且不再以 `?token=` 拼接 HTTP 查询串。

### 2.4 RPC 错误码统一
- `packages/rpc/src/methods/shared/errors.ts` 的 `toDataAppError` 全面改用 `RpcErrorCode`：
  - `VersionConflictError` → `RpcErrorCode.AppInvalidState`（`data: { code: "version_conflict", currentVersion }`）
  - `ManifestStaleError` → `RpcErrorCode.AppInvalidState`（`data: { code: "manifest_stale", validNames }`）
  - `UnknownEntryError` → `RpcErrorCode.AppNotFound`（`data: { code: "unknown_entry", validNames }`）
  - `DataValidationError` → `RpcErrorCode.InvalidParams`（`data: { code: "validation_failed", fields }`）
  - `DataFileCorruptedError` → `RpcErrorCode.AppInvalidState`（`data: { code: "file_corrupted" }`）
  - `ForbiddenKeyError` → `RpcErrorCode.AppAccessDenied`（`data: { code: "forbidden_key" }`）
  - `AccessDeniedError` → `RpcErrorCode.AppAccessDenied`（`data: { code: "access_denied" }`）
  - fallback → `RpcErrorCode.InvalidParams`（`data: { code: "bad_request" }`）
- 清理 `packages/rpc/src/` 全部手写魔数 `100 / 101 / 102 / -32602 / -32603` 为 `RpcErrorCode.*` 枚举。
- 在 `packages/rpc/src/methods/shared/errors.test.ts` 或 `data-group` 测试与 `api-adapter.test.ts` 中钉住 `data.*` 错误不再落入 500。

### 2.5 宿主机 IPC 契约类型迁入 `@spherse/contracts`（解除 `desktop → app` 倒置）
- 在 `packages/contracts/src/host.ts` 定义纯跨进程 IPC 宿主契约类型（零 React / DOM / Node 依赖），由 `@spherse/contracts` 根入口以 `export type` 导出：
  - `ThemeMode`、`GeneralPrefs`、`DesktopPrefs`
  - `RestoredProject`、`SaveDialogFilter`、`SaveDialogOptions`
  - `UpdateStatus`、`UpdateState`、`UpdateEvent`
  - `TunnelStatus`、`MobileTunnelMode`、`MobileAccessState`、`MobileAccessEvent`、`EnableMobileAccessOptions`
  - （`Surface`、`ReleaseChannel` 属前端/壳进程内分类器，继续留在 `@spherse/app/host-bridge`，不进 wire/IPC 契约包。）
- `packages/app/src/lib/host-bridge.ts` 从 `@spherse/contracts` `import type` 并 `export type` 这些类型（保持 `@spherse/app/host-bridge` 既有导入方零破坏）。
- `packages/desktop/electron/{types,settings,migrate-legacy-settings,preload,ipc/host-prefs,ipc/mobile}.ts` 全部改为从 `@spherse/contracts` 导入上述类型，彻底消除 `packages/desktop/electron/**` 对 `@spherse/app` 的任何引用；`@spherse/contracts` 保持在 `packages/desktop/package.json` 的 `devDependencies`（全为 `import type`，符合 ADR-0009 与 `check:deps` 规范）。

### 2.6 拆分 `ProjectHostApi`（消 13 个壳 Stub）+ 抽取三壳公共工具 + Browser ESLint 守卫

#### 新的正交项目宿主 API（`packages/app/src/lib/host-bridge.ts`）
```ts
export interface ProjectSessionHostApi {
  restoreProjects(): Promise<RestoredProject[]>;
  setLastActiveProject(projectId: string): Promise<void>;
  getLastActiveProject(): Promise<string | null>;
}

export interface DesktopProjectHostApi {
  selectDirectory(): Promise<string | null>;
  selectSkillZip(): Promise<string | null>;
  openProject(projectRoot: string): Promise<{ projectId: string } | null>;
  addOpenProject(projectId: string, projectRoot: string): Promise<void>;
  closeProject(projectId: string, projectPath: string): Promise<void>;
  openProjectFolder(projectRoot: string): Promise<void>;
  openFileExternal(absolutePath: string): Promise<void>;
  downloadFile(absolutePath: string): Promise<void>;
}

export interface BrowserProjectHostApi {
  createProject(name: string): Promise<{ projectId: string }>;
  createQuickStartProject(options: { name: string; locale: string }): Promise<{ projectId: string }>;
  importProjectZip(file: File): Promise<{ projectId: string }>;
  exportProjectZip(projectId: string, mode?: ProjectExportMode): Promise<{ filename: string }>;
}

export interface HostBridge {
  // ...
  readonly project: ProjectSessionHostApi;
  readonly desktopProject?: DesktopProjectHostApi;
  readonly browserProject?: BrowserProjectHostApi;
}
```
三端实现结果：
- **Desktop**：提供 `project` + `desktopProject`（0 stub）。
- **Web**：仅提供 `project`（0 stub；删除原 7 个空实现/throw）。
- **Browser**：提供 `project` + `browserProject`（0 stub；删除原 6 个空实现与 `openMode: "create-name"` 重载）。
- 前端 11 个消费点显式按能力读取 `bridge.desktopProject` / `bridge.browserProject`（替代 `bridge.project?.openMode === "create-name"` 的隐式探测）。

#### 三壳公共浏览器工具（新增 `@spherse/app/shell-utils` 白名单导出）
在 `packages/app/src/lib/shell-utils.ts` 收敛 `web` 与 `browser` 重复工具，经 `packages/app/package.json` `exports["./shell-utils"]` 导出：
- `openExternalUrl(url: string): Promise<void>`（统一 `http:`/`https:`/`mailto:`/`tel:` 白名单 + `noopener,noreferrer`）
- `saveBlobToDisk(filename: string, blob: Blob): Promise<void>`（统一 `60_000ms` 释放 ObjectURL，避免 Safari 慢下载提前 revoke）
- `isLoopbackHostname(hostname: string): boolean`
- `createLocalStoragePrefsApi(options: { storageKey: string; defaultTabsEnabled: boolean; legacySettingsKey?: string }): HostPrefsApi`
- `createLocalStorageLastActiveApi(storageKey: string): Pick<ProjectSessionHostApi, "getLastActiveProject" | "setLastActiveProject">`（全部 `localStorage` 访问包裹 `try/catch`）
- `restoreProjectsViaRpc(client: RpcClient, options?: { fallbackOnInfoError?: boolean; timeoutMs?: number }): Promise<RestoredProject[]>`（内部包装 `createTypedRpcClient`，`lastOpened` 优先取 `info.lastOpened ?? entry.lastOpened ?? PLACEHOLDER_LAST_OPENED`，超时定时在 `finally` 清理，供 `web` 与 `browser` 复用）

#### ESLint 补齐（注意 ESLint 9 flat config 规则覆盖语义）
- `eslint.config.js` 将 `packages/browser/src/**/*.{ts,tsx}` 并入既有的 prod/test 壳规则块（同时保留 `/node` 与 `cordis` 禁令并启用 `@/*` 深度导入禁令）。
- `packages/desktop/electron/**` 新增禁止导入 `@spherse/app` / `@spherse/app/*` 时，必须与既有 `["cordis", "cordis/*"]` 禁令合并声明（区分 prod 与 `*.test.ts`），防止 flat config 后块覆盖掉 `cordis` 规则。

---

## 3. PR2 设计：下线 `api-adapter.ts` 全量迁至 `TypedRpcClient`

> PR2 在 PR1 合入或独立基线上顺序落地，以下为统一目标形态（设计先对齐，PR2 开始前无需再推翻重议）：

### 3.1 客户端分层
删除 `packages/app/src/lib/rpc/api-adapter.ts`（626 LOC）与 `packages/app/src/lib/api.ts` 中 77 方法的 `ApiClient` / `GlobalApiClient`，拆为两层正交极薄原语：

1. **强类型 RPC 客户端（`packages/app/src/lib/rpc/{typed,errors}.ts` + `packages/app/src/lib/use-connection.ts`）**：
   - `useGlobalRpc()` → 返回 `TypedRpcClient`（直接 `rpc.call("settings.getModels")`、`rpc.call("marketplace.projects")`，参数与返回值类型及运行时 schema 校验 100% 自动源自 `@spherse/contracts` `rpcMethodSchemas`）。
   - `useProjectRpc(projectId)` → 返回轻量 `ProjectRpcClient`（仅 1 个方法：`call(method, params?)` 自动注入 `projectId` 并透传 `TypedRpcClient.call` 的精确类型推导），零手写方法名清单，未来新增 RPC 方法零前端胶水代码。
   - 统一错误辅助：`isRpcError(err, code)` / `getRpcErrorDataCode(err)` 直接消费 `RpcCallError`（`code: RpcErrorCode` + `data.code`），不再把 RPC 错误伪装成 HTTP `ApiError.status`；`ResourceError` 仅用于 3 个 HTTP 资源面接口。
2. **极薄资源面客户端（`packages/app/src/lib/rpc/resource-client.ts`，~100 LOC）**：
   - 仅保留物理上无法走纯 JSON RPC 的 4 个能力：`getPreviewUrl(filePath, version?)`、`downloadFile(filePath)`、`uploadFile(dirPath, file)`、`uploadAttachedImage(blob, meta?)`。
   - `useResourceClient(projectId)` 提供给需要预览/上传/下载的少量组件。

### 3.2 消除 9 处 `catching()` 与语义缺陷
- 删除全部 9 处 `catching()` 静默吞错：
  - `content.list` / `content.fileTree` / `settings.getAiAccess` / `settings.getWelcomePage` / `settings.getSidePanel` / `settings.getTheme` / `agents.getMcp` / `agents.getTheme`：允许真实网络/鉴权/校验错误向上冒泡给 TanStack Query 或组件 error state；对业务合法的「文件/配置不存在」（`RpcErrorCode.AppNotFound`）在对应调用方显式处理。
  - 消除 `getContent`（吞错）与 `readContent`（抛错）双胞胎，统一使用 `content.read`；`ContentView` / `useContentEditor` 对 `FILE_NOT_FOUND` 显式判空。
  - 消除 `getSessionMessagesPage` 无 `limit` 时强转 `sessions.messages` 返回值的类型谎言，明确区分 `sessions.messages` 与 `sessions.messagesPage`。
  - 顺带清理 `contracts` 中重复的 `sendMessageOkResponse`（与 `okResponse` 完全一致）。

---

## 4. 风险与验证计划

### PR1 风险与缓解
1. **Web 端连接恢复与候选连接探活改走 WS RPC**：
   - 风险：旧单测全 mock `fetch("/api/projects")`；Fastify `onRequest` 拒绝错误 token 返回 HTTP `401`（浏览器触发 `CloseEvent 1006` 而非 `1008`/`4401`），若走默认 `maxRetries: 10` 会挂满 10s。
   - 缓解：`createEphemeralRpcClient` 显式配置 `maxRetries: 0` 使候选桥遇 `1006` 首帧即 fail-fast reject，并在 `finally` 清理超时定时器与 `dispose()`；已保存连接的启动恢复保持复用共享 WS 连接（遇旧 token 被吊销时按 10s 超时回落连接页，不为此放宽未鉴权 WS upgrade 边界）；补全 `shared.test.ts`（真实 `MockWebSocket`）、`shell-utils.test.ts`、`packages/web` 与 `MobileConnectPage` 单测，并补 server 端 `attachments.delete` 与 `images.export` 真实组合根写门面契约测试（遵循 AGENTS.md 跨层接缝契约红线）。
2. **`ProjectHostApi` 拆分触及 `app-store.ts` 与测试夹具**：
   - 缓解：`packages/app/src/test/host-bridge.ts` 的 `createMockHostBridge` 提供默认 `ProjectSessionHostApi`，保持 `setLastActiveProject(projectId: string)` 与 Desktop IPC 一致，全量 `npm run typecheck` + `npm test` 钉住每一处调用与 mock。
3. **文档与单源计数检查（`npm run check:docs`）**：
   - `rpcMethodSchemas` 从 91 变为 92（基座 85、server 2、browser 5），同步更新 `docs/official/architecture/server.md`、`frontend.md`、`desktop.md`、`ui-sdk.md`、`docs/dev/backlog.md` 并跑 `npm run verify`。

### 验证命令
- 全仓：`npm run verify`（含 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、`turbo build/typecheck/test`、`check:i18n`）
- 按影响面选跑 E2E：Desktop `rpc.spec.ts` / `iframe-sandbox-security.spec.ts` 与 Browser `browser-runtime.spec.ts`（如环境具备）。
