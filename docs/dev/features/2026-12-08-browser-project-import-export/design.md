# Design: Browser Surface 项目导入与导出（ZIP）

- 日期：2026-12-08
- 状态：implemented（已完成全部实现、subagent code review 及反馈修复、全量 verify 与 Browser Playwright E2E 验证）
- 分支：`feat/browser-project-import-export-8d3e`（基于 `origin/dev` `4fb90e2d`）
- 关联：
  - [ADR-0020](../../decisions/0020-unified-surface-feature-gate.md)（三端术语统一为 `Surface` 与四维 Feature Gate）
  - [ADR-0022](../../decisions/0022-jsonl-session-memory-storage.md)（Session 与长期记忆统一基于 `FsPort` JSONL 存储）
  - [2026-12-06-browser-marketplace](../2026-12-06-browser-marketplace/design.md)（browser-safe `fflate` ZIP 安全解压与 OPFS 项目安装底座）

---

## 1. 背景与目标

### 1.1 现状

1. PR #208 已将 Desktop 与 Browser 的会话（`.spherse/agents/{slug}/sessions/{sessionId}/meta.json` + `*.jsonl`）及长期记忆（`.spherse/agents/{slug}/memory/core.md` + `entries.jsonl`）彻底统一到 `FsPort` JSONL 文件存储，移除原生 SQLite 与 IndexedDB 运行时存储。这意味着 Browser OPFS 中的项目目录与 Desktop 磁盘项目目录 **100% 同构**，导入/导出 `.zip` 天然无损包含全部项目文件、Agent 配置、聊天记录、记忆、触发器、技能、活网页数据、主题、附件与生图。
2. PR #203 已在 `@spherse/core` 落地基于 `fflate` 的安全 ZIP 解压原语（`parseSingleRootZip`、`extractArchiveToFsPort`、`PROJECT_ZIP_LIMITS`）及 `BrowserProjectRegistry.installFromZip`。
3. 当前 Browser surface 只能通过新建空项目或项目市场安装获取项目，无法导入用户本地 `.zip` 项目包，也无法将 OPFS 中的项目导出为 `.zip` 备份或迁移至 Desktop / 另一浏览器。

### 1.2 本期目标

