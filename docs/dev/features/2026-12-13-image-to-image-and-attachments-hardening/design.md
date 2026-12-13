# 图生图（Image-to-Image）能力与 Attachment 生命周期加固

日期：2026-12-13

## 1. 背景与目标

当前 Spherse 的图片生成工具（`generate_image`）仅支持纯文本生图（Text-to-Image），所有自定义图片 provider（OpenAI / Seedream / 智谱）都将模型声明为 `input: ["text"]`，且未集成 Google Gemini 直连图片模型。另一方面，聊天图片附件（Attachment）虽然在 JSONL 持久化时避免了 base64 膨胀，但在端到端链路中存在多处架构与实现缺口（LLM 当轮不知附件路径、次轮失忆、`retryLastTurn` 重试丢图、live/replay 丢 `_attachments`、Server/Browser 双轨重复实现且共享「可删空 `.spherse/attachments` 目录」漏洞、前端强转 JPEG 损毁透明 PNG、契约 schema 缺失/双写等）。

本设计同时完成两部分紧密关联的目标：

1. **打通图生图（Image-to-Image）端到端闭环**：
   - `generate_image` 支持传入项目内参考图路径（单图或多图），无缝覆盖三类源图：① 聊天图片附件（`.spherse/attachments/*`）；② 上一轮生成图（`.spherse/generated-images/*`）；③ 项目内普通图片文件（受 `AccessPolicy` + `aiDeniedPaths` 约束）。
   - 补齐五大图片 provider 能力矩阵：OpenRouter（原生透传 + 统一能力门控）、OpenAI（4 个 `gpt-image-*` 走 `/v1/images/edits` multipart，`dall-e-3` 拒图报错）、Seedream（5 个模型走 `image` data URI/数组）、新增直连 Google Gemini Image provider（`withGoogleImages`）、智谱（`glm-image` 保持 text-only 明确拒图报错）。
   - Settings 图片模型下拉列表为支持图生图的模型展示轻量能力标记。
2. **全面加固 Attachment 生命周期并清偿相关 Backlog 缺陷**：
   - 收口 `ProjectService.saveAttachment` / `deleteAttachment` 为唯一写门面（带魔数校验、防删空目录、POSIX 规范形路径校验），Server HTTP 与 Browser RPC 退化为薄传输适配器。
   - 在 `attachmentContextProjector` 统一为 LLM 注入附件路径（不污染 JSONL 与前端气泡），并修复 `TurnRunner.retryLastTurn()` 重试丢图。
   - 修复前端 live/replay 丢 `_attachments`、透明 PNG/WebP 压缩保真（不强转 JPEG）、未发送附件替换/卸载清理、`routes/attachments.ts` & `routes/upload.ts` 流未 resume、`routes/images.ts` 相对路径误按 `process.cwd()` 解析，以及三处 Server 契约缺口（单源上收 `@spherse/contracts`）。

## 2. 非目标（本次不做）

- 前端 Composer 多图上传、粘贴/拖拽图片、无文字纯发图（后续单开 PR）。
- `ImageCard` 参考图缩略条 UI（`ImageCard` 本次保持现状，参考图路径在折叠 tool call 参数中可见）。
- 后端历史会话/撤回/删 Agent 时的自动物理垃圾回收（GC）——本次仅修前端未发送草稿清理，后端引用扫描 GC 记入 `docs/dev/backlog.md`。
- `AccessPolicy` 的 `LLM_MOVE_SOURCE` 全面收紧（由独立安全 backlog 条目跟进）。

---

## 3. 图生图方案设计

### 3.1 Provider 能力矩阵与协议规范

