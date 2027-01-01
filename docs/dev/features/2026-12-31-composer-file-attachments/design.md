# Composer 通用文件附件上传（多附件、拖拽/粘贴与纯附件发送）

日期：2026-12-31
前置 PR：#286（`feat/deepseek-builtin-tools-api-7a2e`，已接入 `web_search` / `image_search` / `fetch_url` / `ocr_document`）

## 1. 背景与目标

当前聊天输入框（`Composer`）仅支持单张图片附件（`accept="image/*"`、压缩后上限 5 MiB），且必须输入文字才能发送、不支持拖拽与粘贴。伴随 PR #286 引入 `ocr_document`（DeepSeek OCR API 单文件上限 **100 MiB**，支持 PDF / Word / PPT / 图片），用户在对话中随手丢一份 PDF、文档、表格、代码或日志提问时，仍需绕道左侧文件树上传到工作区根目录再报路径，且会污染空间目录。

本设计将聊天附件全面升级为**通用附件系统**，同时清偿 `docs/dev/backlog.md` 中的「前端 Composer 多图上传、剪贴板粘贴/拖拽图片与纯图发送」条目：

1. **通用文件上传落盘 `.spherse/attachments/`**：
   - 图片附件（PNG / JPEG / WebP）保持既有前端压缩 + `5 MiB` 上限 + 视觉 `ImageContent` 注入通道；
   - 通用文件附件（PDF / Word / PPT / CSV / JSON / 代码 / 文本 / 其余二进制文件等）原字节上传至 `.spherse/attachments/<ts>-<hex>[.<ext>]`，**保留安全小写扩展名与原始展示文件名**，体积上限对齐 DeepSeek OCR API 与现有工作区上传路由：**100 MiB**（`MAX_FILE_ATTACHMENT_BYTES = 100 * 1024 * 1024`）。
2. **LLM 上下文自动带路径**：
   - `attachmentContextProjector` 在发往 LLM 的 user message 中自动注入路径标注（不污染 JSONL 与前端气泡）：
     - 图片：`[Attached image: .spherse/attachments/...]`（保持既有格式）；
     - 文件：`[Attached file: .spherse/attachments/... (原文件名, 大小)]`，不向模型内联文件二进制，由 Agent 按需调用 `read_file`、`ocr_document`、`image_search` 或 `generate_image` 读取（`.spherse/attachments/**` 已在 `LLM_READ` 白名单内）。
3. **完整 Composer 交互体验**：
   - 单次消息支持**多附件混排**（图片 + 文件，最多 `MAX_ATTACHMENTS_PER_MESSAGE = 10` 个，并发上传度受控）；
   - 支持点击曲别针按钮多选、拖拽文件/图片到 Composer 区域（自动过滤文件夹）、以及在输入框内剪贴板粘贴图片/文件（智能避开富文本表格合成截图）；
   - 支持**纯附件无文字发送**（`content: ""` + 非空 `attachments`），全链路（contracts / core / rpc / history / live / replay / retry / compaction / export / UI）完整兼容；
   - 前端 `AttachmentBar` 与 `MessageAttachments` 分别呈现图片缩略图（含灯箱）与文件芯片（图标 + 原文件名 + 体积 + 按端门控的安全下载）。

## 2. 非目标与安全边界

- **不做**：后端孤儿附件引用扫描 GC（维持既有 `docs/dev/backlog.md` 独立条目）；文件夹递归拖拽上传至附件；Browser 端独立文件下载通道（继续由 `feature-registry` `file-download` 门控跟踪，见 backlog）。
- **预览路由硬加固（防附件 XSS 与 UI SDK 提权）**：
  - `.spherse/attachments/**` 开放存入任意扩展名后，必须在 `@spherse/sdk/preview`、Server `routes/preview.ts` 与 Browser `opfs-preview.ts` 三处共同收紧：对 `categorizePath(canonicalPath) === "attachments"` 的请求，**仅放行安全光栅图片扩展名（`png`/`jpg`/`jpeg`/`webp`）**，其余扩展名（含 `html`/`htm`/`svg`/`js`/`css`）一律返回 `403 File type not allowed`，彻底杜绝经由预览路由或 `render_card(file_path)` 加载不可信附件并注入 `__spherse-sdk.js`。
  - `packages/server/src/routes/download.ts` 补齐 `X-Content-Type-Options: nosniff` 响应头。
