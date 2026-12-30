# 文件浏览器视频播放支持（含 WebM 与三端流式 Range）

## 背景

用户在文件浏览器中打开视频文件（如 `.webm`、`.mp4`、`.mov` 等）时，虽然底层 `@spherse/sdk/preview`、Fastify `/preview/*` 路由以及 Browser 端 Service Worker + OPFS 预览网关早已支持视频 MIME 与 `206 Partial Content`，但前端 `content-browser` 仅识别 Markdown / HTML / 图片三类可预览文件，导致所有视频均被 `content.read` 判为 `binary: true` 并落入 `UnsupportedFileCard`。

此外，调研暴露了两个在大视频场景下会触发内存峰值或超时的隐藏问题：
1. `useContentFile` 与 Markdown 内链探测 `ContentView.handleLinkClick` 均调用 `content.read`，后者通过 `fsPort.readBinaryFile` 将整文件读入内存再抽样判定二进制；
2. Browser 端 `servePreviewResource` 收到 `<video>` 默认的开放式 `Range: bytes=0-` 请求时，会一次性 `file.slice(start, fileSize).arrayBuffer()` 读取整文件并在 Worker → Window → SW 之间传递，易 OOM 或触发 15s 超时；非 Range `200` 响应未携带 `Content-Length`，且两端均未针对 `HEAD` 做零数据读取优化。

---

## 目标与范围

- **支持格式**：前端视频识别统一以 `@spherse/sdk/preview` 的 `PREVIEW_CONTENT_TYPES` 为单一权威来源，覆盖全部 7 种视频扩展名：`.mp4`、`.m4v`、`.webm`、`.mov`、`.ogv`、`.avi`、`.mkv`。
- **全入口覆盖**：主内容区 `ContentBrowser`、分屏只读 `ReadOnlyContentBrowser`、浮窗 `FloatingContentBrowserContainer` 与聊天快捷链接面板 `QuickLinkPanel` 统一支持播放。
- **三端流式播放**：Desktop / Web 经 Scoped Preview Ticket + Fastify `206` 流式响应；Browser 经主站 SW + 唯一 OPFS Worker 网关按块返回 `206`。
- **解码降级与清理**：不支持的编码/容器或加载失败时平滑切换为友好提示卡（三语 i18n），支持重试、下载（三端均可用）与外部应用打开（Desktop）；切换/刷新/卸载时立即暂停并释放媒体资源。
- **明确不做**：不改动文件树与标签栏的通用 `FileIcon`；本次不含音频播放（留作后续独立需求）。

---

## 设计

### 1. 单一权威扩展名识别（`@spherse/sdk/preview` + `file-kind.ts`）

- `packages/app/src/features/content-browser/file-kind.ts` 复用 `@spherse/sdk/preview` 的 `PREVIEW_CONTENT_TYPES`、`resolvePreviewExtension`、`isPreviewHtmlExtension`：
  - `FileKind` 新增 `isVideo: boolean`；
  - `isHtml` 判定为 `previewExt !== null && isPreviewHtmlExtension(previewExt)`；
  - `isImage` 判定为 `previewExt !== null && PREVIEW_CONTENT_TYPES[previewExt].startsWith("image/")`（与原 7 种图片集合完全一致）；
  - `isVideo` 判定为 `previewExt !== null && PREVIEW_CONTENT_TYPES[previewExt].startsWith("video/")`（7 种视频扩展名）；
  - `isMarkdown` 先经 `filePath.replace(/\\/g, "/")` 取文件名，基于最后 `.` 位置（`dotIdx > 0`）匹配 `md` / `markdown`，并保留 `normalized.endsWith(".agents.md")` 规则，防止无后缀文件名（`"mp4"`）、首字符点文件（`".webm"`）以及带点目录（`"dir.md\\readme"`）误判。

### 2. 轻量元数据探测，避免整文件读入内存（`@spherse/rpc` + `useContentFile.ts` + `ContentView.tsx`）

- **`packages/rpc/src/methods/content-group.ts`**：
  - `content.stat` 在文件不存在时附带 `{ code: CONTENT_ERROR_CODES.FILE_NOT_FOUND }`（与 `content.read` 一致，兼容现有 `toMatchObject` 测试）。