| Provider | 模型 | `input` 能力 | 协议与图生图参数 | 不支持时行为 |
|---|---|---|---|---|
| **OpenRouter**（`pi-ai` 内置） | 68 个（65 个含 `"image"`，3 个纯 `"text"`） | 按 `pi-ai` 目录声明 | `pi-ai` 已原生将 `ImageContent` 转为 `image_url`（`openrouter-chat-images`）或 `input_references`（`openrouter-images`） | 由 `ModelsService` 拦截 3 个 text-only 模型 |
| **OpenAI**（`openai-images.ts`） | `gpt-image-2` / `1.5` / `1` / `1-mini` | `["text", "image"]` | 有参考图时改走 `POST {baseUrl}/images/edits`（`multipart/form-data`，标准 `FormData` + `Blob`）；`new Blob([new Uint8Array(bytes)], { type: img.mimeType })` 附文件名 `image-${i}.${ext}`，不手动设 `Content-Type` header；单图字段 `image`，多图字段 `image[]`；`n="1"` / `size` / `quality` 透传，不传 `response_format`；拒 `image/gif` 并返回可读错误 | `dall-e-3` 保持 `["text"]`，在 `ModelsService` 与 `generateImagesOpenai` 双重拦截报错 |
| **Seedream**（`seedream-images.ts`） | `doubao-seedream-5-0-{pro,flash,260128}`、`4-5-251128`、`4-0-250828` | `["text", "image"]` | 复用 `POST {baseUrl}/images/generations` JSON；新增 `image` 字段：单图传 `"data:image/<fmt>;base64,..."`，多图传 `string[]` | 全部 5 个模型均支持 |
| **Google**（新建 `google-images.ts`） | `gemini-2.5-flash-image`、`gemini-3-pro-image-preview`、`gemini-3.1-flash-image-preview` | `["text", "image"]` | `POST {baseUrl}/models/{id}:generateContent`，鉴权头 `x-goog-api-key`；`contents[0].parts` 先放参考图 `{ inlineData: { mimeType, data } }` 再放 `{ text: prompt }`；`generationConfig.responseModalities: ["TEXT", "IMAGE"]`；可选 `imageConfig`（宽高比与 3.x 分辨率档位） | 全部 3 个模型均支持 |
| **智谱 Zhipu**（`zhipu-images.ts`） | `glm-image` | `["text"]` | 官方文档仅确认文生图契约 | 在 `ModelsService` 与 `generateImagesZhipu` 双重拦截报错 |

#### Google Gemini Image Provider 细节（`packages/core/src/services/models/google-images.ts`）

- 装配方式：同 `withOpenaiImages`，在 `ModelCatalog` 构造时包装已有 `google` provider（`withGoogleImages(googleBase)`），保留全部 chat 模型并追加 `GOOGLE_IMAGE_MODELS`。
- `catalog.ts` 注册：`ENABLED_IMAGE_PROVIDERS` 加入 `"google"`、`IMAGE_PROVIDER_DISPLAY_NAMES` 加入 `google: "Google"`、`IMAGE_PROVIDER_ENV_KEYS` 加入 `google: ["SPHERSE_IMAGE_API_KEY"]`。
- 模型记录（`baseUrl: "https://generativelanguage.googleapis.com/v1beta"`，`api: "google-images"`，`output: ["text", "image"]`）：
  - `gemini-2.5-flash-image`（`Nano Banana (Gemini 2.5 Flash Image)`）
  - `gemini-3-pro-image-preview`（`Nano Banana Pro (Gemini 3 Pro Image Preview)`）
  - `gemini-3.1-flash-image-preview`（`Nano Banana 2 (Gemini 3.1 Flash Image Preview)`）
- `size` 归一化（`normalizeGoogleImageConfig(modelId, size)`）：
  - 空值 / `"auto"` → 省略 `imageConfig`。
  - 合法宽高比（`1:1`、`2:3`、`3:2`、`3:4`、`4:3`、`4:5`、`5:4`、`9:16`、`16:9`、`21:9`）→ `{ aspectRatio }`。
  - 像素尺寸 `WxH`：先查常见显式映射表（含 `1792x1024`→`16:9`、`1024x1792`→`9:16`、`1536x1024`→`3:2`、`1024x1536`→`2:3`、`1024x1024`→`1:1`），未命中再按最大公约数归约匹配支持列表，仍未命中则省略走默认。
  - 分辨率档位：`"1K"` / `"2K"` / `"4K"` 对 `gemini-3*` 放行，`"0.5K"` 仅对 `gemini-3.1-*` 放行（`gemini-3-pro` 与 `gemini-2.5` 忽略避免 400）。