- **图片处理器硬加固（防伪造 `type: "image"` 引发 100 MiB Base64 OOM）**：
  - `ImageAttachmentProcessor.preprocess` 必须在 `readBinaryFile` 前经 `fsPort.stat(rel)` 校验 `0 < size <= MAX_ATTACHMENT_BYTES`（5 MiB），读出后复核 `byteLength <= MAX_ATTACHMENT_BYTES` 并校验 `sniffImageMime(buf)` 属于 `png`/`jpeg`/`webp`，否则抛 `ValidationError`。

---

## 3. 契约与限额设计（`@spherse/contracts`）

修改 `packages/contracts/src/attachments.ts`、`packages/contracts/src/index.ts`、`packages/contracts/src/rpc-methods.ts`：

1. **常量导出**（与 `@spherse/core` 数值严格一致，加跨包测试钉死防漂移）：
   - `MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024`（图片附件上限，保持兼容）；
   - `MAX_FILE_ATTACHMENT_BYTES = 100 * 1024 * 1024`（Desktop / Web 文件附件上限，对齐 DeepSeek OCR API 100 MiB 与 `server/routes/upload.ts`）；
   - `MAX_BROWSER_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024`（Browser 端文件附件上限，对齐 Browser `content.upload` 的 20 MiB，避免 Worker 内存峰值 OOM 及 `PROJECT_ZIP_LIMITS` 单文件 50 MiB 重导入冲突）；
   - `MAX_ATTACHMENTS_PER_MESSAGE = 10`（单条消息最多附件数）。
2. **`chatAttachment` schema 扩展**（带长度上限防 JSONL/上下文膨胀，向后兼容存量 JSONL）：
   ```ts
   const chatAttachment = Type.Object({
     type: Type.String({ minLength: 1, maxLength: 32 }),
     path: Type.String({ minLength: 1, maxLength: 512 }),
     mimeType: Type.String({ minLength: 1, maxLength: 128 }),
     name: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
     size: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_FILE_ATTACHMENT_BYTES })),
     width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
     height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
   });
   ```
3. **`attachmentUploadResponse` schema 扩展**：
   ```ts
   const attachmentUploadResponse = Type.Object({
     type: Type.Union([Type.Literal("image"), Type.Literal("file")]),
     path: Type.String({ minLength: 1 }),
     mimeType: Type.String({ minLength: 1 }),
     name: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
     width: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
     height: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
     bytes: Type.Integer({ minimum: 1 }),
   });
   ```
4. **RPC 方法 schema**：
   - `"attachments.upload"` `params` 增加可选 `kind: Type.Optional(Type.Union([Type.Literal("image"), Type.Literal("file")]))`（缺省 `"image"` 向后兼容）。
   - `"chat.send"` `params`：`content: Type.String()`、`attachments: Type.Optional(Type.Array(schemas.chatAttachment, { maxItems: MAX_ATTACHMENTS_PER_MESSAGE }))`。
   - 运行时在 `@spherse/rpc` `chatGroup`（`requireAttachment` 之前校验参数：`content.trim().length > 0 || (attachments?.length ?? 0) > 0`，否则抛 `RpcAppError(RpcErrorCode.InvalidParams, "Message content or attachments are required")`）与 `@spherse/core` `TurnRunner.sendMessage`（`beginTurn()` **之前**校验非空及 `attachments.length <= MAX_ATTACHMENTS_PER_MESSAGE`，否则抛 `ValidationError`）双重守卫。

---

## 4. 核心层设计（`@spherse/core`）

### 4.1 写门面 `ProjectService.saveAttachment`（`services/project/attachments.ts` + `project-service.ts`）

- 方法签名向后兼容：
  ```ts
  saveAttachment(
    data: Uint8Array,
    declaredMimeType?: string,
    options?: { readonly kind?: "image" | "file"; readonly filename?: string },
  ): Promise<SavedAttachmentResult>
  ```
