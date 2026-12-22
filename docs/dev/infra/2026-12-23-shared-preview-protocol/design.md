# 抽取共享预览协议纯逻辑模块 `@spherse/sdk/preview`

> 日期：2026-12-23
> 类型：infra（Browser / Preview 架构收敛 4 步曲之 PR 1）
> 涉及包：`@spherse/sdk`、`@spherse/server`、`@spherse/browser`

## 1. 背景与目标

当前预览资源协议在两处独立实现并维护：

- `packages/server/src/routes/preview.ts`（212 行）
- `packages/browser/src/sandbox/opfs-preview.ts`（427 行）

两者原样重复维护了 31 种 MIME 白名单表、`parseRange`/`parseByteRange`、ETag 格式与 304 判定、HTML SDK 注入标签、SVG `Content-Security-Policy: sandbox`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-cache` 等整套协议逻辑，并且已经出现漂移（如 `server/routes/preview.ts` 缺失 `stat.isFile()` 目录校验与 HTML 缓冲大小上限）。

本 PR 作为 4 步收敛计划的第 1 步（零生命周期风险）：

1. 在零依赖的 `@spherse/sdk` 中新增 `./preview` 子路径（`packages/sdk/src/preview.ts`），作为双端预览协议纯逻辑的唯一权威来源（不触碰 `@spherse/core`，保持 `core` 作为纯粹 Agent 运行时；不触碰 `@spherse/sdk` 根入口及 `dist/browser.js` IIFE 产物）。
2. 保持「协议决策与 I/O 后端分离」：不把 `FsPort` 强塞进共享预览函数（避免破坏 Server 端对大音视频文件的 `fs.createReadStream(abs, { start, end })` 零缓冲流式返回）。
3. 将 `packages/server/src/routes/preview.ts` 与 `packages/browser/src/sandbox/opfs-preview.ts` 迁至 `@spherse/sdk/preview`，顺带补齐 Server 端 `stat.isFile()` 校验与双端统一的 `PREVIEW_MAX_HTML_BYTES`（10 MiB）HTML 缓冲上限（超过返回 `413`）。
4. 将后续 3 步（PR 2 主站 SW 收口单 OPFS 网关、PR 3 `BrowserLifecycleCoordinator` 生命周期收口、PR 4 `RuntimeWorker` 显式 6 态 FSM 重构）正式落盘至 `docs/dev/backlog.md`。

## 2. `@spherse/sdk/preview` 导出面设计

新增 `packages/sdk/src/preview.ts`，并在 `packages/sdk/package.json` 的 `exports` 中新增：

```json
"./preview": {
  "types": "./dist/preview.d.ts",
  "import": "./dist/preview.js"
}
```

导出符号（全 browser-safe、零外部依赖，仅依赖同包 `./meta.js` 与 `./inject-head-script.js`）：

| 符号 | 职责 |
|---|---|
| `PREVIEW_CONTENT_TYPES` | 31 种允许预览的扩展名 → MIME 映射表（`Readonly<Record<string, string>>`） |
| `PREVIEW_HTML_SANDBOX_CSP` | `"sandbox allow-scripts allow-forms"` |
| `PREVIEW_SVG_SANDBOX_CSP` | `"sandbox"` |
| `PREVIEW_MAX_HTML_BYTES` | `10 * 1024 * 1024`（10 MiB，HTML 读取与 SDK 注入前的缓冲上限） |
| `type PreviewByteRange` | `{ readonly start: number; readonly end: number }` |
| `resolvePreviewExtension(filePath)` | 按 `/` 或 `\` 末段提取扩展名，要求 `dotIdx > 0`（拒绝无点文件名与单点文件名如 `.html`），用 `Object.hasOwn` 命中 `PREVIEW_CONTENT_TYPES` 白名单（防原型链键绕过），返回 `PreviewExtension \| null` |
| `isPreviewHtmlExtension(ext)` | `ext === "html" \|\| ext === "htm"` |
| `isPreviewSdkRequest(relPath)` | 按 `/` 或 `\` 末段判断是否等于 `SDK_FILENAME` |
| `injectPreviewSdk(html)` | 封装 `injectHeadScript(html, '<script src="__spherse-sdk.js" data-spherse-sdk></script>', SDK_MARK)` |
| `parseByteRange(rangeHeader, fileSize)` | 校验 `Number.isSafeInteger(fileSize) && fileSize > 0`，解析标准单段 `bytes=start-end` / `bytes=start-` / `bytes=-suffix`，越界或非法返回 `null` |
| `formatPreviewEtag(size, mtime)` | 生成 `"${size}-${mtime}"` |
| `isPreviewNotModified(ifNoneMatch, etag)` | 支持 `string \| readonly string[] \| null \| undefined`，严格比对 `ETag`（与既有双端语义一致） |
| `decodePreviewRelPath(rawSegmentPath, urlEncoded?)` | 路径解码与剥离单层 `__ticket/<ticket>/` 前缀（拒绝非法 percent 编码与嵌套前缀；不还原已移除的 `__auth/` 前缀） |
| `hasEncodedPathSeparator(rawSegmentPath)` | 检测任意路径段中是否存在编码后的 `/` 或 `\`（解码异常段 `continue` 继续扫描后续段） |
| `buildPreviewSdkHeaders()` | SDK 脚本响应头 |
| `buildPreviewNotModifiedHeaders(etag)` | 304 响应头（统一含 `X-Content-Type-Options: nosniff`，不含 `Content-Type`） |
| `buildPreviewHtmlHeaders(ext, etag, options?)` | HTML 响应头（可选注入 `Content-Security-Policy: PREVIEW_HTML_SANDBOX_CSP`，Server 开启、Browser 沙盒 iframe 由外层 `sandbox` 属性控制） |
| `buildPreviewAssetHeaders(ext, etag, range?)` | 非 HTML 静态/媒体资源响应头（`range?: PreviewContentRange`，含 `totalSize`，输出 `Accept-Ranges: bytes`、SVG `CSP: sandbox` 以及 206 `Content-Range`/`Content-Length`） |

## 3. 消费方收敛

### 3.1 `packages/server/src/routes/preview.ts`

- 移除本地重复的 `CONTENT_TYPES`、`ALLOWED_EXTENSIONS`、`HTML_SANDBOX_CSP`、`SVG_SANDBOX_CSP`、`parseRange` 与手工拼接响应头代码，全部改用 `@spherse/sdk/preview`（向 `resolvePreviewExtension` 传入 `resolveOsPath` 后的 `absolutePath`）。
- `fs.stat(absolutePath)` 后、**在 304 判定之前且在 `try/catch` 之外**依次执行：
  1. `if (!stat.isFile()) throw notFound("Not found");`（阻断目录路径，包含非 HTML 目录如 `dir.svg` 的 `createReadStream` 异步 `EISDIR` 与 `If-None-Match` 误返 304）；
  2. `if (isHtml && stat.size > PREVIEW_MAX_HTML_BYTES)` 直接返回 `413 Payload Too Large`（`text/plain; charset=utf-8` + `X-Content-Type-Options: nosniff`），不缓冲全文也不对超限 HTML 返回 304。
- 非 HTML 大文件继续保持 `fs.createReadStream(absolutePath, { start, end })` 流式传输，零内存回退。

### 3.2 `packages/browser/src/sandbox/opfs-preview.ts`

- 移除本地重复的 `PREVIEW_CONTENT_TYPES`、`ALLOWED_EXTENSIONS`、`parseByteRange`、`decodePreviewRelPath`、`hasEncodedPathSeparator` 与重复响应头拼装，全部改用 `@spherse/sdk/preview`（原单测迁入 `packages/sdk/src/__tests__/preview.test.ts`，不再做冗余 re-export）。
- 在 `servePreviewResource` 的 `select` 回调中每次重置 `tooLarge = false`，并在 `isPreviewNotModified` 之前先校验 `isHtml && meta.size > PREVIEW_MAX_HTML_BYTES` → 置 `tooLarge = true` 并返回 `"skip"`（不读盘进入内存）；读取返回后先判 `if (tooLarge)` 返回 `413`，再判 `304`。
- 暂不改动 `readOpfsPreviewResource` 与 `sw/index.ts`（留待 PR 2 彻底移除）。

## 4. 验证计划

1. 新增 `packages/sdk/src/__tests__/preview.test.ts`（零 `node:*` 导入）：覆盖 31 种 MIME、扩展名边界（无点/单点/大写/原型链键）、`parseByteRange` 全分支（含 `0`/`NaN`/负数）、ETag/304、`decodePreviewRelPath`（仅 `__ticket/`）/`hasEncodedPathSeparator`、`injectPreviewSdk` 与 4 个响应头构造器。
2. `packages/server/src/__tests__/preview.test.ts` 新增：
   - 非 HTML 目录（如 `dir.svg`）与 HTML 目录（`dir.html` 且携带 `If-None-Match`）均返回 `404` 且不调用 `fs.readFile`；
   - 超出 `PREVIEW_MAX_HTML_BYTES` 的 HTML 返回 `413` 且不调用 `fs.readFile` 缓冲全文。
3. `packages/browser/src/__tests__/opfs-preview.node.test.ts` 新增超限 HTML 返回 `413` 断言，保持既有断言全绿。
4. 运行全量 `npm run verify` 与 `npm run check:bundle -- --strict`。