- 响应解析：遍历 `candidates[0].content.parts`，**跳过所有 `part.thought === true` 的中间思考文本与草稿图**，兼容 `inlineData` 与 `inline_data`，提取最终 `{ type: "image", data, mimeType }` 与可选文本；若无最终图，将 `promptFeedback.blockReason`、非 `STOP` `finishReason` 或模型拒绝文本拼入 `errorMessage`，统一归一化为 `stopReason: "error"`（永不 throw，区分 `aborted`）。
- 仅支持 `image/png` / `image/jpeg` / `image/webp` 参考图；若收到 `image/gif`（Gemini 与 OpenAI `/images/edits` 均不支持），提前返回可读错误。

#### 统一图生图能力门控（`ModelsService`）

- `ModelsService` 新增 `supportsImageInput(modelId: string): boolean`（检查解析后的 image model `model.input.includes("image")`）。
- `ModelsService.generateImage()` 在派发前检查：若 `context.input.some(b => b.type === "image")` 且 `!model.input.includes("image")`，立即返回 `stopReason: "error"` 与明确错误文案：`Model "${modelId}" does not support image-to-image (reference images). Please select an image model that supports image input.`

### 3.2 图片魔数嗅探（`packages/core/src/utils/image-mime.ts`）

新增 browser-safe 纯函数模块：

- `sniffImageMime(bytes: Uint8Array): SniffedImageMime | null`，支持：
  - PNG：`89 50 4E 47 0D 0A 1A 0A` → `"image/png"`
  - JPEG：`FF D8 FF` → `"image/jpeg"`
  - WebP：`RIFF....WEBP` → `"image/webp"`
  - GIF：`GIF87a` / `GIF89a` → `"image/gif"`
- `IMAGE_MIME_TO_EXT` 映射，供 `generate_image`、`ProjectService.saveAttachment`、`openai-images.ts` 复用。

### 3.3 `generate_image` 工具升级（`packages/core/src/plugins/fs/tools/generate-image.ts`）

- **依赖变更**：`GenerateImageToolDeps` 新增 `readonly policy: AccessPolicy`（`fsPlugin` 传入 `reads.policy`），`GenerateImageModels` 扩为 `Pick<ModelsService, "getImageModel" | "generateImage" | "supportsImageInput">`。
- **参数扩展**：
  - `reference_images`: `Type.Optional(Type.Array(Type.String(), { description: "..." }))`
  - 工具 `description` 明确说明支持文生图与图生图，可传入聊天附件（`.spherse/attachments/...`）、此前生成的图片（`.spherse/generated-images/...`）或项目内图片文件路径。