1. **核心层 ZIP 能力扩展（`@spherse/core`，browser-safe）**：
   - 新增本地项目 ZIP 安全解析 `parseLocalProjectZip`（基于内部原语 `parseProjectZipArchive`）：复用现有 `fflate` 16 KB 分片流式解压与 `PROJECT_ZIP_LIMITS` 限额防护，补齐本地用户压缩包兼容（忽略 `__MACOSX/`、`.DS_Store`、`Thumbs.db`；自动剥离单一顶层目录，兼容无顶层目录的平铺 zip 及 Windows `\` 分隔符），并**严格校验 `.spherse/project.yaml` 存在且为合法 YAML 对象**（缺失抛 `ProjectConfigNotFoundError`，畸形 YAML 抛 `ValidationError`），提取 `projectName`。
   - 新增流式打包原语 `packFsPortToZip` 与业务入口 `exportProjectZip`：使用 `fflate` 流式 `Zip` + `ZipDeflate` / `ZipPassThrough` 逐文件读取 `FsPort` 并压入 zip 流（释放每文件缓冲、在文件间自然让出事件循环、跳过内部瞬时临时文件与 Skill 暂存目录、容错并发删除的文件/目录、对已压缩媒体用 `ZipPassThrough` 零再压缩、保留空目录与顶层目录项）。
   - 提供跨平台安全的顶层目录名/文件名规范化函数 `sanitizeZipRootFolderName`；加固 `ProjectConfigStore.read()` 对非字符串/空白 `id` 的自动重生成。
2. **契约层与 Browser 运行时扩展（`@spherse/contracts`、`@spherse/browser`）**：
   - 在 `@spherse/contracts` 新增 `project-zip.ts`（导出 `MAX_PROJECT_ZIP_BYTES` 与结构化错误码 `PROJECT_ZIP_ERROR_CODES`）及 `browser.importProject` RPC 契约，避免 `@spherse/app` 运行时 import `@spherse/core`（保护 `@spherse/web` 与 `@spherse/desktop` renderer 构建）。
   - 在 `BrowserProjectRegistry` 中：
     - 解耦 `reserveInstallTarget` 的 `displayName` 与 `dirName` 避让逻辑，修复纯中文/非 ASCII 项目名误改名（`-2`）及 `dirName` 退化为 `"2"` 的既有缺陷（有意同步改进 `marketplace.installProject` 对孤儿目录仅避让目录名、不强改显示名，同步更新 `marketplace.browser.test.ts`）；
     - 校验 `project.yaml` 的 `id` 合法性（匹配 `/^[A-Za-z0-9_-]{1,64}$/` 且不等于 `GLOBAL_BUS_PROJECT_ID`），非法或冲突一律自动重生成；
     - 修复 `persist` 写入失败回滚竞争：落盘成功后再更新 `this.entries`；
     - 新增 `importFromZip(zipBytes, options?)`：按 `project.yaml.name > zip 顶层目录名 > .zip 文件名（去后缀） > "project"`（清洗控制字符并截断至 64 码点）确定候选名，重名追加 `-2`..`-100` 并同步回写 `project.yaml.name`，全量失败回滚，统一以 `isQuotaExceededError` 映射 `QUOTA_EXCEEDED` 为 `RpcAppError`。
   - 在 `packages/browser/src/storage-scope.ts` 抽共享 `opfsStorageScope()`；新增 `packages/browser/src/project-export.ts` 实现 `exportBrowserProjectZip`（段级校验 OPFS 路径、只读存在性校验、流式打包为 `Blob`），经 `BrowserHostBridge.saveBlob`（挂载 `document.body` 兼容 Firefox）下载。
   - 在 `packages/browser/src/worker/rpc-app.ts` 接线 `importProject`。
3. **共享前端 UI、4D Feature Gate、HostBridge 与三语 i18n（`@spherse/app`、`@spherse/i18n`）**：
   - `feature-registry.ts` 新增 `BROWSER_ONLY` 特性：`project-zip-import`（`requiresRuntime: ["browser.importProject"]`）与 `project-export`。
   - `ProjectHostApi` 新增可选方法 `importProjectZip?` / `exportProjectZip?`，对 `desktop` / `web` 零影响。
   - UI 入口精确落位：
     - [`ProjectSwitcher.tsx`](../../../../packages/app/src/features/project-panel/ProjectSwitcher.tsx) 项目菜单中：**「导出项目」位于「设置」下方**；**「从 zip 导入」位于「添加项目」分组中**；
     - [`OnboardingPage.tsx`](../../../../packages/app/src/features/onboarding/OnboardingPage.tsx) 零项目引导页中：在 `browser` surface 展示**「从 zip 导入项目」**入口卡片（`ActionCard` 支持 `disabled`）。
   - 新增 13 个三语 i18n key（含 loading 提示），通过 `npm run check:i18n`。

### 1.3 非目标（明确不做）

- 不在 `desktop` / `web` surface 开放上述两个入口（桌面端已有「打开项目文件夹」和本地文件夹打开）。
- 不把老版本 Desktop 遗留 SQLite `sessions.db` / `memory.db` 迁移进浏览器（继续由 `isBrowserIgnoredProjectEntry` 跳过；新版 JSONL `sessions/` 与 `memory/entries.jsonl` 原样导入/导出即完全可用）。
- 不修改 `@spherse/rpc` 公共帧序列化协议。

---

## 2. 核心层设计（`@spherse/core`）

### 2.1 `parseProjectZipArchive`（内部）与 `parseLocalProjectZip`（导出）

内部原语 `parseProjectZipArchive(zipBytes, limits, options)` 位于 `packages/core/src/utils/zip.ts`；业务入口 `parseLocalProjectZip` 位于 `packages/core/src/store/project-zip.ts`。保留 `parseSingleRootZip` 与 `parseMarketplaceProjectZip` 签名与语义不变，避免影响 Skill 与项目市场既有约束。

#### 路径规范化与 OS 垃圾过滤规则

对 zip 内每个条目 `file.name`：

1. **安全拒绝**（同 `parseSingleRootZip`，任何违规立即置 `abortError` 抛 `ValidationError`）：
   - 空串、含 `\0`、前导 `/` 或 `\`、Windows 盘符前缀 `/^[a-zA-Z]:/`；
   - 按 `[/\\]` 拆段，任意段为 `".."` 拒绝（防 zip-slip）；
2. **分隔符统一与段校验**：
   - 将 `\` 统一规范化为 `/`（兼容 Windows PowerShell `Compress-Archive` 等工具生成的 zip）；
   - 去除末尾单个 `/` 判定 `isDir`；空路径拒绝；
   - 拆段后任意段为空（`a//b`）或 `"."` 拒绝。
