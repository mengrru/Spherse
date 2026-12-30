# DeepSeek 面向 LLM 工具 API 接入设计（Search / Image Search / Fetch / OCR）

日期：2026-12-30

## 1. 背景与目标

DeepSeek 面向 LLM 发布了一套模型无关的独立工具 API（`https://api.deepseek.com/v1/tools/*`），涵盖网页搜索（含文搜、以文搜图、以图搜图）、网页抓取、文档/图片 OCR、语音合成（TTS）与语音识别（ASR）。实测全部接口均原生支持 CORS（`Access-Control-Allow-Origin` 反射源站、允许 `authorization, content-type`），因此在用户自配 DeepSeek API Key（BYOK）前提下，Spherse 的 Desktop / Web / Browser 三端均可直接调用。

当前 Spherse 的 `web_search`（`packages/core/src/plugins/web-search/`）仍通过旧版 Anthropic 兼容接口 `POST /anthropic/v1/messages`（已下线转发的模型名 `deepseek-v4-flash` + 服务端工具 `web_search_20250305`）借一次额外对话完成搜索与总结，存在延迟高、消耗对话模型 token、仅支持纯文本单 query、缺少网页抓取与文档 OCR 等局限。

本期目标（Phase 1：BYOK 直连，聚焦文本/图片/网页/文档工具）：

1. **升级 `web_search` 并补齐联网与文档工具矩阵**：
   - 将原 `web-search` 插件演进为统一、browser-safe 的 `deepseek-tools` 插件（保留 14 个 browser-safe 内置插件总数），共享 DeepSeek API Key 读取、URL/文件安全校验、错误脱敏、超时/取消控制及无 Key 自动隐藏装饰器（priority 50）。
   - 提供 4 个模型无关的 AgentTool：
     - `web_search`：`POST /v1/tools/search`（`type: "text"`），升级替代旧 Messages API 搜索；
     - `image_search`：`POST /v1/tools/search`（`type: "text_to_image"` / `"image_to_image"`），支持项目内图片路径转纯 Base64 与相对坐标裁剪；
     - `fetch_url`：`POST /v1/tools/fetch`，抓取单个网页返回标题与 Markdown 正文；
     - `ocr_document`：`POST /v1/tools/ocr`，识别项目内 PDF / Word / PowerPoint / 图片文档。
2. **新增图搜缩略图网格卡片（`ImageSearchCard`）**：
   - `image_search` 返回结构化 `details`（`cardType: "image_search"`），前端 `ToolCards` 自动渲染缩略图网格卡片（支持懒加载、多候选外链降级与过期容错、点击弹出宽屏大图预览 `Dialog` 与外链跳转）。
3. **补齐产品化配置与文档**：
   - AgentDialog `ToolPicker` 分组更新为「联网搜索与抓取（`web_search` / `image_search` / `fetch_url`）」与「文档 OCR 识别（`ocr_document`）」，并为多工具分组支持部分选中态（`aria-pressed="mixed"`），平滑兼容存量仅含 `web_search` 的 Agent；
   - 预置 `assistant.md` 默认勾选全部 4 个工具（未配 DeepSeek Key 时自动对模型隐藏，配 Key 即解锁）；
   - 优化 `read_file` 二进制拒绝提示与 `ToolItemView` 参数摘要（识别 `url` / `image_path` / `image_url`）；
   - 同步三语 i18n（`zh-CN` / `zh-TW` / `en`）、内置 `spherse-guide` 技能与 `docs/official/` 架构/安全/主题文档。

## 2. 非目标（本期不做，记入后续规划）

- **语音工具（TTS / ASR）**：本期不接入 `text_to_speech`、`speech_to_text`、`AudioCard`、聊天输入框麦克风录音转写或消息朗读按钮（记入 `docs/dev/backlog.md` 作为二期）。
- **Spherse Cloud 代理与微积分扣费**：本期仅支持用户在设置页自配 DeepSeek API Key 三端直连；未自配 Key 的 Spherse Cloud 免费用户代理（`services/cloud` `/v1/tools/*` + 按次/按页计费账本扩展）拆为后续独立 PR。
- **Chatbot 服务端内置联网工具**：`deepseek_web_search` / `deepseek_read_url` 与 Files API 文档解析绑定 `deepseek-flash` 对话模型，不属于独立工具 API，本期不接入。

