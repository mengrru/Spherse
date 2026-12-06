# Design: Browser Surface 文件上传修复

- 日期：2026-12-07
- 状态：已审阅（1C/3I/4M/4m 全部处理，见文末记录）
- 关联：`docs/dev/features/2026-09-27-file-dnd-upload/design.md`、`docs/dev/features/2026-10-02-ui-sdk-upload/design.md`、`docs/dev/infra/2026-11-22-browser-resource-plane/design.md`

## 1. 背景与问题

browser surface（`@spherse/browser`，SharedWorker + OPFS/IDB，无本地 Fastify HTTP server）下，通用文件上传链路完全不可用：

1. **Feature Gate 关闭**：`packages/app/src/lib/feature-registry.ts` 将 `"file-upload"` 限定为 `SERVER_BACKED`（仅 `desktop` / `web`），导致：
   - `UserFilePanel` 的 `FileTree` 关闭 `uploadsEnabled`（右键菜单「上传文件」、隐藏 `<input type="file">` 与拖拽上传 handler 全部失效）；
   - UI SDK `spherse.uploadFile` 直接返回 `{ ok: false, data: { error: "not_supported" } }`。
2. **Renderer 仅走 HTTP multipart**：`packages/app/src/lib/rpc/api-adapter.ts` 的 `uploadFile` 未像同文件的 `uploadAttachedImage` 那样按 `isLocalRuntimeBaseUrl(baseUrl)` 分流，直接向静态站点发起 `POST /api/projects/:id/upload/*`；Service Worker 仅拦截 `/preview/*`，请求穿透失败。
3. **SharedWorker 无通用上传方法**：`packages/browser/src/worker/methods/` 仅有面向 `.spherse/attachments/` 的 `attachments.upload`（5MB 图片），无通用项目文件上传 RPC 与契约。

同时，在排查 Chat 图片附件链路时发现两处既有 minor 不一致（一并修复）：

- `api-adapter.ts` 的 `uploadAttachedImage` / `deleteAttachment` 在本地模式下裸调 `rpcClient.call` 而非 `call(...)`（`rpc()`），异常抛出 `RpcCallError` 而非 `ApiError`；
- `attachments-group.ts` 对媒体类型与大小校验抛 `new RpcAppError(400, ...)`（HTTP 状态码），应使用 `RpcErrorCode.InvalidParams`（`-32602`）。

## 2. 已确认的产品与范围决策

1. **修复范围**：覆盖 **File Tree 右键菜单上传 + File Tree 拖拽上传 + UI SDK `spherse.uploadFile`**，并顺带修复上述两处 Chat 附件 minor 问题。
2. **不包含**：
   - Skill Panel 本地 `.zip` 安装（`skill-local-install` 保持 `DESKTOP_ONLY`）；
   - `file-download`（保持 `SERVER_BACKED`，后续单独立项）；
   - 文件夹递归拖入与空文件树上传按钮（按既有 backlog 独立规划）。
3. **Browser 单文件上限**：**20MB**（`20 * 1024 * 1024`），区别于 server 的 100MB（降低浏览端 Worker 内存峰值与 OPFS 配额压力）。
4. **冲突与目录语义**：与 server 完全对齐——目标目录须存在且为目录、大小写不敏感自动重命名 `name (1).ext`、显式拒绝 `.spherse` 子树（含大小写变体 `.Spherse`）、写后经 `OpfsFsPort` 自动派发 `fs/changed` 联动多标签页与 UI SDK `file:update`。

## 3. 架构方案

采用 **Browser 专属项目级 RPC (`content.upload`) + `@spherse/core` `ProjectService` 共享上传门面**，延续 `attachments.upload` 已验证的 `MessagePort` 结构化克隆传输与 `browser-resource-plane` D-R5「SW 只读 OPFS，SharedWorker 为唯一写属主」不变量。