3. **OS 垃圾条目静默跳过（在顶层目录统计与 `file.start()` 之前）**：
   - 路径等于 `"__MACOSX"` 或以 `"__MACOSX/"` 开头；
   - 末段文件名为 `".DS_Store"` 或不区分大小写的 `"thumbs.db"`。
4. **`skipEntry` 提前跳过（文件与目录统一适用，同 `parseSingleRootZip`，不调用 `file.start()`）**：
   - 若 `skipEntry(normalizedPath)` 返回 `true`（平铺 zip 形态），或 `parts.length >= 2 && parts[0] !== ".spherse" && skipEntry(parts.slice(1).join("/"))` 返回 `true`（单顶层目录形态），跳过不解压、不记录。
5. **限额与冲突检查**：
   - 沿用 `PROJECT_ZIP_LIMITS`（100 MB 压缩包 / 5000 条目 / 50 MB 单文件 / 250 MB 总展开）、EOCD 条目数校验（`entryCount` 计数所有遍历到的原始条目，确保截断包检测 `entryCount === expectedEntries` 不受 OS 垃圾/skip 过滤影响）、压缩算法仅允许 0 / 8、16 KB 分片 `push`、内存阶段 file-vs-dir 与重复路径冲突检测。

#### 顶层目录剥离与 `.spherse/project.yaml` 严格校验

分片解压完成后，基于收集到的非垃圾条目集合（`rawFiles`、`rawDirs`、`rawFilePaths`、`topLevelNames`、`hasRootFile`）判定形态：

1. **平铺形态**：若 `rawFilePaths.has(".spherse/project.yaml")` → **不剥离顶层目录**（防止仅含 `.spherse/` 的平铺包被误剥离 `.spherse`），`folderName = ""`。
2. **单顶层目录形态**：否则，若 `!hasRootFile && topLevelNames.size === 1`：
   - 取出唯一顶层目录 `top`，**先检查** `rawFilePaths.has(`${top}/.spherse/project.yaml`)`；
   - 若不存在 → 立即抛 `ProjectConfigNotFoundError("project package is missing .spherse/project.yaml")`（避免仅含 `.spherse/` 而无 `project.yaml` 的压缩包被误判为非法文件夹名 `ValidationError`）；
   - 若存在 → 将所有条目剥离 `${top}/` 前缀；仅当 `top.trim()` 满足合法非点号文件夹名规则时保留为 `folderName`，否则置 `folderName = ""` 交由下游回落到 `project.yaml.name` / `.zip` 文件名 / `"project"`。
3. **其余形态**（多顶层目录且根无 `.spherse/project.yaml`、全为垃圾条目等）→ 抛 `ProjectConfigNotFoundError("project package is missing .spherse/project.yaml")`。

#### `project.yaml` 预校验与名称提取（`parseLocalProjectZip`）

```ts
export interface LocalProjectArchive extends SafeZipArchive {
  readonly projectName?: string;
}

export function parseLocalProjectZip(
  zipBytes: Uint8Array,
  options?: { skipEntry?: (relPath: string) => boolean },
): LocalProjectArchive
```

- 将 `.spherse/project.yaml` 解码为 UTF-8 并 `YAML.parse`：
  - 若 YAML 语法无效、解析结果为 `null` / 非对象 / 数组 → 抛 `ValidationError("project.yaml is empty or invalid")`（触碰 OPFS 前即快速失败）。
  - 若 `typeof parsed.name === "string" && parsed.name.trim().length > 0`，将 `projectName` 设为 `parsed.name.trim()`。

#### `ProjectConfigStore.read()` `id` 加固

在 `packages/core/src/store/project-config.ts` 中，把 `if (!this.config.id)` 加固为 `if (typeof this.config.id !== "string" || !this.config.id.trim())`，防止非字符串 YAML `id` 绕过补种。