---

## 3. 核心层设计（`@spherse/core`）

### 3.1 插件结构与注册

将 `packages/core/src/plugins/web-search/` 替换为 `packages/core/src/plugins/deepseek-tools/`：

```text
packages/core/src/plugins/deepseek-tools/
├── index.ts                 # deepseekToolsPlugin（name: "deepseek-tools", inject: ["models", "project", "access"]）
├── client.ts                # 公共 HTTP 封装（Bearer 鉴权、JSON/Multipart、URL/私网校验、API Key 脱敏、错误映射、超时/Abort、链接转义）
├── decorator.ts             # 通用无 Key 隐藏流装饰器（priority 50，覆盖全部 4 个工具）
├── file-sniff.ts            # OCR 扩展名白名单与文件头魔数校验（PDF / OLE2 / OOXML ZIP / Image / BMP / TIFF）
└── tools/
    ├── web-search.ts        # web_search
    ├── image-search.ts      # image_search（含导出类型 ImageSearchCardItem / ImageSearchCardDetails / ImageSearchCardResultDetails）
    ├── fetch-url.ts         # fetch_url
    └── ocr-document.ts      # ocr_document
```

- `packages/core/src/plugins/group-tools.ts`：用 `deepseekToolsPlugin` 替换 `webSearchPlugin`（`TOOL_PLUGINS` 仍为 10 个，browser-safe 总数仍为 14 个，全部内置插件仍为 15 个）。
- **依赖声明**：`inject: ["models", "project", "access"]`（均在白名单内；复用 `services/access/file-tool-deps.ts` 也在 `architecture-boundaries.test.ts` 允许列表中）。
  - 读取 Key：`ctx.models.getProviderApiKey("deepseek")?.trim() || undefined`。
  - `agent/tools` 监听先构造完 4 个工具数组再一次性 `tools.push(...built)`（符合插件作者规则 7）。
- **无 Key 自动隐藏（`decorator.ts`）**：
  - 常量 `DEEPSEEK_TOOL_NAMES = new Set(["web_search", "image_search", "fetch_url", "ocr_document"])`。
  - 在 `agent/stream-decorators` 监听中：当 `scope.profile.tools?.some((name) => DEEPSEEK_TOOL_NAMES.has(name))` 为真时，挂载单个 priority `50` 装饰器 `hideToolsWithoutKey(base, () => getApiKey() !== undefined, DEEPSEEK_TOOL_NAMES)`。
  - `withoutTools(messages, hiddenNames)` 查找首条 `role === "system"` 的索引 `firstSystemIdx = messages.findIndex((m) => m.role === "system")`：若为 `-1` 直接原样返回；否则清掉全部 system 消息的 `toolsAdded`/`toolsRemoved` 并在 `firstSystemIdx` 写回过滤后的 `toolsAdded`（修复原 `messages[0] === message` 假设）。
  - 工具本身依然通过 `agent/tools` 正常注册，保证 `scope.toolNames()`、白名单校验与 `manage_agent` 始终可见；配置 DeepSeek Key 后下一轮自动出现。
- **审批门策略**：全部 4 个工具均为只读操作（网络请求 + 受 `AccessPolicy` 保护的工作区只读文件），不经 `withApproval` 包装。

### 3.2 公共客户端与安全守卫（`client.ts`）

- 常量：
  - `DEEPSEEK_TOOLS_BASE_URL = "https://api.deepseek.com/v1/tools"`
  - `DEEPSEEK_KEY_PROVIDER = "deepseek"`
  - `MAX_HTTP_URL_LENGTH = 8192`
  - `ERROR_BODY_LIMIT = 500`