- **图片分支（`kind !== "file"`）**：逻辑保持现有完全一致（`0 < bytes <= 5 MiB`、魔数 `png`/`jpeg`/`webp`、声明 MIME 一致校验、`${Date.now()}-${hex8}.${ext}`）。
- **文件分支（`kind === "file"`）**：
  1. 校验 `data.byteLength > 0` 与 `data.byteLength <= MAX_FILE_ATTACHMENT_BYTES`（100 MiB）；
  2. 原始文件名清洗（`sanitizeFileAttachmentName(filename)`）：
     - 取路径末段（同时切 `/` 与 `\`），剥离控制字符与 Unicode BiDi 方向覆盖字符（`\u202A-\u202E`、`\u2066-\u2069`），折叠空白，拒绝 `.`/`..`；为空回退 `"file"`；
     - **先提取安全扩展名**：要求 `dotIdx > 0`（dotfile 如 `.env` 不视作扩展名）且扩展名匹配 `/^[a-z0-9]{1,16}$/i`，转小写；
     - **再按 UTF-16 code unit 截断展示名至 200 字符（按码点迭代，不切裂 emoji 代理对）**并保留 `.ext` 后缀（防超长文件名截断后丢失扩展名导致 `ocr_document` 拒收，同时严格满足契约 `maxLength: 256`）；
  3. 磁盘路径：`${ATTACHMENTS_DIR}/${Date.now()}-${hex8}${ext ? `.${ext}` : ""}`，经 `this.toRel` + `isAttachmentFileRelPath` 后走 `writeBinaryFile` 持锁落盘；
  4. MIME 归一化：去掉 `;...` 参数后用严格正则 `/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/` 校验；不合法或为 `application/octet-stream` 时按扩展名查常见 MIME 表，兜底 `"application/octet-stream"`。

### 4.2 会话附件处理器、Context Projector 与 Compaction

1. **`Attachment` 类型扩展**：新增可选 `name?: string`、`size?: number`。
2. **`ImageAttachmentProcessor` 加固**（`services/session/attachments/image-processor.ts`）：先 `stat` 校验 `0 < size <= MAX_ATTACHMENT_BYTES`，读后复核 `byteLength` 及 `sniffImageMime(buf)` 属于 `png`/`jpeg`/`webp`。
3. **新增 `FileAttachmentProcessor`**（`services/session/attachments/file-processor.ts`）：`type: "file"`，校验 `toProjectRelativePath` + `isAttachmentFileRelPath` + `fsPort.stat(rel)` 存在且为普通文件，返回 `[]`（不内联二进制）。在 `plugins/attachments/index.ts` 注册。
4. **空白/纯附件消息统一规则**：
   - `prepareAttachmentUserMessage`、`stripUserAttachments`、`hydrateUserMessageAttachments`、`attachmentContextProjector` 统一以 `text.trim().length > 0` 判断是否保留文本块（有附件时丢弃空/纯空白 text block，避免 Anthropic/OpenAI 报 400）。
   - `attachmentContextProjector` 格式化每条附件：
     - `type === "file"`：对 `path`/`name` 清理换行/控制字符/BiDi/方括号并截断至 200 字符，按存在字段输出 `[Attached file: ${path} (${safeName}, ${sizeStr})]` / `[Attached file: ${path} (${safeName})]` / `[Attached file: ${path} (${sizeStr})]` / `[Attached file: ${path}]`；
     - 其余：保持 `[Attached image: ${path}]`；
     - 当 `rawContent` 为空数组或空串时，自动生成 `[{ type: "text", text: note }]`。
   - `plugins/compaction/compaction.ts` 的 `generateDigest` 在读取 user message 时，若存在 `_attachments`，补充简明 `[Attached file: ...]` / `[Attached image: ...]` 摘要，防止纯附件轮次压缩为空行。

---

## 5. Server / Browser / Desktop / RPC 适配

1. **`@spherse/rpc`**：`ChatMessageAttachment` 增加 `name?: string; size?: number`；`chat.send` 运行时校验非空；同步 `method-result-samples.ts` 补 `type: "file"` 样本。
2. **`packages/server/src/routes/attachments.ts`**：
   - 校验可选表单字段 `kind`（`"image"` | `"file"`，拒重复/非法值）；捕获文件 part 的 `part.filename`；
   - `req.parts({ limits: { fileSize: MAX_FILE_ATTACHMENT_BYTES } })` 放宽至 100 MiB；若 `kind` 先于 `file` 到达且为 `"image"`，对 `part.file` 提前按 5 MiB 校验截断，循环后统一由 `project.saveAttachment(fileBuffer, mimeType, { kind, filename })` 兜底；
   - 仅当 `saved.type === "image"` 时透传 `width`/`height`；`saved.type === "file"` 时透传 `name`。
3. **`packages/server/src/routes/preview.ts` & `packages/browser/src/sandbox/opfs-preview.ts` & `packages/sdk/src/preview.ts`**：
   - `@spherse/sdk/preview` 导出 `isAttachmentPreviewExtension(ext)`（仅 `png`/`jpg`/`jpeg`/`webp`）与大小写不敏感的路径段检测 `isAttachmentPreviewPath(canonicalPath)`；`render_card` 同样阻断 `.spherse/attachments/`（大小写不敏感）下的非光栅文件；
   - 双端预览在 `categorizePath(canonicalPath) === "attachments"` 且 `!isAttachmentPreviewExtension(ext)` 时返回 `403 File type not allowed`；
   - `packages/server/src/routes/download.ts` 补 `X-Content-Type-Options: nosniff`。
4. **`packages/browser/src/worker/methods/attachments-group.ts`**：
   - 支持 `kind?: "image" | "file"` 与 `filename`；按 `kind` 对应上限（5 MiB / 100 MiB）在 `arrayBuffer()` 前后双重校验，并捕获 `QuotaExceededError` 映射为 `AppInvalidState("Browser storage quota exceeded")`；`saved.type === "file"` 时不回传 `width`/`height`。
5. **`packages/desktop/electron/ipc/project.ts` & `preload` & `HostBridge`**：
   - `download-file` IPC 增加可选 `suggestedFilename?: string`（经安全 basename 清洗后作为 `showSaveDialog.defaultPath`），供 Desktop 端下载 `.spherse/attachments/<ts>-<hex>.pdf` 时默认保存为原始文件名。

---

## 6. 前端设计与交互（`@spherse/app` & `@spherse/i18n`）

1. **`ResourceClient`**（`packages/app/src/lib/rpc/resource-client.ts`）：
   - 新增 `uploadAttachment(blob, meta?: { kind?, filename?, width?, height? })`：HTTP 模式下**先 append `kind`/`width`/`height`，最后 append `file`**（带 filename）；保留 `uploadAttachedImage` 兼容别名；
   - `downloadFile` 在 `isLocalRuntimeBaseUrl(baseUrl)` 下直接抛 `ResourceError("File download is not supported in browser runtime", 501)`，防止 Browser 端误请求静态站点回落 `index.html`。
2. **数据模型与同步链路**：
   - `ChatAttachment` / `SendableAttachment` 为 `image | file` 联合类型；`SessionOutboundAttachment` 与 `outbound-actions.ts` 完整透传 `name` 与 `size`；
   - `extractUserAttachments` 同时解析 `image` 与 `file`；
   - `findOptimisticUserIndex` 支持 `attachmentPaths?: readonly string[]`，在 `history-entries.ts`（`applyHistoryPage`）与 `entry-reducer.ts`（`applyUserMessage`）两处同步传入，消除纯附件消息重连回放与历史刷新重复气泡；
   - `outbound-actions.ts`、`session-store.ts`、`useChatSession.ts`、`planRetry` 全部升级为 `SendableAttachment[]` 并允许纯附件发送与多附件完整重发；
   - `export-session.ts` 对纯附件用户消息输出 `[Attached file: name]` / `[Attached image]` 占位而非静默丢弃。
3. **`Composer.tsx` & `AttachmentBar.tsx`**：
   - 曲别针按钮（`PaperclipIcon`）+ `<input type="file" multiple />` + 拖拽（经 `dataTransfer.items` `webkitGetAsEntry()?.isDirectory` 跳过目录）+ 粘贴（无 `text/plain` 必拦截入队；同时含 `text/plain` + `text/html` 且全部文件是图片时放行普通文本粘贴，避免 Excel/Word 表格误传合成图；含非图片文件时拦截入队）；
   - 上传并发控制（最大并发 2），单条消息上限 10 个，分流前统一先拦截 `file.size === 0`；`"image/jpg"` 并入可压缩图片集合；
   - 每条草稿绑定发起时的 `uploadRpc`（避免跨项目切换删错项目）；图片预览缩略图渲染期优先读 `resources?.getPreviewUrl(draft.path)` 实时响应 `readyEpoch`，上传态 `ObjectURL` 严格 `revokeObjectURL`；仅在 `onSend` 返回 `true` 时清空 `draftsRef`；
   - 曲别针按钮仅在 `loading` 或已满 10 个附件时禁用（上传中可继续选文件，仅发送按钮在 `hasBusy` 时禁用）。
4. **`UserBubble.tsx` & `MessageAttachments.tsx`**：
   - `UserBubble` 在 `!text.trim()` 时不渲染空文本块并隐藏 `CopyButton`；
   - `MessageAttachments` 始终渲染文件芯片（不因 `!resources` 整体返回 `null`），下载按钮受 `useFeature("file-download")` 门控：Desktop 走 `bridge.desktopProject.downloadFile(absolutePath, att.name)`，Web 走 `resources.downloadFile(att.path)` + `bridge.saveBlob(att.name, blob)`，Browser 隐藏下载按钮。
5. **三语 i18n**：
   - 将 `"chat.removeAttachment"` 通用化为「移除附件 / 移除附件 / Remove attachment」；
   - 新增 `chat.attachFiles`、`chat.fileAttachFailed`、`chat.fileTooLarge`、`chat.attachmentLimitReached`、`chat.emptyFileNotAllowed`、`chat.dropFilesHint`、`chat.downloadAttachment`、`chat.attachmentDownloadFailed`。