### 2.2 `packFsPortToZip` 与 `exportProjectZip`

#### 顶层目录名/文件名规范化（`sanitizeZipRootFolderName`）

```ts
export function sanitizeZipRootFolderName(name: string): string
```

处理顺序（规避截断引入尾随空白/点号、Emoji 代理对拆断与 `CON.foo` 漏判）：

1. 替换 `[/\\:*?"<>|\x00-\x1f\x7f]+` 为 `"-"`；
2. 折叠连续空白为单个空格；
3. 按 Unicode 码点截断至最多 80 字符：`Array.from(s).slice(0, 80).join("")`；
4. **截断之后**去除首尾空白与点号：`replace(/^[\s.]+|[\s.]+$/g, "")`；
5. 若为空或命中 Windows 保留设备名 `/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i`，回退 `"project"`；
6. 保留中文/Unicode/Emoji，返回值恒满足 `assertValidArchiveFolderName`，确保导出包可 100% 重导入。

#### 导出排除规则（内部 `isProjectExportSkippedEntry`）

位于 `packages/core/src/store/project-zip.ts`（不从 `@spherse/core` 根入口多余导出，满足仓库导出规范）：

- 任意文件以 `.spdata.tmp`、`.spmeta.tmp`、`.sptrim.tmp`、`.spmem.tmp` 结尾；
- `.spherse/` 下名为 `.tmp-skill-install-*` 或 `.tmp-skill-backup-*` 的目录。

#### 流式打包实现（`packFsPortToZip`）

```ts
export interface PackFsPortToZipOptions {
  readonly rootFolderName: string;
  readonly skipEntry?: (relPath: string, isDirectory: boolean) => boolean;
}

export async function packFsPortToZip(
  fsPort: FsPort,
  options: PackFsPortToZipOptions,
): Promise<Uint8Array>
```

- 入口用 `assertValidArchiveFolderName(options.rootFolderName, "project export")` 校验顶层目录名；
- 使用 `fflate` 流式 `new Zip((err, chunk, final) => ...)`（纯 JS，无 Blob Worker CSP 风险）：
  - 先写入显式顶层目录项 `${root}/`（`ZipPassThrough` 空数据）；
  - 递归 `fsPort.readdir`（按 `name` 字典序排序，保证输出确定性）；非根路径 `readdir` 遇到 `isMissingFileError(err)` 静默跳过（容忍并发删/重命名目录）；
  - 逐文件调用 `await fsPort.readBinaryFile(relPath)`（遇到 `isMissingFileError(err)` 静默跳过），立即通过 `ZipPassThrough`（已压缩扩展名：`png`, `jpg`, `jpeg`, `webp`, `gif`, `mp4`, `m4v`, `webm`, `mov`, `mp3`, `aac`, `m4a`, `ogg`, `opus`, `woff2`, `zip`, `gz`, `br`, `7z`, `pdf`）或 `ZipDeflate({ level: 6 })` 推入流并 `push(bytes, true)`，原始字节随即脱离引用释放，文件间经 `await` 自然让出事件循环避免阻塞 UI；
  - 对空目录（递归后无保留子条目）写入显式空目录项 `${root}/${relPath}/`；
  - 调用 `zip.end()`，合并输出 chunk 返回 `Uint8Array`。

#### `@spherse/core` 根入口导出面增量

严格遵守「只导出外部实际使用的符号」红线：
- `packages/core/src/index.ts` 新增导出：`parseLocalProjectZip`、`exportProjectZip`、`sanitizeZipRootFolderName`；
- `ProjectConfigNotFoundError` 已有 `@spherse/core/errors` 子路径导出，消费方直接从 `@spherse/core/errors` 导入，不在根入口重复导出；
- `isProjectExportSkippedEntry` 仅包内使用，不从根入口导出；
- 同步更新 `packages/core/src/__tests__/exports.test.ts`。

---

## 3. 契约层与 Browser 运行时设计（`@spherse/contracts` & `@spherse/browser`）

### 3.1 契约扩展（`@spherse/contracts`）