- **`packages/app/src/features/content-browser/hooks/useContentFile.ts`**：
  - 对 `isVideo || isImage` 媒体文件，`queryFn` 改调 `rpc.call("content.stat", { path: filePath })`，不读文件内容；
  - 若 `stat.isDirectory` 为 `true`，抛出 `RpcCallError("Path is a directory", RpcErrorCode.AppInvalidState)`，复用既有错误文案映射；
  - `retry` 排除确定性错误：`!(err instanceof ContentNotFoundError) && !isRpcError(err, RpcErrorCode.AppInvalidState, RpcErrorCode.AppAccessDenied)`；
  - 成功返回 `{ path: filePath, content: "", binary: true }`，完整保留 `notFound` 精准识别、权限校验、`fs-watch` 触发 `dataUpdatedAt` → `refreshKey` 刷新链。
- **`packages/app/src/features/content-browser/ContentView.tsx`（`handleLinkClick`）**：
  - Markdown 内部链接存在性校验同步由 `content.read` 改用 `content.stat`（并在 `stat.isDirectory` 时提示读取失败），防止点击指向大视频/图片的相对链接时整文件读入内存。

### 3. 三端 Preview 协议加固（`sdk` / `server` / `browser`）

- **`packages/sdk/src/preview.ts`**：
  - `buildPreviewAssetHeaders(ext, etag, range?, contentLength?)`：保留现有 2 参 / 3 参向后兼容；当无 `range` 且 `contentLength !== undefined && Number.isSafeInteger(contentLength) && contentLength >= 0` 时写入 `Content-Length: String(contentLength)`（正确覆盖 0 字节文件）。
- **`packages/server/src/routes/preview.ts`**：
  - 非 Range `200` 资产响应调用 `buildPreviewAssetHeaders(ext, etag, undefined, stat.size)` 补齐 `Content-Length`；
  - `req.method === "HEAD"` 跳过 `fs.readFile` / `createReadStream`，直接返回对应状态码（`200`/`206`）与完整响应头（含显式 `Content-Length`）；
  - 维持既有 `206` 流式 `createReadStream(absolutePath, { start, end })` 与越界 Range 回退 `200` 的契约不变。
- **`packages/browser/src/sandbox/opfs-preview.ts`、`sw/preview-channel.ts`、`sw/index.ts`、`sw/sandbox-sw.ts`、`sandbox/host-sandbox.ts`**：
  - **开放/超大 Range 分块上限**：`opfs-preview.ts` 定义 `OPFS_PREVIEW_MAX_RANGE_BYTES = 4 * 1024 * 1024`（支持 `ReadOpfsPreviewOptions.maxRangeBytes` 覆写并校验正安全整数）。当收到有效 `range` 时，将 `end` 裁剪至 `Math.min(range.end, range.start + maxRangeBytes - 1)`，返回标准 `206 Partial Content` 与 `Content-Range: bytes start-cappedEnd/totalSize`；
  - **无 Range `200` 响应**：写入 `Content-Length: String(slice.size)`；
  - **`HEAD` 请求零字节读取与方法校验**：
    - `sw/index.ts` 与 `sw/sandbox-sw.ts` 仅接受 `GET` / `HEAD`（其余方法返回 `405`），并在 `request.method === "HEAD"` 时传递 `head: true`；`host-sandbox.ts` 仅在 `req.head === true` 时透传 `head: true`（保持非 HEAD 单测选项对象兼容）；
    - `servePreviewResource` 严格分离分支顺序：
      1. `isPreviewSdkRequest`：`head: true` 时返回 `buildPreviewSdkHeaders()` + 空 `ArrayBuffer(0)`；
      2. `!slice` → `404`；`tooLarge` → `413`；`notModified` → `304`；
      3. `options.head === true`：按 `isHtml`（`200` + `buildPreviewHtmlHeaders`）、`activeRange !== null`（`206` + `buildPreviewAssetHeaders(..., range)`）、其余资产（`200` + `buildPreviewAssetHeaders(..., undefined, slice.size)`）返回空 `ArrayBuffer(0)`；
      4. `!options.head && slice.data === null`：防御性返回 `503`（绝不混入 `304`）；
    - `sw/preview-channel.ts`（含 `unavailableResponse` 错误路径）与 `sw/sandbox-sw.ts` 对 `HEAD` 统一构造 `new Response(null, { status, headers })`。