- **执行校验顺序（fail-fast，避免无谓 I/O）**：
  1. 检查 `modelId = models.getImageModel()`；
  2. 若 `reference_images` 非空：
     - 校验 `reference_images.length <= 4`（超限返回错误）；
     - 提前检查 `models.supportsImageInput(modelId)`，不支持则直接返回明确错误（不读盘、不产生 generating 闪烁）；
     - 逐项处理参考图：
       1. `const rel = toProjectRelativePath(projectRoot, rawPath)`（越界抛 `AccessDeniedError` → 转工具 error result）；
       2. `policy.assertRead(rel)`（遵守 `LLM_READ` 与 `aiDeniedPaths`）；
       3. `const stat = await fsPort.stat(rel)`：不存在或非普通文件（`!stat || !stat.isFile`）报错；
       4. 单图大小校验：`stat.size === 0` 或 `stat.size > 10 * 1024 * 1024` 报错；累计 `totalBytes += stat.size`，超过 `20 * 1024 * 1024` 报错；
       5. `const bytes = await fsPort.readBinaryFile(rel)`（读后再按 `bytes.byteLength` 复核防并发变化）；
       6. `const mimeType = sniffImageMime(bytes)`：为 `null` 则报错「不支持的图片格式，仅支持 PNG / JPEG / WebP / GIF」；
       7. 构造 `{ type: "image", data: bytesToBase64(bytes), mimeType }`。
  3. 发出 `generating` `onUpdate` 并调用 `models.generateImage(modelId, { input: [...imageBlocks, { type: "text", text: prompt }] }, options)`（参考图在前、提示词在后，兼容全部 provider）。
  4. 结果判断：显式处理 `result.stopReason === "aborted"` 与 `"error"`；落盘路径校验改用 `toProjectRelativePath(projectRoot, destRel)`，卡片详情逻辑保持不变（`ImageCard` 维持现有展示）。

---

## 4. Attachment 生命周期加固方案

### 4.1 附件路径上下文闭环 + `retryLastTurn()` 重试补图

1. **当轮与后续轮次统一注入路径**（不污染 JSONL 与前端气泡）：
   - `prepareAttachmentUserMessage()`（`packages/core/src/services/session/attachments/index.ts`）仅在 `attachments.length > 0` 时返回携带 `_attachments: attachments` 的 `UserMessageWithAttachments`（纯文本消息不写 `_attachments: []`）。
   - `stripUserAttachments()` 保持不变：只保留原始用户文本块 + `_attachments`，JSONL 与前端气泡文本完全纯净。
   - `attachmentContextProjector`（`packages/core/src/plugins/attachments/projector.ts`）：
     - 对 `role === "user"` 且含非空 `_attachments` 数组的消息（同时兼容 `string` 和 `Array` 两种 `content`，且只返回新对象/新数组，绝不原地 mutate）：
       - 剥除 `_attachments` 字段；
       - 过滤无效空 `image` block；
       - 从 `_attachments` 提取有效 `path`（去重保序），若当前 `content` 中尚未包含对应路径标注块，则追加 `{ type: "text", text: lines.join("\n") }`，格式为 `[Attached image: ${path}]`（多图逐行）。
2. **修复 `TurnRunner.retryLastTurn()` 丢图**（`packages/core/src/services/session/turn-runner.ts` + `sanitizer.ts`）：
   - `createAttachmentSanitizer(attachments, initialPair?)` 支持传入预绑定 `{ full, stripped }`，使得 `agent.continue()` 在 `finalize()`（及任何事件）中也能正确还原 `agent.state.messages`。
   - 为避免在持久化 `turn/start` 之后做异步 I/O 导致未闭合日志，`TurnRunner.retryLastTurn()` 在 `ensureNotClosing()` 和 `appendBatchAndFlush([turn/retried, turn/start])` **之前**完成待重试消息的附件读取：
     - 预演跳过 `lastEvent.seq` 后的最后一条非 system 消息：若为 `role === "user"` 且含非空 `_attachments`，逐个附件 `try/catch` 调用对应处理器读取（缺失文件记 `log.warn` 并跳过，不中断重试），构造**全新** `hydratedUserMessage` 对象（保留原文本块、原 `timestamp` 和 `_attachments`，绝不原地 mutate `eventLog` 内的 `originalStripped`）；
     - 若成功产出至少 1 个内容块，则在 `appendBatchAndFlush` + `syncBufferFromLog()` 之后**同步**将 `agent.state.messages` 末条替换为 `hydratedUserMessage`，并用 `initialPair: { full: hydratedUserMessage, stripped: originalStripped }` 创建 `sanitizer` 传入 `wireEvents` 与 `settleTurn`；若全部附件已缺失或末条为 `toolResult`，直接走原逻辑。