1. 新增 `packages/contracts/src/project-zip.ts` 并在 `packages/contracts/src/index.ts` 全集导出：
   ```ts
   export const MAX_PROJECT_ZIP_BYTES = 100 * 1024 * 1024;

   export const PROJECT_ZIP_ERROR_CODES = {
     FILE_TOO_LARGE: "file_too_large",
     MISSING_PROJECT_CONFIG: "missing_project_config",
     QUOTA_EXCEEDED: "quota_exceeded",
   } as const;

   export type ProjectZipErrorCode =
     (typeof PROJECT_ZIP_ERROR_CODES)[keyof typeof PROJECT_ZIP_ERROR_CODES];
   ```
   - 配套单测断言 `MAX_PROJECT_ZIP_BYTES === PROJECT_ZIP_LIMITS.maxZipBytes`，保证与 `@spherse/core` 恒一致且让 `@spherse/app` 零运行时依赖 `@spherse/core`。
2. 在 `packages/contracts/src/rpc-methods.ts` 新增 `browser.importProject`：
   ```ts
   "browser.importProject": {
     params: Type.Object({
       file: Type.Unknown(),
       filename: Type.Optional(Type.String()),
     }),
     result: Type.Object({
       projectId: Type.String(),
       projectRoot: Type.String(),
       name: Type.String(),
     }),
   },
   ```
3. 同步更新 `packages/rpc/src/__tests__/method-result-samples.ts` 与 `packages/rpc/src/__tests__/method-schema-map.test.ts`（`BROWSER_ONLY` 新增 `"browser.importProject"`，总数 +1）。

### 3.2 `BrowserProjectRegistry` 升级（`packages/browser/src/worker/registry.ts`）

#### 1) 解耦 `reserveInstallTarget` 的名称与目录避让

- 拆分为 `reserveDisplayName(baseName)` 与 `reserveFreeDirName(baseName)`；若 `reserveFreeDirName` 抛错则立即释放已预订的 `displayName`。
- 行为变化（有意改进）：
  - 已有 `"我的世界"`（`dirName="project"`）时再导入 `"另一个世界"`，新项目保持显示名 `"另一个世界"` 且 `dirName="project-2"`；
  - 存在孤儿 OPFS 目录 `projects/demo-world` 但注册表尚无 `"demo-world"` 时，市场安装或本地导入仍会避让孤儿目录落盘到 `projects/demo-world-2`，而显示名保持 `"demo-world"`（并发第二个才为 `"demo-world-2"` / `projects/demo-world-3`）；同步更新 `packages/browser/src/__tests__/marketplace.browser.test.ts` 对应断言。

#### 2) 合法 `projectId` 校验与冲突重生成

- 新增 `isValidProjectId(id: unknown): id is string`：要求 `typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id) && id !== GLOBAL_BUS_PROJECT_ID`；
- 在 `doOpen` 中将 `while (this.isProjectIdConflict(projectId, entry.dirName))` 升级为 `while (!isValidProjectId(projectId) || this.isProjectIdConflict(projectId, entry.dirName))`，彻底隔离不受信任 zip 中含 `:` / `/` / `..` / `__global__` / 非字符串的恶意或损坏 `id`。

#### 3) 修复 `persist` 写入失败回滚竞争

- `persist` 新增原子落盘变体（或在 `persistChain` 内先用 `nextProjects` 写 `writeOpfsJson`，成功后再应用 `commit` 更新 `this.entries`），避免失败写入期间被并发请求把未落盘条目刷进 `spherse-registry.json`。

#### 4) 新增 `importFromZip` 与共用安装流程 `installArchive`