### 4. 视频播放器组件、降级下载与交互（`packages/app/src/features/content-browser/`）

- **Feature Gate（`packages/app/src/lib/feature-registry.ts`）**：
  - 新增显式规则 `"preview-asset-download": { surfaces: BROWSER_ONLY }`，表达 Browser 端可经同源 SW preview 管道分块下载受允许的预览资产，避免业务组件对 `useFeature("file-download")` 取反隐式分支 surface。
- **分块安全下载工具（`packages/app/src/features/content-browser/preview-download.ts`）**：
  - `downloadPreviewBlob(url: string): Promise<Blob>`：首次发 `Range: bytes=0-`，校验 `res.ok`（避免把 `503`/`404` 错误文本静默存成视频文件）；若返回 `200`（如 0 字节文件）直接 `res.blob()`；若返回 `206` 则解析 `Content-Range: bytes start-end/totalSize` 持续循环续拉后续分块（每片 ≤ 4 MiB，不触发 15s 超时、不饿死 OPFS 单队列、不分配超大连续 `ArrayBuffer`），拼合 `new Blob(chunks, { type })` 后交由 `bridge.saveBlob(fileBasename(filePath), blob)` 保存。
- **新增 `VideoPreview.tsx`**：
  - 接收 `filePath: string`、`refreshKey: number`；内部通过 `useProjectCtx()`、`useResourceClient(projectId)`、`usePreviewTicketStatus(projectId)` 构造 `videoUrl`；
  - `videoUrl` 通过 `useMemo` 锁定在 `[ticketReady, readyEpoch, resources, filePath, refreshKey, retryCount]`（参考 `SandboxedHtmlFrame`），避免 Web 端后台静默轮换 Preview Ticket 打断正在播放的视频；
  - 渲染期状态复位 key 包含 `${projectId}:${filePath}:${refreshKey}:${readyEpoch}`，变化时同步重置 `failed` 与 `retryCount`；
  - 原生 `<video controls playsInline preload="metadata" aria-label={fileBasename(filePath)}>`：
    - 正常播放态容器：`flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-4`，视频 `max-h-full max-w-full rounded-lg object-contain`；纯语义 token，无硬编码色、无 `dark:`；
    - 资源清理：通过 React 19 ref cleanup 回调精确清理即将卸载的 `<video>` 实例（`el.pause(); el.removeAttribute("src"); el.load();`），避免卸载、切文件或重挂载时残留声音或占用流连接；
  - **解码/加载失败降级**：
    - `onError` 触发后切换到友好降级卡片（容器 `overflow-y-auto` 防 `QuickLinkPanel` `35dvh` 与小浮窗裁切，按钮组 `flex-wrap justify-center`）：显示 `VideoOffIcon`、三语标题与说明，以及：
      1. **重试**（递增 `retryCount` 重新加载并获取最新 ticket）；
      2. **下载**（Desktop 走 `bridge.desktopProject.downloadFile`；Web 经 `file-download` 走 `resources.downloadFile` + `bridge.saveBlob`；Browser 经 `preview-asset-download` 走 `downloadPreviewBlob` + `bridge.saveBlob`）；
      3. **用默认应用打开**（`open-file-external` 开启时显示，Desktop 专属）。