- **出站 URL 安全校验（`validateHttpUrl(raw: string): string`）**：
  - 去除首尾空白；拒绝空字符串、含控制字符（`[\x00-\x1f\x7f]`）或内部空白、以及 authority 段含 `@`（覆盖 `http://@example.com` 空凭据绕过）；
  - 经 `new URL(trimmed)` 解析，协议仅允许 `http:` 或 `https:`，`hostname` 非空，`username === ""` 且 `password === ""`；
  - 规范化后的 `normalized = parsed.toString()` 必须满足 `normalized.length <= 8192`（防止非 ASCII percent-encoding 膨胀超限），且调用方只发送 `normalized`；
  - **拒绝本地与内网地址**（防止泄露本机端口、预览 ticket 或内网服务地址给第三方 API）：
    - 拒绝 `localhost`、`*.localhost`、`*.local`；
    - 拒绝 IPv4 loopback (`127.0.0.0/8`)、未指定 (`0.0.0.0/8`)、私网 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)、CGNAT (`100.64.0.0/10`)、link-local/元数据 (`169.254.0.0/16`)；
    - 拒绝 IPv6 未指定 (`::`)、loopback (`::1`)、link-local (`fe80::/10`)、ULA (`fc00::/7`) 及 IPv4-mapped IPv6（`::ffff:...` 命中上述 IPv4 段）。
- **响应外链安全过滤（`sanitizeExternalUrl(raw: unknown): string | undefined`）**：
  - 仅放行可解析、无控制字符、协议为 `http:` / `https:` 且长度 `<= 8192` 的 URL，防止恶意响应注入 `javascript:` 等危险协议。
- **Markdown 转义与清理**：
  - 提供 `escapeLinkText`（折叠空白换行为空格，转义 `[` `]`）、`escapeLinkUrl`（编码 `(` `)` 与空白）与 `collapseInlineText`（折叠 `site_name` / `date` 中的换行符）。
- **超时、取消与错误脱敏**：
  - 使用 `AbortController` + `setTimeout` + `finally { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); }` 组合外部 `signal`（避免 `AbortSignal.timeout(195_000)` 在快速返回后遗留长定时器）；
  - `fetch()` 与 `response.text()` 共用同一套超时/取消包装与错误映射：区分用户取消（`signal?.aborted`）与超时；
  - `scrubApiKey(text, apiKey)`（长度 ≥8 全量替换为 `[redacted]`）**必须在 `.slice(0, ERROR_BODY_LIMIT)` 之前执行**，杜绝截断半截 Key 泄露；
  - 非 2xx 状态码提供可读映射（400 参数/内容审核、401 Key 无效、402 余额不足、403 安全策略拒绝、404 资源不可用、408 超时、413 请求体过大、429 限速/并发超限、500/503/504 服务端暂不可用）；
  - 2xx 响应先 `raw.trim()` 判空（空体报明确断开错误，而非晦涩 `Unexpected end of JSON input`），`JSON.parse` 后统一检查 `extractEmbeddedError(parsed)`（覆盖 OCR HTTP 200 内嵌 `{ error: {...} }` 场景及 `{ error: "..." }`，消息同样脱敏）。
- **执行前置检查顺序（fail-fast）**：
  - 全部 4 个工具严格按：`signal?.aborted` → `getApiKey()` → 廉价参数校验（`mode`/`query`/`count`/`purpose`/`region` 等运行时边界）→ 路径规范化与 `policy.assertRead` + 扩展名校验 → `stat` 校验 → `readBinaryFile` → 魔数校验 → 网络请求。
- **零拷贝 `Blob` 构造**：
  - 仅当 `bytes.buffer` 不是 `ArrayBuffer` 或为子视图时才切片拷贝，常规整块 `Uint8Array` 直接复用 `bytes.buffer` 构造 `Blob`，避免 100 MiB OCR 文件在 DedicatedWorker 中双倍内存峰值。

### 3.3 工具契约与精确 Wire 映射

#### 1) `web_search`（`tools/web-search.ts`）