```mermaid
flowchart LR
  FileTree["FileTree (右键选文件 / DnD)"] --> ApiClient["ApiClient.uploadFile"]
  UiSdk["UI SDK spherse.uploadFile"] --> ApiClient
  ApiClient -->|"isLocalRuntimeBaseUrl (browser)"| WorkerRpc["SharedWorker RPC: content.upload\n(MessagePort structured clone Blob/File\n20MB cap + QuotaExceededError)"]
  ApiClient -->|"HTTP (desktop / web)"| ServerRoute["Fastify POST /upload/*\n(multipart 100MB cap)"]
  WorkerRpc --> CoreUpload["ProjectService.assertUploadDir + uploadFile\n(toProjectRelativePath + .spherse guard + policy +\nmutex + stat/readdir + dedupeFileName + writeBinaryFile)"]
  ServerRoute --> CoreUpload
  CoreUpload --> Opfs["OpfsFsPort (browser)\nemit fs/changed -> busFsWatchChannel"]
  CoreUpload --> NodeFs["NodeFsPort (server)"]
```

### 3.1 `@spherse/core`：共享上传门面 + `OpfsFsPort` 加固

1. **内部纯工具**（新增 `packages/core/src/services/project/upload.ts`，**不从 `@spherse/core` 根入口导出**，遵守「只导出外部消费符号」红线）：
   - `dedupeFileName(existing: ReadonlySet<string>, filename: string): string`：大小写不敏感查重，`name (1).ext` / 无扩展名与 dotfile `README (1)` / `.env (1)`。
   - `sanitizeUploadFilename(filename: string): string`：`basename(filename.trim()).trim()`，拒绝空串、`.`、`..` 或匹配 `/[/\\:\x00-\x1f]/`（含 NUL 与 ASCII 控制字符）的文件名，抛 `ValidationError("Invalid file name")`。
     - 说明：统一使用 POSIX `basename` 替代 Node `path.basename`，在 Windows 上带反斜杠路径（如 `C:\fakepath\a.txt`）将被 `/[/\\:\x00-\x1f]/` 拒绝而非静默剥离，保证全平台语义一致。
   - `assertUploadTargetPath(relDir: string): void`：若 `relDir` 首段小写等于 `.spherse`（`PROJECT_META_DIR`），抛出 `AccessDeniedError`——封死 `SRV_READ`/`SRV_WRITE` 放行的 `.spherse/attachments`、`.spherse/skills`、`.spherse/agents/*/skills` 旁路以及大小写不敏感文件系统上的 `.Spherse` 绕过。
2. **`ProjectService` 新增两个写门面方法**（`packages/core/src/services/project/project-service.ts`）：
   - `assertUploadDir(dirPath: string): Promise<string>`：供 server（流式读取 multipart 前）与 browser（`arrayBuffer()` 读取前）快速预检——依次执行 `toProjectRelativePath` → `assertUploadTargetPath` → `serverAccessPolicy.assertRead` → `fsPort.stat(relDir)`（不存在抛 `NotFoundError("Target directory not found")`，非目录抛 `ValidationError("Target is not a directory")`），返回规范形 `relDir`。
   - `uploadFile(dirPath: string, filename: string, data: Uint8Array): Promise<{ path: string; bytes: number; renamed: boolean }>`：
     1. `relDir = this.toRel(dirPath)` → `assertUploadTargetPath(relDir)` → `this.policy().assertRead(relDir)`；
     2. `safeName = sanitizeUploadFilename(filename)`；
     3. 在 `this.fileWriteMutex.run(\`\0upload-dir:\${relDir}\`, async () => ...)` 内串行执行目录状态检查、去重与落盘（NUL 前缀锁 key 不可能与任何合法相对路径冲突；外层目录锁 → 内层 `writeBinaryFile` 文件锁，顺序固定无死锁）：
        - `dirStat = await this.fsPort.stat(relDir)`（不存在抛 `NotFoundError`，非目录抛 `ValidationError`——放在锁内消除 stat/readdir 间 TOCTOU）；
        - `entries = await this.fsPort.readdir(relDir)`（若目录被并发删除，`isMissingFileError` → `NotFoundError`）；
        - `finalName = dedupeFileName(new Set(entries.map((e) => e.name)), safeName)`；
        - `relPath = relDir ? \`\${relDir}/\${finalName}\` : finalName`；
        - `await this.writeBinaryFile(relPath, data)`（自带 `serverAccessPolicy.assertWrite` + per-file 锁 + `fsPort.writeBinaryFile`，OPFS 下自动触发 `fs/changed`）；
        - 返回 `{ path: relPath, bytes: data.byteLength, renamed: finalName !== safeName }`。
   - `@spherse/core/src/index.ts` **零新增导出**，现有 `exports.test.ts` 快照保持不变。