- 清洗候选名 `normalizeProjectDisplayName(raw: string): string`：剔除/折叠 `[\x00-\x1f\x7f]+` 与首尾空白，按码点截断至 64 字符（与 `browser.createProject` 的 `maxLength: 64` 对齐）。
- `importFromZip(zipBytes: Uint8Array, options?: { filename?: string }): Promise<{ projectRoot: string; projectId: string; name: string }>`：
  1. `parseLocalProjectZip(zipBytes, { skipEntry: isBrowserIgnoredProjectEntry })`；
  2. 候选名优先级：`archive.projectName` > `archive.folderName` > 剥离路径与末尾 `.zip`（不区分大小写）的 `options?.filename` > `"project"`，经 `normalizeProjectDisplayName` 清洗；
  3. 走 `installArchive(archive, baseName, { syncConfigName: true })`：
     - 预订 `{ displayName, dirName }` → `OpfsFsPort.open` → `extractMarketplaceProjectArchive` → `ensureOpen`；
     - 若 `syncConfigName` 且 `record.handle.project.config.get().name !== displayName`，调用 `config.write({ ...current, name: displayName })` 同步 `project.yaml.name`；
     - `persistAppend(record.entry)` 落盘注册表（成功后再推入 `this.entries`）；
     - 任一步骤异常：清理 `records`、`closeProject`、`fsPort.destroy()`；使用统一的 `isQuotaExceededError(err)`（检查 `(err as { name?: unknown } | null)?.name === "QuotaExceededError"`）直接抛 `new RpcAppError(RpcErrorCode.AppInvalidState, "Browser storage quota exceeded", { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED })`；`finally` 释放预订。

### 3.3 `browserProjectsGroup` 与 `rpc-app.ts` 接线

- `packages/browser/src/worker/methods/browser-projects-group.ts`：
  - 新增 `"browser.importProject"` 方法：
    - 校验 `params.file instanceof Blob`；
    - 前置与读取后双重校验 `size === 0` / `> MAX_PROJECT_ZIP_BYTES`（超限抛带 `{ code: PROJECT_ZIP_ERROR_CODES.FILE_TOO_LARGE }` 的 `RpcAppError(RpcErrorCode.InvalidParams, ...)`）；
    - 文件名回退：`typeof params.filename === "string" ? params.filename : params.file instanceof File ? params.file.name : undefined`；
    - 异常归类：`ProjectConfigNotFoundError` → `RpcAppError(RpcErrorCode.InvalidParams, err.message, { code: PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG })`；`isQuotaExceededError(err)` → `RpcAppError(RpcErrorCode.AppInvalidState, ..., { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED })`。
- `packages/browser/src/worker/rpc-app.ts`：
  - 在 `attachAppRpc` 的 `config` 注入 `importProject: (zipBytes, options) => registry.importFromZip(zipBytes, options)`。
- 同步更新 `packages/browser/src/__tests__/host-groups.node.test.ts`（`registryPort()`、方法列表、6 个 browser-only 方法断言与新增导入用例）。

### 3.4 Browser 导出与 `BrowserHostBridge`