- **Endpoint**：`POST https://api.deepseek.com/v1/tools/search`，超时 `60_000` ms。
- **Wire 请求**：
  ```json
  { "type": "text", "query": "...", "count": 10, "need_content": false, "ori_question": "..." }
  ```
- **Wire 响应**：
  ```json
  {
    "type": "text",
    "results": [{
      "rerank_score": 2.4, "title": "...", "url": "https://...",
      "snippet": "...", "summary": "...", "content": "",
      "site_name": "...", "site_icon": "...", "date": "2026-06-01T08:00:00+08:00", "authority": 3
    }]
  }
  ```
- **参数与校验**：
  - `query: string`（1–10000 字符，trim 后非空；description 列出 `site:`、`-site:`、`-`、`"..."`、`lang:`、`after:`、`before:` 语法）；
  - `count?: integer`（运行时校验整数 1–50，默认 10）；
  - `ori_question?: string`（可选，1–10000 字符，空白忽略）；
  - `need_content?: boolean`（默认 `false`）。
- **响应与 details 裁剪**：
  - 空结果返回 `"No search results found for: <query>"`（不抛错）；
  - 文本格式：编号列表 `1. [title](url)` + 折叠后的 `site_name` / `date` + `summary`（回退 `snippet`）+ 可选 `content`（超 32k 字符由全局 `tool-output-guard` 截断落盘）；
  - `details`：`{ query (≤500), count, sources: Array<{ title (≤240), url, siteName? (≤120), date? (≤40) }> }`。

#### 2) `image_search`（`tools/image-search.ts`）

- **Endpoint**：`POST https://api.deepseek.com/v1/tools/search`，超时 `60_000` ms。
- **Wire 请求**：
  - 以文搜图：`{ "type": "text_to_image", "query": "...", "count": 10, "need_content": false, "ori_question"?: "..." }`（**不含** `image` 字段）；
  - 以图搜图：`{ "type": "image_to_image", "image": { "url": "..." | "base64": "<pure-base64>", "region"?: { "x_min": 0, "y_min": 0, "x_max": 1, "y_max": 1 } }, "query"?: "...", "count": 10, "need_content": false, "ori_question"?: "..." }`。
- **Wire 响应**：
  - `results[]` 每项含 `image: { originurl?, image_alt, url, thumbnail_url }`、`title`、`url`（来源页）、`snippet`、`summary`、`content`（`Array<{ type: "text", text } | { type: "image", img_url, img_alt }>`）、`site_name`、`date`、`rerank_score`、`authority`。
- **参数与校验**：
  - `mode: "text" | "image"`；
  - `mode === "text"`：必填非空 `query`；拒绝 `image_path` / `image_url` / `region`；
  - `mode === "image"`：`image_path` 与 `image_url` 互斥且必填其一；
    - `image_path`：`toProjectRelativePath` → `policy.assertRead` → `stat`（存在、文件、`0 < size <= 32 MiB`）→ `readBinaryFile`（复核大小）→ `sniffImageMime`（仅 PNG / JPEG / GIF / WebP）→ `bytesToBase64`（纯 Base64，无 `data:` 前缀）；
    - `image_url`：`validateHttpUrl`；
    - `region`：省略字段默认 `x_min=0, y_min=0, x_max=1, y_max=1`，校验有限且 `[0,1]` 内且 `x_max > x_min && y_max > y_min`；
    - **48 MiB 请求体字节精确校验（零二次大分配）**：`base64.length + utf8ByteLength(JSON.stringify(bodyWithEmptyBase64)) <= 48 * 1024 * 1024`。