3. **加固 `OpfsFsPort.writeBinaryInternal`**（`packages/core/src/store/opfs-fs-port.ts`）：
   - `writeBinaryFile` 无条件先查 `existed = await this.pathExists(segments)`（不再仅在 `watchers.size > 0` 时检查）；
   - `writeBinaryInternal` 当 `data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength` 时直接写入 `data as Uint8Array<ArrayBuffer>`（零多余拷贝），否则拷贝一份 `new Uint8Array(data)`；
   - `writable.write` / `writable.close` 异常时 `await writable.abort().catch(() => {})`，且若 `!existed`（本次新建的 0 字节文件句柄）则 `removeEntry` 清理孤儿 0 字节文件后再重抛原异常，避免配额满失败后留下幽灵空文件干扰后续重试重命名。

### 3.2 `@spherse/contracts`：错误码与 RPC 契约

1. `packages/contracts/src/upload.ts` 新增错误码常量（仿 `CONTENT_ERROR_CODES`）：
   ```ts
   export const UPLOAD_ERROR_CODES = {
     FILE_TOO_LARGE: "file_too_large",
   } as const;
   ```
   经 `packages/contracts/src/index.ts` 导出。
2. `packages/contracts/src/rpc-methods.ts` 新增 browser-only 方法 `"content.upload"`：
   ```ts
   "content.upload": {
     params: Type.Object({
       projectId: Type.String(),
       dirPath: Type.Optional(Type.String()),
       file: Type.Unknown(),
       filename: Type.Optional(Type.String()),
     }),
     result: schemas.uploadResponse,
   },
   ```
   归入 `content.*` 命名空间（与 server-only `skills.install` 在 `skills.*` 中的先例一致），仅挂于 browser 宿主。

### 3.3 `@spherse/rpc`：契约图与结果样本同步

- `packages/rpc/src/__tests__/method-schema-map.test.ts`：`BROWSER_ONLY` 加入 `"content.upload"`，分区从 `78 / 1 / 4`（共 83）更新为 `78 / 1 / 5`（共 84）。
- `packages/rpc/src/__tests__/method-result-samples.ts`：补齐 `"content.upload"` 正向结果样本（未重命名与重命名各一条）。

### 3.4 `@spherse/browser`：Worker RPC 方法组

1. 新增 `packages/browser/src/worker/methods/content-upload-group.ts`：
   - 组名 `"rpc-content-upload"`，`inject: ["project"]`，方法 `"content.upload"`，`params` schema 与 `rpcMethodSchemas["content.upload"].params` 完全一致。
   - 常量 `MAX_BROWSER_UPLOAD_BYTES = 20 * 1024 * 1024`。
   - 校验与落盘顺序：
     1. `!(params.file instanceof Blob)` → `throw new RpcAppError(RpcErrorCode.InvalidParams, "Invalid params for content.upload: file must be a Blob")`；
     2. 预检 `params.file.size > MAX_BROWSER_UPLOAD_BYTES`（在 `arrayBuffer()` 前快速失败）→ `throw new RpcAppError(RpcErrorCode.InvalidParams, "File too large (max 20 MB)", { code: UPLOAD_ERROR_CODES.FILE_TOO_LARGE })`；
     3. 提取 `filename`：若 `typeof params.filename === "string"` 则取之，否则若 `params.file instanceof File` 取 `params.file.name`，否则 `""`；
     4. 预检目录 `await project.assertUploadDir(params.dirPath ?? "")`（在 `arrayBuffer()` 前拒绝 `.spherse` / 不存在目录 / 非目录）；
     5. `const bytes = new Uint8Array(await params.file.arrayBuffer())`；二次校验 `bytes.byteLength > MAX_BROWSER_UPLOAD_BYTES` → 抛同上 `FILE_TOO_LARGE` 错误；
     6. 调用 `await project.uploadFile(params.dirPath ?? "", rawFilename, bytes)`；捕获 `(err as { name?: unknown })?.name === "QuotaExceededError"`（跨 realm 兼容）→ `throw new RpcAppError(RpcErrorCode.AppInvalidState, "Browser storage quota exceeded")`；其余 core 语义错误由 `RpcDispatcher` 自动映射（100 / 101 / -32602）；
     7. 返回 `parseContract(schemas.uploadResponse, result)`。