- **接入 4 个消费入口与状态联动**：
  - `ContentView.tsx`：新增必填 `isVideo: boolean` prop；`findEnabled` 排除 `isVideo`；`if (isVideo && !loading && !error)` 作为与 `isImage` 同级的早返回分支渲染 `<VideoPreview>`（等待 `content.stat` 完成再渲染，防止 404/403 误闪视频降级卡）；
  - `ContentBody.tsx`：透传 `isVideo: view.isVideo`；`TextSelectionSession` 在 `isEditing || view.isVideo` 时禁用；
  - `useContentViewState.ts`：`findable` 排除 `kind.isVideo`；
  - `index.tsx`（`ContentBrowser`）：`isEditable` 排除 `view.isVideo`；
  - `ReadOnlyContentBrowser.tsx` 经 `useContentViewState` → `<ContentBody view={view}>` 自动透传 `isVideo`；
  - `FloatingContentBrowserContainer.tsx`、`QuickLinkPanel.tsx`：解构并透传 `isVideo`（`FloatingContentBrowserContainer` 首次打开不存在的视频文件时 `content === null && error` 仍自动关窗；已打开后文件被删则保持既有行为展示错误文案并卸载播放器）。

### 5. 三语 i18n（`packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`）

新增 3 个语义 key：
- `content-browser.video.unsupportedTitle`
- `content-browser.video.unsupportedDescription`
- `content-browser.video.retry`

下载与外部打开复用既有 `content-browser.unsupported.{download,openExternally,downloadFailed}`。

---

## 安全边界

- 所有 preview 路径继续强制经 `toProjectRelativePath` + `serverAccessPolicy.assertRead` + `resolvePreviewExtension` 白名单校验，不放宽任意非媒体扩展名；
- Desktop / Web 端继续走 Scoped Preview Ticket，不暴露主 `accessToken` 到 URL query；
- Browser 端 `sw/index.ts` 与 `sw/sandbox-sw.ts` 仅放行 `GET` / `HEAD`，继续维持 `isDocumentLikeRequest` 403 拦截，降级下载经普通 `fetch` + Range 分块完成，不削弱 SW 文档隔离边界；
- 前端统一经 `useFeature` 门控（含新增 `preview-asset-download`），不直接访问 `bridge.surface`。

---

## 测试计划

1. **`packages/sdk`**：`buildPreviewAssetHeaders` 补齐可选 `contentLength`（含 `0` 字节与非法值）单测。
2. **`packages/rpc`**：`content.stat` 缺失文件返回 `CONTENT_ERROR_CODES.FILE_NOT_FOUND` 的契约测试。
3. **`packages/server`**：`preview.test.ts` 验证 `.webm` MIME、`200` 响应携带 `Content-Length`、`206` Range 与 `HEAD`（含 `200`/`206`/`HTML`）保留正确头且零读取流。
4. **`packages/browser`**：`opfs-preview.node.test.ts`、`sw-preview-bridge.node.test.ts`、`host-sandbox.browser.test.ts` 验证开放/超大 Range 分块裁剪、`200` 携带 `Content-Length`、`HEAD` 零字节读取与 `304`/HTML `HEAD` 分离、以及 `host-sandbox` `head: true` 透传。
5. **`packages/app`**：
   - `file-kind.test.ts`：同步 `isVideo` 字段，验证 7 种视频扩展名（含大小写、子路径）、边界文件名（`"mp4"`、`".webm"`、`"dir.md\\readme"`）；
   - `useContentFile.test.tsx`：视频/图片走 `content.stat` 不调用 `content.read`，目录/404/403 映射与确定性错误不重试；
   - `preview-download.test.ts`：`206` 多片循环拉取、`200` 0 字节直出、非 `2xx` 报错、非法 `Content-Range` 防死循环保护；
   - `VideoPreview.test.tsx`：原生 `<video>` 属性（`controls`/`playsInline`/`preload="metadata"`/`aria-label`）、ticket 未就绪门控与静默轮换不重置 `src`、React 19 ref cleanup（`pause`/`removeAttribute("src")`/`load`）、`onError` 降级与重试、跨项目复位、三端下载/外部打开；
   - `ContentView.test.tsx` & `ContentBrowser.test.tsx`：同步 `isVideo` 与 `handleLinkClick` 改走 `content.stat`，覆盖视频禁编辑、禁页内查找、加载错误不误闪播放器。
6. **`packages/i18n`**：`npm run check:i18n` + 单测。
7. **全量验证**：`npm run verify` 与受影响 E2E 用例。