3. **修复 `image-processor.ts` 路径校验**（B1）：
   - 移除 POSIX `resolve(projectRoot)` / `resolveProjectPath` / `isPathInside`，改为 `const rel = toProjectRelativePath(projectRoot, attachment.path)`，断言 `isAttachmentFileRelPath(rel)`（即 `rel.startsWith(".spherse/attachments/")` 且长度大于前缀），再 `fsPort.readBinaryFile(rel)`。

### 4.2 收口核心写门面：`ProjectService.saveAttachment` / `deleteAttachment`（A2、B1、B2、B9）

新建 `packages/core/src/services/project/attachments.ts` 并在 `ProjectService` 暴露两个门面方法：

- 常量：`ATTACHMENTS_DIR = ".spherse/attachments"`，`MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024`，允许 MIME：`image/png` / `image/jpeg` / `image/webp`。
- `isAttachmentFileRelPath(canonicalRel: string): boolean`：`canonicalRel.startsWith(".spherse/attachments/") && canonicalRel.length > ".spherse/attachments/".length`（严格排除目录本身 `".spherse/attachments"`）。
- `project.saveAttachment(data: Uint8Array, declaredMimeType?: string): Promise<SavedAttachmentResult>`：
  1. 空文件或超过 `MAX_ATTACHMENT_BYTES` → 抛 `ValidationError("File too large")` / `ValidationError("Empty file")`；
  2. `sniffImageMime(data)` 必须是 `png`/`jpeg`/`webp`；将 `undefined` / `""` / `"application/octet-stream"` 视为未声明 MIME（以魔数结果为准），其他显式不匹配 MIME（如 `text/plain` 或伪造声明）抛 `ValidationError("Unsupported media type")`；
  3. 统一命名：`${Date.now()}-${hex8}.${ext}`（4 字节随机 hex，`randomBytes(4)`，Server/Browser 完全一致）；
  4. 经 `writeBinaryFile(destRel, data)` 落盘，返回 `{ type: "image", path: destRel, mimeType: sniffedMime, bytes: data.byteLength }`。
- `project.deleteAttachment(relativePath: string): Promise<void>`：
  1. `const rel = this.toRel(relativePath)`；
  2. 若 `!isAttachmentFileRelPath(rel)` → 抛 `AccessDeniedError`（根治目录删空与越界删除）；
  3. `this.policy().assertWrite(rel)`；
  4. `fileWriteMutex.run(rel, async () => { const stat = await fsPort.stat(rel); if (!stat) return; if (stat.isDirectory) throw new AccessDeniedError("Cannot delete attachment directory"); await fsPort.unlink(rel); })`。

### 4.3 Contracts 单源与 Server / Browser 适配（A5、B3、B4、B5）

- 新建 `packages/contracts/src/attachments.ts`，导出 `MAX_ATTACHMENT_BYTES` 与以下 schema 并并入 `schemas`：
  - `chatAttachment`：`{ type: string, path: string, mimeType: string, width?: number, height?: number }`（同步扩展 `@spherse/core` `Attachment` 与 `@spherse/rpc` `ChatMessageAttachment`）
  - `attachmentUploadResponse`：`{ type: "image", path: string, mimeType: string, width?: number, height?: number, bytes: integer }`
  - `attachmentDeleteRequest`：`{ path: string(minLength: 1) }`
  - `imageExportRequest`：`{ src: string(minLength: 1), dest: string(minLength: 1) }`
- `packages/contracts/src/rpc-methods.ts` 与 `websocket.ts` 直接复用上述 schema；删除 `packages/app/src/lib/api.ts` 中的重复本地定义；同步更新 `packages/rpc/src/__tests__/method-result-samples.ts`。
- `packages/server/src/routes/attachments.ts`：
  - `POST /attachments` 绑定 `schema: { response: { 200: schemas.attachmentUploadResponse } }`，显式传 `req.parts({ limits: { fileSize: MAX_ATTACHMENT_BYTES } })`，跳过非预期或重复的 `file` 字段时均执行 `part.file.resume()`，委托 `project.saveAttachment(fileBuffer, mimeType)`，显式映射 `ValidationError -> 400` / `AccessDeniedError -> 403`（保证独立路由单测不返回 500），并 `parseContract` 返回。
  - `DELETE /attachments` 绑定 `schema: { body: schemas.attachmentDeleteRequest, response: { 200: schemas.okResponse } }`，委托 `project.deleteAttachment(path)` 并映射 `AccessDeniedError -> 403`。