2. `packages/browser/src/worker/methods/attachments-group.ts`（minor 修复）：
   - 将全部魔数（`-32602`、`400`、`101`）统一替换为 `RpcErrorCode.InvalidParams` 与 `RpcErrorCode.AppAccessDenied`。
3. `packages/browser/src/worker/methods/index.ts` 与 `packages/browser/src/worker/rpc-app.ts`：导出并将 `contentUploadGroup` 注册到 `PROJECT_GROUPS`。

### 3.5 `@spherse/server`：复用共享上传门面

- `packages/server/src/errors.ts`：`badRequest(message: string, code?: string)` 支持可选 `code`（与 `notFound(message, code?)` 对称）。
- `packages/server/src/routes/upload.ts`：
  - 保留 `MAX_UPLOAD_BYTES = 100 * 1024 * 1024`；
  - multipart 读取前调用 `await project.assertUploadDir(dirPath)`（经 `mapUploadError` 将 `AccessDeniedError`→`forbidden("Access denied")`、`NotFoundError`→`notFound(err.message)`、`ValidationError`→`badRequest(err.message)`），保持流式读取前快速拒绝与 `os-dir\nested` 经 `NodeFsPort` 折叠为 OS 路径的契约；
  - 超 100MB 抛 `badRequest("File too large", UPLOAD_ERROR_CODES.FILE_TOO_LARGE)`；
  - 落盘委派 `await project.uploadFile(dirPath, filename, fileBuffer)`（同样经 `mapUploadError` 映射）；
  - `dedupeFileName` 单测迁移至 `packages/core/src/__tests__/services/project/upload.test.ts`，移除 `routes/upload.ts` 中多余的本地实现与导出。

### 3.6 `@spherse/app`：Feature Gate、Adapter 与 UI SDK

1. `packages/app/src/lib/feature-registry.ts`：
   - `"file-upload": { surfaces: ALL_SURFACES }`（从 `SERVER_BACKED` 放开至三端）。