- **响应与卡片契约（导出类型同步 `packages/core/src/index.ts` 与 `exports.test.ts`）**：
  ```ts
  export interface ImageSearchCardItem {
    title: string;
    pageUrl: string;
    imageUrl?: string;
    thumbnailUrl?: string;
    originUrl?: string;
    imageAlt?: string;
    snippet?: string;
    siteName?: string;
  }

  export interface ImageSearchCardDetails {
    type: "image_search";
    mode: "text" | "image";
    query?: string;
    imagePath?: string;
    items: ImageSearchCardItem[];
  }

  export interface ImageSearchCardResultDetails extends ImageSearchCardDetails {
    cardType: "image_search";
  }
  ```
  - 所有 URL 经 `sanitizeExternalUrl` 过滤；文本字段显式截断（`title ≤ 240`、`snippet ≤ 400`、`imageAlt ≤ 240`、`siteName ≤ 120`、`query ≤ 500`）；`imagePath` 只保存规范化相对路径 `rel`（绝不泄露宿主机绝对路径）。
  - 仅保留至少有一个合法 `http:`/`https:` 图片 URL（`thumbnailUrl` / `imageUrl` / `originUrl` 之一）的条目进入卡片列表；若有效卡片条目数 `> 0` 附 `cardType: "image_search"`，否则省略 `cardType` 避免渲染空卡片。
  - 工具 `description` 注明：图搜结果会自动以缩略图网格卡片展示给用户，**不要**再调用 `render_card`。

#### 3) `fetch_url`（`tools/fetch-url.ts`）

- **Endpoint**：`POST https://api.deepseek.com/v1/tools/fetch`，超时 `60_000` ms。
- **Wire 请求 / 响应**：`{ "url": "https://..." }` → `{ "title": "...", "content": "..." }`。
- **处理**：入参经 `validateHttpUrl` 校验（含禁私网/loopback）；输出 `# ${title}\n\nSource: ${url}\n\n${content}`（无 title 省略标题行，空正文返回清晰提示）；超长由 `tool-output-guard` 截断落盘。`details`：`{ url, title (≤240), contentLength }`。

#### 4) `ocr_document`（`tools/ocr-document.ts` + `file-sniff.ts`）

- **Endpoint**：`POST https://api.deepseek.com/v1/tools/ocr`（`multipart/form-data`），超时 `195_000` ms。
- **Wire 请求**：`FormData` **严格仅 2 字段**：`purpose`（`"text_recognition"` 默认 | `"rich_layout_recognition"`）与 `file`（`Blob` 带正确 MIME 与安全 ASCII 文件名 `document.${ext}`，其中扩展名经白名单校验）。
- **Wire 响应**：前导换行保活 + JSON `{ id, object: "ocr.result", created, purpose, page_count, pages: [{ index (0-based), text, finish_reason: "stop"|"length" }], usage }`，或 HTTP 200 内嵌 `{ error: { message, type, code } }`。
- **文件安全校验（`file-sniff.ts`）**：
  1. `toProjectRelativePath` + `policy.assertRead(rel)`；
  2. `readBinaryFile` 前先按规范化路径小写扩展名白名单校验：`.pdf`, `.doc`, `.docx`, `.ppt`, `.pptx`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff`；
  3. `stat` 校验存在、文件、`0 < size <= 100 * 1024 * 1024`；
  4. `readBinaryFile` 后复核大小，并校验魔数与扩展名族一致（`%PDF-`、OLE2 `D0 CF 11 E0 A1 B1 1A E1`、OOXML ZIP `PK\x03\x04`、`sniffImageMime`、BMP `BM`、TIFF `II*\0`/`MM\0*`），拒绝伪装扩展名的纯文本/配置/数据库文件；
  5. 零拷贝 `toBlobPart(bytes)` + 对应 MIME 构造 `Blob`，上传文件名用安全 ASCII `document.${ext}`（`basename`/`extname` 一律从 `utils/paths.ts` 引入）。
- **响应格式化**：
  - 优先检查 `body.error`；
  - `pages` 为空数组返回明确提示；`pages[].index`（0-based）按升序排列并以 1-based 显示页码（`page.index + 1`）；非字符串 `text` 按空串处理；
  - 单页直接返回正文，多页以 `## Page ${n} / ${total}` 分节；`finish_reason === "length"` 时在该页附加 `[Warning: page ${n} reached output length limit and may be incomplete]`；
  - `details`：`{ path: rel, purpose, pageCount, truncatedPages, usage? }`。