- `packages/server/src/routes/upload.ts`：跳过非预期文件字段补 `part.file.resume()`。
- `packages/server/src/routes/images.ts`：绑定 `schema: { body: schemas.imageExportRequest, response: { 200: schemas.okResponse } }`；全量放入 `try` 内统一映射 `AccessDeniedError -> 403`、`isMissingFileError -> 404`：
  - 若 `path.isAbsolute(dest)`：经 `@spherse/core/node` 的 `isPathInside(root, dest)` 校验（不通过抛 `AccessDeniedError`），取 `path.relative(root, dest)` 再经 `toProjectRelativePath(root, rel)` 规范；
  - 若为相对路径：先拒绝 `/^[a-zA-Z]:/`（Windows 盘符相对路径），再经 `toProjectRelativePath(root, dest)` 规范；
  - 断言 `destRel.length > 0`（拒绝 `""` 即项目根目录自身），再交 `project.copyFileWithin(src, destRel)`。
- `packages/browser/src/worker/methods/attachments-group.ts`：在 `arrayBuffer()` 前保留 `params.file.size > MAX_ATTACHMENT_BYTES` 快速拒绝防 Worker OOM，委托 `ctx.project.saveAttachment` / `ctx.project.deleteAttachment` 并映射 `RpcAppError` 与 `parseContract`。

### 4.4 前端修复与 Settings 能力标记（A3、A4、A5、A6、B6、B8）

1. **Live & Replay & History 统一解析 `_attachments`（B6）**：
   - `packages/app/src/features/chat/model/entry-state.ts`：`settleUserEntry` 接收可选 `attachments?: ChatAttachment[]`，在新建与结算乐观条目时保留/合入 `attachments`。
   - 抽出带运行时字段校验的 `extractUserAttachments(message)`，在 `history-entries.ts`、`persisted-entries.ts`（`applyPersistedUserMessage`）与 `entry-reducer.ts`（`applyUserMessage`）三处统一复用。
2. **发送透传 `width` / `height`（A5）**：
   - `packages/app/src/features/chat/runtime/outbound-actions.ts` 与 `session-link.ts` / `session-link-rpc.ts`：发送 `chat.send` 时保留 `width` / `height`，经 core 落盘至 `_attachments`；`api-adapter.ts` 的 `exportImage` 改用 `parseApiResponse(schemas.okResponse, ...)`。
3. **压缩保透明通道（A4）**：
   - `packages/app/src/features/chat/utils/compress-image.ts`：使用 `getContext("2d", { willReadFrequently: true })`，对非 JPEG 输入扫描像素 alpha（首个 `< 255` 即短路）；含透明像素时优先导出 `image/webp`（**校验返回的 `blob.type === "image/webp"`**，若 Safari 等静默降级返回 `image/png` 则立刻停止质量阶梯并保留 `image/png`），无透明像素则仍导出 `image/jpeg`。返回真实 `mimeType: "image/jpeg" | "image/webp" | "image/png"`。
4. **未发送草稿附件清理 & 真实 MIME（A3、B8）**：
   - `packages/app/src/features/chat/Composer.tsx`：
     - 使用 `res.mimeType`（不再硬编码 `"image/jpeg"`）；
     - 同步维护 `imageRef` / `activeRef` / `uploadGenRef` / `clientRef`（不把 `client` 放进清理 effect 依赖，避免 token 刷新误删）；
     - `send()` 成功与 `handleRemoveImage()` 内**同步**置 `imageRef.current = null`（防误删已发图片）；
     - 替换旧图时在新图落地后清理旧图；清理 effect 仅依赖 `[sessionId]`（body 置 `activeRef.current = true` 兼容 StrictMode，切换 `sessionId` 时清空草稿态并清理未发送附件，cleanup 递增值拦截在途上传并清理挂起附件）。