2. `packages/app/src/lib/rpc/api-adapter.ts`：
   - `toApiError(err)`：当 `err instanceof RpcCallError` 且 `err.data` 含字符串 `code` 时透传给 `new ApiError(err.message, status, code)`（同步修复 `content.read` 的 `CONTENT_ERROR_CODES.FILE_NOT_FOUND` 透传，并支撑 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE`）；
   - `uploadFile(dirPath, file)`：
     - `isLocalRuntimeBaseUrl(baseUrl)` 分支走 `call("content.upload", { projectId, ...(dirPath ? { dirPath } : {}), file, filename: file.name }, schemas.uploadResponse)`；
     - HTTP 分支保持现有 `FormData` POST，并在非 2xx 错误时同步透传 `body?.code` 至 `ApiError`；
   - `uploadAttachedImage` / `deleteAttachment`（minor 修复）：本地运行时分支改为走 `call(...)`（`rpc()`，`deleteAttachment` 传入 `schemas.okResponse`），保证错误统一为 `ApiError` 且响应过 contract 校验。
3. `packages/app/src/ui-sdk/handlers/upload-file.ts`：
   - 保持 100MB 快速预检及所有现有校验；
   - `catch (err)` 分支识别 `err instanceof ApiError && err.code === UPLOAD_ERROR_CODES.FILE_TOO_LARGE`，返回 `fail("file_too_large")`，无需访问 `bridge.surface`。

## 4. 风险与边界

| 风险 | 应对 |
|---|---|
| `dirPath` 含 `\`、`..` 或 `.spherse` / `.Spherse` 子树绕过 | `ProjectService.assertUploadDir` / `uploadFile` 强制 `toProjectRelativePath` + 大小写不敏感首段 `.spherse` 拒绝 + `serverAccessPolicy` |
| 并发上传同名文件至同一目录 | `ProjectService.uploadFile` 在 `\0upload-dir:${relDir}` 互斥锁内串行 `stat` → `readdir` → `dedupeFileName` → `writeBinaryFile` |
| Browser 大文件内存/配额压力与失败残留 | 20MB 强上限（`arrayBuffer()` 前预检）+ `OpfsFsPort.writeBinaryInternal` 零多余拷贝、失败 `abort()` 并删除新建的 0 字节孤儿文件 + `QuotaExceededError` 清晰报错 |
| UI SDK 与 browser 20MB 上限语义脱节 | `content.upload` 携带 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE`，经 `toApiError` 透传到 `ApiError.code`，UI SDK handler 精准映回 `file_too_large` |
| 符号链接边界（Node 侧） | `toProjectRelativePath` 为纯词法校验，`NodeFsPort` 不做 realpath 检查，与既有 `ProjectService` 写门面一致（见 `architecture/security.md` 已知边界） |
| 非预览二进制文件上传后无法在 browser 下载 | `file-download` 按用户确认暂不纳入本次；上传、树展示、元数据读取、删除与重命名均正常 |

## 5. 测试、文档同步与验证计划

1. **`packages/core`**：
   - 新增 `packages/core/src/__tests__/services/project/upload.test.ts`：`dedupeFileName`、`sanitizeUploadFilename`（含空白、NUL/控制字符、路径分隔符）与真 `ProjectService.uploadFile` 契约测试（根/子目录、同名与大小写不敏感去重、并发同名无覆盖、`.spherse` 及 `.Spherse/skills` / `.spherse/attachments` 拒绝、不存在目录、目标为文件）；
   - `OpfsFsPort` 测试验证 `writeBinaryFile` 零拷贝、异常 `abort()` 与新建文件失败不留 0 字节孤儿。
2. **`packages/contracts` & `packages/rpc`**：
   - `method-schema-map.test.ts`（`78 / 1 / 5`，共 84）与 `method-result-samples.ts`。
3. **`packages/server`**：
   - `rpc-method-map.test.ts`：`BROWSER_ONLY` 加入 `"content.upload"`；
   - `upload.test.ts`：保持全部现有场景通过，新增 `.spherse/attachments` / `.spherse/skills` / `.Spherse` 拒绝用例，并补充经真实 `setErrorHandler`（`createMultiProjectServer` 或同等 handler）验证 `{ error, code: "file_too_large" }` 线缆响应的用例。
4. **`packages/browser`**：
   - `host-groups.node.test.ts`：新增 `rpc-content-upload` 挂真 core 项目的契约测试（上传根/子目录、重命名、非 Blob、>20MB 拒绝且带 `file_too_large`、非法文件名、不存在目录、目标非目录、`.spherse` 及 `.spherse/attachments` 拒绝、未知 projectId、`QuotaExceededError` 映射）；同步更新 `rpc-attachments` 错误码为 `-32602` 与浏览器专属方法清单（5 个）；
   - `worker-rpc.browser.test.ts`：真实 Chromium + OPFS + `BrowserRpcApp` 上传集成测试（落盘、回读、`fs-watch` bus 跨端口事件、>20MB 拒绝），同步项目方法计数（`63 → 64`）与全集计数（`78 + 4 → 78 + 5`）；
   - `packages/browser/e2e/browser-runtime.spec.ts`：端到端验证 browser 壳内文件树右键上传（文本 + 图片）、树即时刷新、预览读取及 UI SDK `spherse.uploadFile`。