#### 5) `read_file` 二进制提示增强（`packages/core/src/plugins/fs/tools/read-file.ts`）

- 独立定义 `OCR_HINT_EXTENSIONS`（`pdf`, `doc`, `docx`, `ppt`, `pptx`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`, `tif`, `tiff`，不包含 `svg`/`ico`）。
- 对命中该集合的二进制文件附加条件式提示（`"If the \`ocr_document\` tool is available, you can use it to extract text from this file."`），保留既有图片 `render_card` 提示与 `details: { path, binary: true, image, size }` 结构不变。

---

## 4. 前端设计与产品化（`@spherse/app` / `@spherse/i18n` / `@spherse/presets`）

### 4.1 图搜缩略图网格卡片（`ImageSearchCard`）

- **类型与事件投影**：
  - `packages/app/src/features/chat/types.ts`：`ChatCard` 新增 `ImageSearchCard`（复用 `@spherse/core` `ImageSearchCardDetails`）。
  - `packages/app/src/features/chat/model/agent-event-parse.ts`：新增 `isImageSearchCardResultDetails(x)` 校验 `cardType === "image_search"`、`mode` 合法及 `items` 为数组。
  - `packages/app/src/features/chat/model/chat-tool-projection.ts`：`buildCardFromToolResult` 处理 `toolName === "image_search"`：逐项清洗，仅保留至少拥有一个合法 `http:`/`https:` 图片 URL（`thumbnailUrl`/`imageUrl`/`originUrl`）的条目（`pageUrl` 仅保留合法 `http:`/`https:`，否则置空并隐藏外链按钮），过滤后无条目返回 `undefined`。
  - `packages/app/src/features/chat/ToolCards.tsx`：分发 `card.type === "image_search"` → `<ImageSearchCardRenderer card={card} />`。
- **组件实现（`packages/app/src/features/chat/ImageSearchCard.tsx`）**：
  - 遵循 `packages/app/README.md` 全部规范：仅使用 Tailwind CSS v4 语义 token，无 `dark:`、无硬编码颜色、使用逻辑属性（`ms`/`me`/`ps`/`pe`/`start`/`end`/`text-start`）；
  - 抽取共用 `FallbackImage` 子组件：接受去重后的候选 URL 数组（缩略图按 `[thumbnailUrl, imageUrl, originUrl]`，弹窗按 `[imageUrl, originUrl, thumbnailUrl]`），`onError` 依次降级，候选切换时自动重置状态，全部失败时渲染语义化占位图标 + 提示文案；
  - 网格布局：`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2`，默认展示前 8 张，超出时提供展开/收起按钮；
  - 语义化无障碍结构：缩略图使用独立 `<button type="button">` 触发大图预览，卡片底部外链按钮为独立兄弟 `<button type="button">`（严禁嵌套按钮），图标按钮带 `aria-label` 与 `title`；外链点击前校验 `http:`/`https:` 并调用 `void bridge.openExternal(url).catch(() => {})`；
  - 大图预览使用现有 `Dialog`（已内置 `DialogPortal`），`DialogContent` 显式设 `sm:max-w-2xl`（覆盖默认 `sm:max-w-sm`），图片设 `max-h-[70vh] object-contain`，展示标题、摘要、来源站与「打开来源页」按钮。

### 4.2 `ToolItemView` 参数摘要与路径跳转增强

- `packages/app/src/features/chat/ToolItemView.tsx`：
  - `priorityKeys` 更新为 `["path", "url", "image_path", "image_url", "name", "content", "query", "message", "text", "file"]`；
  - 展开态中将 `key === "image_path"` 也纳入 `onNavigateToPath` 可点击路径跳转。

### 4.3 `AgentDialog` 权限面板分组与部分选中态（`tool-registry.ts` & `ToolPicker.tsx`）

- `tool-registry.ts`：将原 `tool.web_search` 替换为两个常规分组：
  1. `{ label: "tool.web_tools", hint: "tool.web_tools_hint", toolIds: ["web_search", "image_search", "fetch_url"] }`
  2. `{ label: "tool.ocr_document", hint: "tool.ocr_document_hint", toolIds: ["ocr_document"] }`
- `ToolPicker.tsx`：
  - 多工具分组区分三种状态：`all`（全部选中，`variant="default"`、`aria-pressed={true}`）、`partial`（部分选中如存量仅含 `web_search`，`variant="outline"` + `border-primary/50 bg-primary/10` 视觉标记与子集计数如 `1/3`、`aria-pressed="mixed"`，tooltip 补充部分启用说明）、`none`（未选中，`variant="outline"`、`aria-pressed={false}`）；
  - 点击交互维持 `toggleGroup` 既有语义：部分选中点一次补齐整组，全选后再点关闭整组。

### 4.4 预置模板与 i18n

- `packages/presets/templates/preset-agents/assistant.md`：在 `tools` 中加入 `image_search`、`fetch_url`、`ocr_document`。
- `packages/presets/skills/spherse-guide/SKILL.md`：同步更新工具能力表与联网/OCR 使用说明。
- `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`：
  - 全部新 key 保持单行双引号格式（满足 `check-i18n.mjs` 正则约束），`zh-CN.ts` 附完整 UI 上下文注释；
  - 新增 `tool.web_tools` / `tool.web_tools_hint`、`tool.ocr_document` / `tool.ocr_document_hint`、`tool.partial_hint`（部分启用提示）与 `chat.imageSearch*` 系列三语词条，移除无引用的旧 `tool.web_search` / `tool.web_search_hint`（如有需要先确认无残留引用）。

---

## 5. 影响面与验证计划

| Package / 目录 | 变更范围 | 测试与校验覆盖 |
|---|---|---|
| `@spherse/core` | `plugins/deepseek-tools/*`（替换 `plugins/web-search/`）、`plugins/group-tools.ts`、`plugins/fs/tools/read-file.ts`、`index.ts` | `deepseek-tools` 全套单测（`client` URL/私网/脱敏/超时、`file-sniff` 扩展名与魔数、`web_search`、`image_search` 文搜/图搜/裁剪/本地图/越界/48MiB 精确字节、`fetch_url`、`ocr_document` 仅 2 字段/前导换行/200 内嵌 error/1-based 分页与截断警告、通用无 Key 隐藏 decorator）；`group-tools.test.ts` + `group-tools.browser.test.ts`；`host/presets.test.ts`（含 `image_search`/`fetch_url`/`ocr_document`）；`plugins/tools/canonical-paths.test.ts`（含绝对/反斜杠/受保护路径/`deniedPaths`）；`plugins/tools/read-file.test.ts`；`exports.test.ts`；`architecture-boundaries.test.ts` |
| `@spherse/presets` | `templates/preset-agents/assistant.md`、`skills/spherse-guide/SKILL.md` | `packages/presets/__tests__/sync-templates.test.ts` + 模板构建同步 |
| `@spherse/i18n` | `locales/{zh-CN,zh-TW,en}.ts` | `npm run check:i18n` + `@spherse/i18n` 单测 |
| `@spherse/app` | `tool-registry.ts`、`ToolPicker.tsx`、`ToolItemView.tsx`、`types.ts`、`agent-event-parse.ts`、`chat-tool-projection.ts`、`ToolCards.tsx`、`ImageSearchCard.tsx` | `tool-registry.test.ts`、`ToolPicker` 部分选中态测试、`agent-event-parse.test.ts`、`chat-tool-projection.test.ts`、`ImageSearchCard.test.tsx`（网格渲染、展开收起、候选 URL 降级与破图占位、弹窗预览与外链跳转）、`ToolCards.test.tsx` |
| Docs | `docs/official/architecture/capabilities.md`、`docs/official/architecture/security.md`、`docs/official/architecture/theming.md`、`docs/dev/backlog.md` | `npm run check:docs` + 全量 `npm run verify` |