5. **Settings 图片模型能力标记**：
   - `packages/app/src/features/settings/DefaultModelField.tsx` 新增可选 `showImageInputBadge?: boolean`（`SettingsModal` 中 `kind === "image"` 传入 `true`）。
   - 当 `showImageInputBadge && m.input?.includes("image")` 时，在下拉项与触发器标签旁渲染 `shrink-0` 轻量 badge（模型名保持 `min-w-0 truncate` 防挤压，使用 `@spherse/i18n` 新增 key `settings.models.imageToImageBadge`：简体「图生图」、繁體「圖生圖」、English「Img2Img」）。

---

## 5. 影响面与测试计划

| Package | 主要变更 | 自动化测试 |
|---|---|---|
| `@spherse/core` | 新增 `utils/image-mime.ts`、`services/models/google-images.ts`、`services/project/attachments.ts`；升级 `openai-images.ts` / `seedream-images.ts` / `zhipu-images.ts` / `models-service.ts` / `catalog.ts` / `generate-image.ts` / `fs/index.ts` / `project-service.ts` / `attachments/{index,image-processor,sanitizer}.ts` / `plugins/attachments/projector.ts` / `turn-runner.ts` | 魔数嗅探单测；Google/OpenAI/Seedream/Zhipu 图生图与拒图单测；`ModelsService` 统一门控单测；`generate_image` 三类源图 + AccessPolicy + 大小/数量/格式校验单测；`ProjectService.saveAttachment/deleteAttachment`（防删空目录、魔数、路径安全）单测；`attachmentContextProjector` 路径注入与 `TurnRunner.retryLastTurn` 补图集成测试；`exports.test.ts` 保持绿灯 |
| `@spherse/contracts` | 新增 `attachments.ts`，更新 `index.ts`、`rpc-methods.ts`、`websocket.ts` | 补充 schema 契约测试（含 `width`/`height`、`attachmentUploadResponse`、`attachmentDeleteRequest`、`imageExportRequest`） |
| `@spherse/server` | 改造 `routes/attachments.ts`、`routes/images.ts`、`routes/upload.ts` | 真实 `ProjectService` 接缝契约测试：`POST/DELETE /attachments`（含拒删 `.spherse/attachments` 目录、跳过非预期 multipart 字段不挂起、魔数拒绝）、`POST /images/export`（相对/绝对路径解析与越界拒绝） |
| `@spherse/browser` | 改造 `worker/methods/attachments-group.ts` | 真实 `ProjectService` 契约测试：上传/删除/拒删附件目录/魔数校验 |
| `@spherse/i18n` | 新增 `settings.models.imageToImageBadge` 三语词条 | `npm run check:i18n` + `@spherse/i18n` 测试 |
| `@spherse/app` | 移除 `api.ts` 重复 schema；更新 `api-adapter.ts`、`compress-image.ts`、`Composer.tsx`、`outbound-actions.ts`、`entry-state.ts`、`persisted-entries.ts`、`entry-reducer.ts`、`DefaultModelField.tsx`、`settings/index.tsx` | `compress-image.test.ts`（透明 PNG 保真）、`Composer.test.tsx`（替换删旧图、卸载清理、真实 mimeType）、`persisted-entries` & `entry-reducer` `_attachments` 测试、`DefaultModelField` 图生图 badge 测试 |
| E2E | 受影响场景回归 | 按 `docs/official/testing.md` 运行受影响的聊天/附件/图片相关 Electron E2E（如 `chat` / `attachments` / `settings` spec） |