5. **`packages/app`**：
   - `feature-registry.test.ts`：`BROWSER_ENABLED` 加入 `"file-upload"`；
   - `features/user-file-panel/UserFilePanel.test.tsx`：更新 browser 端断言 `uploadsEnabled` 为 `true`；
   - `api-adapter.test.ts`：新增本地运行时 `uploadFile` / `uploadAttachedImage` / `deleteAttachment` 走 RPC 及 `toApiError` 透传 `CONTENT_ERROR_CODES.FILE_NOT_FOUND` 与 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE` 的回归用例；
   - `ui-sdk/handlers/upload-file.test.ts`：更新 browser 端用例为上传成功 + 新增 `ApiError(400, "file_too_large")` 映回 `file_too_large` 用例。
6. **文档同步**：
   - `docs/official/architecture/server.md`、`docs/official/architecture/frontend.md`、`docs/official/architecture/ui-sdk.md`、`docs/official/project-structure.md`；
   - `packages/rpc/README.md`、`packages/server/README.md`、`packages/app/README.md`、`packages/presets/skills/spherse-use-ui-sdk/SKILL.md`。
7. **验证命令**：`npm run verify` + `npm run test:e2e --workspace=@spherse/browser` + desktop 受影响 E2E（`file-tree.spec.ts`）。

## 6. Review 处理记录（2026-12-07）

- **C1**：`serverAccessPolicy` 放行 `.spherse/attachments` / `.spherse/skills` 且对 `.Spherse` 大小写敏感 → 在 `ProjectService.assertUploadDir` / `uploadFile` 增加大小写不敏感首段 `.spherse` 显式拒绝。✅
- **I1**：server 预检必须覆盖 `.spherse` / policy 并转 `HttpError`，且补真实 `setErrorHandler` 校验 `{ error, code: "file_too_large" }` 线缆格式 → 预检统一调 `project.assertUploadDir` + `mapUploadError`，并在测试计划补线缆用例。✅
- **I2**：OPFS 新建文件 `write()` 抛 `QuotaExceededError` 会残留 0 字节孤儿文件 → `writeBinaryFile` 始终先检 `existed`，`writeBinaryInternal` 异常 `abort()` 后若 `!existed` 删除新建叶文件。✅
- **I3**：补全 4 处既有测试更新项（`server/rpc-method-map.test.ts`、`app/UserFilePanel.test.tsx`、`browser/worker-rpc.browser.test.ts:606`、`browser/host-groups.node.test.ts:295-301`）。✅
- **M1**：遵守 `@spherse/core` 导出红线，零新增根入口导出，`dedupeFileName` 单测迁至 core。✅
- **M2**：`ProjectService.uploadFile` 将 `stat` 移入互斥锁内消除 TOCTOU，锁 key 改用 NUL 前缀 `\0upload-dir:${relDir}` 防碰撞。✅
- **M3**：`sanitizeUploadFilename` 改为 `basename(filename.trim()).trim()` 并拒绝控制字符 `/[/\\:\x00-\x1f]/`，注明 Windows 跨平台一致行为。✅
- **M4**：补全文档同步清单（含 `spherse-use-ui-sdk/SKILL.md`、`packages/rpc/README.md`、`packages/app/README.md`、`project-structure.md`）。✅
- **m1-m4**：`QuotaExceededError` 改用跨 realm `.name` 判定；`attachments-group.ts` 全量替换魔数为 `RpcErrorCode.*`、`deleteAttachment` 过 `schemas.okResponse`；`api-adapter.test.ts` 补 `FILE_NOT_FOUND` 与 `FILE_TOO_LARGE` 透传回归；§4 补充符号链接词法边界说明。✅