- 在 `packages/browser/src/storage-scope.ts` 新增 `opfsStorageScope(): string`（`packages/browser/src/worker/opfs-json.ts` 复用该函数，消除主线程反向 import `worker/`）。
- 新增 `packages/browser/src/project-export.ts`：
  - `exportBrowserProjectZip(projectId, getProjectInfo)`：
    1. 调 `getProjectInfo(projectId)` 获取 `{ name, rootPath }`；
    2. 将 `rootPath` 拆段校验，严格匹配 `[...scopeSegments, "projects", dirName]` 且 `dirName` 非空、不为 `.`/`..`、不含 `\`（禁止 `startsWith` 前缀判断）；
    3. 先经 `navigator.storage.getDirectory()` 以 `{ create: false }` 逐段探测目录存在性（绝不因异常路径新建空目录），再 `OpfsFsPort.open(storeKeyPrefix)`；
    4. `const rootFolderName = sanitizeZipRootFolderName(info.name)`；
    5. `const zipBytes = await exportProjectZip(fsPort, { rootFolderName })`；
    6. 返回 `{ filename: `${rootFolderName}.zip`, blob: new Blob([zipBytes as Uint8Array<ArrayBuffer>], { type: "application/zip" }) }`。
- `packages/browser/src/host-bridge-browser.tsx`：
  - 提取 `saveBlob` 为局部函数（创建 `<a>` 后先 `document.body.appendChild(anchor)`，再 `.click()` 并 `.remove()`，兼容 Firefox）；
  - `project.importProjectZip(file)` 调 `typed.call("browser.importProject", { file, filename: file.name })`，返回 `{ projectId: result.projectId }`；
  - `project.exportProjectZip(projectId)` 调 `exportBrowserProjectZip` 后调 `saveBlob(filename, blob)`，返回 `{ filename }`。

---

## 4. 前端 UI、4D Feature Gate、HostBridge 与 i18n 设计（`@spherse/app` & `@spherse/i18n`）

### 4.1 4D Feature Gate（`packages/app/src/lib/feature-registry.ts`）

```ts
"project-zip-import": {
  surfaces: BROWSER_ONLY,
  requiresRuntime: ["browser.importProject"],
},
"project-export": {
  surfaces: BROWSER_ONLY,
},
```

- 零直接访问 `bridge.surface`，满足 `feature-gate.structure.test.ts`；
- 同步更新 `packages/app/src/lib/feature-registry.test.ts` 的 `BROWSER_ENABLED`。

### 4.2 HostBridge（`packages/app/src/lib/host-bridge.ts`）

在 `ProjectHostApi` 增加可选方法（不影响 `desktop` / `web` 实现与既有 mock）：

```ts
importProjectZip?(file: File): Promise<{ projectId: string }>;
exportProjectZip?(projectId: string): Promise<{ filename: string }>;
```

- 失败约定：`importProjectZip` 在已知业务错误（文件过大、缺少 `project.yaml`、配额不足）时 reject 携带 `{ data: { code: ProjectZipErrorCode } }`（`RpcCallError` 或等价对象）或 `{ code: ProjectZipErrorCode }`，由 `useProjectZipActions` 通过统一提取函数 `extractErrorCode(err)` 读取，避免强耦合单一错误类。

### 4.3 动作封装 Hook（`packages/app/src/features/project-panel/use-project-zip-actions.ts`）

- 导出 `{ importing, exporting, handleImportZipFile, handleExportProject }`；
- 能力守卫：`if (!bridge.project?.importProjectZip || importingRef.current) return;` / `if (!bridge.project?.exportProjectZip || exportingRef.current) return;`；
- 进度反馈：导入与导出进行中显示 `toast.loading(...)`，完成后以同一 `toastId` 更新为 `toast.success` / `toast.error`；
- `handleImportZipFile(file: File)`：
  - 客户端前置检查 `file.size > MAX_PROJECT_ZIP_BYTES`（从 `@spherse/contracts` 导入，零 `@spherse/core` 运行时依赖）；
  - 调 `bridge.project.importProjectZip(file)`，校验返回 `result?.projectId`；
  - `await useAppStore.getState().refreshProjects(bridge)` → 查找 `imported = useAppStore.getState().projects.get(result.projectId)`；
  - `toast.success(t("project-panel.importZipSuccess"), { id: toastId })`（即使组件已卸载也完成刷新与提示）；
  - 若 `mountedRef.current && imported`：`await useAppStore.getState().setActiveProject(bridge, result.projectId)` 并 `navigate(buildProjectRoute(result.projectId, imported.lastRoute))`；
  - 失败按 `extractErrorCode(err)` 映射精准文案（`file_too_large` / `missing_project_config` / `quota_exceeded`），兜底 `project-panel.importZipFailed`。

### 4.4 UI 落位

1. **[`ProjectSwitcher.tsx`](../../../../packages/app/src/features/project-panel/ProjectSwitcher.tsx)**：
   - 活动项目操作区（紧接「设置」`DropdownMenuSub` 下方、`openProjectFolderEnabled` 上方）：`projectExportEnabled` 门控渲染「导出项目」菜单项；
   - 「添加项目」`DropdownMenuGroup` 内（位于「市场」与「本地」之下）：`projectZipImportEnabled` 门控渲染「从 zip 导入」菜单项（带 `ArchiveIcon`）；
   - 隐藏 `<input ref={zipInputRef} type="file" accept=".zip,application/zip,application/x-zip-compressed" className="hidden" ... />` 放在 `<DropdownMenu>` 外部，读取后立即清空 `e.target.value = ""`。

2. **[`OnboardingPage.tsx`](../../../../packages/app/src/features/onboarding/OnboardingPage.tsx)**：
   - 新增 `const zipImportEnabled = useFeature("project-zip-import");`；
   - 为 `ActionCard` 补 `disabled?: boolean` prop；
   - 仅当 `zipImportEnabled` 为 true 时渲染「从 zip 导入项目」卡片，网格根据卡片总数（1 / 2 / 3）自适应列数（`sm:grid-cols-1` / `sm:grid-cols-2` / `sm:grid-cols-3`）；复用 `useProjectZipActions().handleImportZipFile` 与隐藏 `<input type="file">`。

### 4.5 三语 i18n Key 清单（`packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`）

| Key | zh-CN | zh-TW | en | 插值变量 |
|---|---|---|---|---|
| `project-panel.exportProject` | 导出项目 | 匯出專案 | Export Project | — |
| `project-panel.exportProjectLoading` | 正在导出项目… | 正在匯出專案… | Exporting project… | — |
| `project-panel.exportProjectSuccess` | 项目已导出：{filename} | 專案已匯出：{filename} | Project exported: {filename} | `{filename}` |
| `project-panel.exportProjectFailed` | 导出项目失败：{message} | 匯出專案失敗：{message} | Failed to export project: {message} | `{message}` |
| `project-panel.openProjectMenu.importZip` | 从 zip 导入 | 從 zip 匯入 | Import from ZIP | — |
| `project-panel.importZipLoading` | 正在导入项目… | 正在匯入專案… | Importing project… | — |
| `project-panel.importZipSuccess` | 项目导入成功 | 專案匯入成功 | Project imported | — |
| `project-panel.importZipTooLarge` | 压缩包体积超过 100 MB 限制 | 壓縮檔大小超過 100 MB 限制 | ZIP file exceeds the 100 MB limit | — |
| `project-panel.importZipMissingConfig` | 压缩包内缺少 .spherse/project.yaml，不是有效的 Spherse 项目 | 壓縮檔內缺少 .spherse/project.yaml，不是有效的 Spherse 專案 | ZIP archive is missing .spherse/project.yaml and is not a valid Spherse project | — |
| `project-panel.importZipQuotaExceeded` | 浏览器本地存储空间不足，无法导入该项目 | 瀏覽器本機儲存空間不足，無法匯入該專案 | Browser storage quota exceeded while importing project | — |
| `project-panel.importZipFailed` | 导入项目失败：{message} | 匯入專案失敗：{message} | Failed to import project: {message} | `{message}` |
| `onboarding.action.importZip` | 从 zip 导入项目 | 從 zip 匯入專案 | Import project from ZIP | — |
| `onboarding.desc.importZip` | 选择本地 Spherse 项目 .zip 压缩包并导入到浏览器 | 選擇本機 Spherse 專案 .zip 壓縮檔並匯入到瀏覽器 | Select a local Spherse project .zip archive to import into the browser | — |

---

## 5. 测试与文档同步计划

1. **`@spherse/core`**：`zip.test.ts`、`exports.test.ts`、`project-config.test.ts`（`parseLocalProjectZip`、流式 `packFsPortToZip` / `exportProjectZip`、`sanitizeZipRootFolderName`、非字符串 `id` 补种）。
2. **`@spherse/contracts` & `@spherse/rpc`**：`MAX_PROJECT_ZIP_BYTES === PROJECT_ZIP_LIMITS.maxZipBytes` 对账测试、`method-schema-map.test.ts`、`method-result-samples.ts`。
3. **`@spherse/browser`**：
   - `host-groups.node.test.ts`（更新 `browserProjectsGroup` 契约与 `browser.importProject` 全边界用例）；
   - `marketplace.browser.test.ts`（更新孤儿目录解耦避让断言）；
   - `project-import-export.browser.test.ts`（真实 Chromium OPFS + `BrowserRpcApp`：含聊天记录/记忆/文件的导出→重导入 round-trip、macOS `__MACOSX` 包、平铺包、Windows `\` 分隔符、中文名不误冲突、非法 `project.yaml.id` 重生成、缺 `project.yaml` 拒绝且 OPFS 零残留）。
4. **`@spherse/app`**：`feature-registry.test.ts`、`ProjectSwitcher.test.tsx`、`OnboardingPage.test.tsx`。
5. **Browser Playwright E2E**（`packages/browser/e2e/browser-runtime.spec.ts`）：创建项目 → 写文件 → 项目菜单「导出项目」→ 项目菜单「从 zip 导入」→ 自动切换并验证文件内容可读。
6. **文档同步（`doc-sync` skill）**：同步 `docs/official/project-structure.md`、`docs/official/data-conventions.md`、`docs/official/architecture/frontend.md`、`packages/core/README.md`、`docs/dev/backlog.md` 等受影响文件。
