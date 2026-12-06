# Design: Browser Surface 开放 Skill / Prompt / Project Marketplace 与跨端实现统一

- 日期：2026-12-06
- 状态：reviewed（已完成 subagent design review 并收敛全部 Critical / Important / Medium / Minor 反馈，待用户最终确认进入实现）
- 分支：`feat/browser-marketplace-4c2f`（基于 `origin/dev` `cead2774`）
- 关联：
  - [ADR-0018](../../decisions/0018-rpc-method-group-components.md)（RPC 方法组组件化与两级挂载）
  - [ADR-0020](../../decisions/0020-unified-surface-feature-gate.md)（三端术语统一为 `Surface` 与四维 Feature Gate）
  - [2026-12-06-feature-gate-and-surface-infra](../../infra/2026-12-06-feature-gate-and-surface-infra/design.md)（4D Feature Gate 与 browser 待补功能清单）
  - [2026-08-24-skill-marketplace](../2026-08-24-skill-marketplace/design.md)（Skill Marketplace 原始设计）
  - [2026-10-11-prompt-template-marketplace](../2026-10-11-prompt-template-marketplace/design.md)（Prompt Marketplace 原始设计）

---

## 1. 背景与目标

### 1.1 现状与缺口

PR #200 收口四维 Feature Gate 后，`browser` surface（SharedWorker + OPFS/IndexedDB 纯浏览器本地版）上的三个市场目前全部被门控隐藏：

- `prompt-marketplace`：`SERVER_BACKED`（`desktop` / `web`），browser worker 未挂载 `marketplace.prompts`；
- `skill-marketplace`：`SERVER_BACKED`（`desktop` / `web`），browser worker 仅挂载了 `skills.listMarketplace`，缺少纯浏览器 zip 解压安装实现与 `skills.installMarketplace`；
- `project-marketplace`：`DESKTOP_ONLY`（`desktop`），browser worker 未挂载 `marketplace.projects` / `marketplace.installProject`，且 `ProjectMarketDialog` 强依赖 `bridge.project.selectDirectory()` 与桌面绝对路径 `destDir`。

同时，当前市场基础设施存在三项跨包结构性问题：

1. **ZIP 解压强耦合 Node 与 `adm-zip`**：`packages/core/src/node/node-skill-install.ts` 与 `packages/core/src/node/marketplace-project.ts` 使用 Node 专属 `adm-zip`、`os.tmpdir()` 与 `node:fs`，且缺乏 entry 数、单文件/总展开体积等 zip bomb 上限防护（见 `docs/dev/backlog.md` 基础设施项）。
2. **Marketplace HTTP 客户端与 RPC 组在 `server` 与 `browser` 间割裂/重复**：`packages/browser/src/worker/marketplace.ts` 已复制了一份 `packages/server/src/marketplace.ts` 的 manifest 拉取逻辑；`skills.installMarketplace`、`marketplace.projects`、`marketplace.installProject`、`marketplace.prompts` 滞留在 `packages/server/src/rpc/`。
3. **`BrowserProjectRegistry` 未透传项目级 RPC `config`**：`packages/browser/src/worker/registry.ts` 调用 `attachProjectRpc` 时未转发 `config`（`docs/dev/backlog.md` 技术债项），阻塞任何需依赖注入配置的项目级 RPC 组。

### 1.2 本期目标

1. **统一 ZIP 安全解压层到 `@spherse/core`（browser-safe）**：引入轻量零依赖纯 TS 库 `fflate`，在 `@spherse/core` 根入口实现统一的 ZIP 校验、分片流式解压上限防护（压缩包体积、entry 数量、单文件展开大小、总展开大小，防 forged uncompressed-size zip bomb）与基于 `FsPort` 的 Skill / Project 解压落盘；Node 侧（含本地 `skills.install` 与市场项目安装）统一切换至 `fflate`，移除全仓库 `adm-zip` 依赖。
2. **统一 Marketplace HTTP 客户端与双端共用 RPC 方法组到 `@spherse/rpc`**：新增 `@spherse/rpc/marketplace` 子路径承载 browser-safe 的 Skill / Project / Prompt 市场拉取客户端（流式字节限额、30s 缓存、in-flight 去重、同源校验、语言回退链、可选自定义 headers）；将 `skills.installMarketplace`、`marketplace.projects`、`marketplace.installProject`、`marketplace.prompts` 提升至 `@spherse/rpc/methods` 基座，消除 `server` 与 `browser` 的重复实现。
3. **补齐 Browser SharedWorker 挂载与 OPFS 项目安装**：为 `BrowserProjectRegistry` 补齐项目级 RPC `config` 透传，实现 `installFromZip`（一键落盘 OPFS、忽略 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`、同名/孤儿目录自动避让加 `-2`/`-3` 后缀不覆盖、并发 ID 冲突防覆盖、串行持久化、失败整目录与 `storeLoads` 回滚）。
4. **扩展 `marketplace.installProject` 契约与 `ProjectMarketDialog` 策略分支**：支持 `destDir?: string` 与响应 `projectId?: string`；`ProjectMarketDialog` 依据 `bridge.project?.openMode` 区分桌面目录选择与浏览器一键安装打开（零直接 `bridge.surface` 访问）。
5. **在 4D Feature Gate 与官方文档中正式开放三项市场**：
   - `prompt-marketplace`：`SERVER_BACKED` → `ALL_SURFACES`
   - `skill-marketplace`：`SERVER_BACKED` → `ALL_SURFACES`
   - `project-marketplace`：`DESKTOP_ONLY` → `LOCAL_HOST`（`desktop`、`browser`）

### 1.3 非目标（明确不做）

- **不开放 `close-project` 与 `skill-local-install`**：`close-project` 涉及不可逆删除 OPFS 数据与确认交互，留待独立任务；`skill-local-install`（本地选 zip 路径）仍为 `DESKTOP_ONLY`。
- **不将 SQLite `.db` 导入浏览器 IndexedDB**：市场项目（如 `spherse-example-harry-potter`）内携带的 SQLite 数据库文件在 browser 端安装时直接忽略，作为已知平台边界记录（工作区 HTML / DataStore / Agent / Trigger / Skill / 主题均完整可用）。
- **不新增 Vite dev proxy**：用户已在 Aliyun OSS 侧配置本地 `http://localhost:*` CORS 白名单；代码侧始终通过统一 OSS URL 直连（并支持选项注入 `fetchFn` / URL 覆盖用于测试）。
- **不改动 `connection.capabilities` 动态喂入**：沿用当前四维静态规则与预留 `requiresRuntime` 声明（方法名与本次挂载完全一致）。

---

## 2. 网络与 CORS 实测约束

数据源均托管于 `https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse/{skills,projects,prompts}/...`。

实测确认以下浏览器运行约束，设计中逐条兜底：

1. **CORS 简单请求（无自定义头）**：未配置 `headers` 回调（或返回空对象）时，不向 `fetch` 传入 `headers` 属性，仅发 `GET` + `redirect: "error"` + `AbortSignal.timeout(...)`，避免触发 `OPTIONS` 预检。Node `server` 侧通过可选 `headers` 回调继续附带 `User-Agent: spherse-marketplace/<ver>`。
2. **不信任 `Content-Length` 响应头**：跨源响应在未配置 `Access-Control-Expose-Headers: Content-Length` 时，浏览器中 `res.headers.get("content-length")` 返回 `null`。因此：
   - 仅当 `rawLength !== null && rawLength.trim() !== ""` 且解析为有限正数时做前置快拒（避免 `Number("") === 0` 误判）；
   - 所有拉取（manifest JSON、prompt JSON、zip 二进制）均采用 `res.body.getReader()` 流式读取并实时累加已读字节数，超限立即 `await reader.cancel().catch(() => {})` 并抛错，`finally` 中 `reader.releaseLock()`。
3. **兼容全浏览器 `ReadableStream`**：使用 `res.body.getReader()` 循环，不依赖 `for await (const chunk of res.body)`。
4. **404 回退链**：实测 Aliyun OSS 对不存在的 `prompts/zh-tw.json` 返回 404 时同样附带 `Access-Control-Allow-Origin`，浏览器端可准确读到 `res.status === 404` 并沿 `zh-tw → zh-cn → en-us` 正常回退。

---

## 3. 核心层设计（`@spherse/core`）

### 3.1 安全 ZIP 解析与解压原语（`packages/core/src/utils/zip.ts`）

基于 `fflate`（零依赖、纯 TS、browser + Node 通用），提供单一共享实现供 Skill 与 Project 共用。

#### 资源上限常量

```ts
export interface ZipExtractLimits {
  readonly maxZipBytes: number;
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
}

export const SKILL_ZIP_LIMITS: ZipExtractLimits = {
  maxZipBytes: 50 * 1024 * 1024,      // 50 MB 压缩包
  maxEntries: 500,                     // 最多 500 个条目
  maxEntryBytes: 20 * 1024 * 1024,    // 单文件展开上限 20 MB
  maxTotalBytes: 100 * 1024 * 1024,   // 总展开上限 100 MB
};

export const PROJECT_ZIP_LIMITS: ZipExtractLimits = {
  maxZipBytes: 100 * 1024 * 1024,     // 100 MB 压缩包
  maxEntries: 5000,                    // 最多 5000 个条目
  maxEntryBytes: 50 * 1024 * 1024,    // 单文件展开上限 50 MB
  maxTotalBytes: 250 * 1024 * 1024,   // 总展开上限 250 MB
};
```

#### 解压与安全校验流程（`parseSingleRootZip`）

```ts
export interface SafeZipFileEntry {
  /** 相对于顶层目录的规范 POSIX 路径（不含前导 `/` 与顶层目录名） */
  readonly relPath: string;
  readonly data: Uint8Array;
}

export interface SafeZipArchive {
  readonly folderName: string;
  readonly dirs: readonly string[];          // 相对顶层目录的显式目录路径
  readonly files: readonly SafeZipFileEntry[];
}
```

校验与分片解压顺序（全部在触碰磁盘/OPFS 之前完成，任何异常抛 `ValidationError`）：

1. **压缩包体积检查**：`zipBytes.byteLength === 0` 或 `> limits.maxZipBytes` 直接拒绝。
2. **分片流式解码（真正防御 forged uncompressed-size zip bomb 与截断包）**：
   - 使用 `fflate` 的 `Unzip` + `UnzipInflate`，**以 `16 * 1024` 字节（16 KB）为步长分片循环**调用 `unzipper.push(zipBytes.subarray(offset, end), isLast)`（Deflate 理论最大膨胀比 ~1032:1，16 KB 输入步长使单步展开峰值严格受控在 ≤16 MB，避免单次 `push(zipBytes, true)` 把伪造 header 的 1 GB zip bomb 一次性分配导致 OOM）；
   - 每次分片 `push` 后立即检查 `abortError`，一旦触发直接 `break` 并抛出；超限/错误时把当前 `file.ondata = () => {}` 静默中止后续缓冲写入；
   - 维护 `pendingEntries` 计数（`file.start()` 时 `+1`，`ondata` 收到 `final === true` 时 `-1`）并捕获 `ondata(err, ...)` 中的底层解码错误；循环结束后若存在 `abortError` 或 `pendingEntries !== 0`（截断/损坏 ZIP），抛 `ValidationError`。
3. **条目级前置校验（在 `onfile(file)` 内、`file.start()` 之前执行）**：
   - **压缩算法校验**：只允许 `compression === 0`（Store）或 `compression === 8`（Deflate），否则置 `abortError` 为 `ValidationError`。
   - **条目数上限**：累计条目数超过 `limits.maxEntries` 立即置 `abortError`。
   - **确定性路径安全校验**：
     - 拒绝含 `\0`、前导 `/` 或 `\`、Windows 盘符前缀（`/^[a-zA-Z]:/`）；
     - 先按 `[/\\]` 拆段：任意段为 `".."` 一律抛 `ValidationError(\`zip entry escapes extraction directory: ${file.name}\`)`（`fflate` 保留原始条目名不静默折叠，可彻底拦截 `my-world/../evil.txt` 与 `my-world/../../evil.txt`）；
     - 再按 `/` 拆分（去除目录条目末尾单个 `/`）：
       - 顶层目录名（`parts[0]`）校验 `assertValidArchiveFolderName(top, label)`：非空、`top === top.trim()`（消除首尾空白目录名落盘漏洞）、不含 `/` `\` `:`、不以 `.` 开头（兼容现有 `foo\bar/` 拒绝用例）；
       - 非顶层段拒绝含 `\`、拒绝 `"."` 或空段（`a//b`）；
     - 单顶层目录约束：非目录条目若仅 1 段（根级散文件）抛 `ValidationError(\`${label} package must contain a single top-level directory\`)`；收集顶层目录名集合，超过 1 个即抛同错。
   - **file-vs-dir 与重名冲突校验**：
     - 维护 `filePaths = new Set<string>()` 与 `dirPaths = new Set<string>()`（包含每个文件的全部祖先目录路径）；
     - 文件条目若已存在于 `filePaths` 或 `dirPaths` → 抛 `ValidationError`；
     - 目录条目（含文件的祖先目录）若已存在于 `filePaths` → 抛 `ValidationError`；提前在内存阶段拦截所有路径冲突，不拖到落盘 IO 阶段。
   - **`skipEntry` 过滤**：若调用方传入 `skipEntry(relInsideFolder)` 且返回 `true`，跳过该条目、**不调用 `file.start()`**（不解压、不占内存、不落盘）。
   - **声明大小预检（兼容 Data Descriptor）+ 实际展开大小硬拦截**：
     - 仅当 `typeof file.originalSize === "number"` 时检查 `file.originalSize > limits.maxEntryBytes` 与累加 `declaredTotal`（带 GPB bit 3 Data Descriptor 的条目 `originalSize` 为 `undefined`，跳过预检、由下步实际字节数兜底，避免 `NaN` 失效）；
     - 目录条目（`file.name.endsWith("/")`）记录到 `dirs`（去重）且不调用 `file.start()`；
     - 文件条目调用 `file.start()`，在 `file.ondata(err, chunk, final)` 中实时累加 `entryReceived` 与 `totalDecompressed`，任一超过 `limits.maxEntryBytes` 或 `limits.maxTotalBytes` 立即置 `abortError` 并清空当前 chunk 数组引用。
4. **最终非空校验**：`entryCount === 0` 或 `topLevelNames.size !== 1` 抛 `ValidationError`。

> **UTF-8 文件名验证**：实现时需用真实线上市场 ZIP（含中文与 Emoji 文件名，如 `🪄 魔法手机-通用模板.html`、`📋 Mengru · 学生档案.html`）及 `fflate.zipSync` 夹具验证文件名零乱码。

#### 统一 `FsPort` 落盘辅助（`extractArchiveToFsPort`）

```ts
export async function extractArchiveToFsPort(
  archive: SafeZipArchive,
  fsPort: FsPort,
  targetPrefix = "",
): Promise<void>
```

- 入口处若 `targetPrefix !== ""` 先 `await fsPort.mkdirp(targetPrefix)`（确保仅有顶层空目录的合法包也会建出目标目录）；
- 维护 `createdDirs = new Set<string>()`，按需显式调用 `fsPort.mkdirp(dir)`（确保在不会自动建父目录的 `NodeFsPort` 与自动建目录的 `OpfsFsPort` 上行为完全一致）；
- 依次创建 `archive.dirs` 与 `await fsPort.writeBinaryFile(destRel, file.data)`（0 字节空文件正常写入）。

### 3.2 Skill ZIP 安装下沉与 `SkillStore` 升级

#### 新增 `packages/core/src/store/skill-zip.ts`（browser-safe）

```ts
export async function installSkillZipBytes(
  zipBytes: Uint8Array,
  fsPort: FsPort,
  relSkillDir: string,
  fileWriteMutex: FileWriteMutex,
  options?: { overwrite?: boolean },
): Promise<string>
```

流程：
1. 调用 `parseSingleRootZip(zipBytes, SKILL_ZIP_LIMITS, { label: "skill" })` 得到 `archive`（`skillFolder = archive.folderName`）。
2. 在内存中查找 `relPath === "SKILL.md"`，缺失抛 `ValidationError(\`skill package is missing ${skillFolder}/SKILL.md\`)`。
3. 用 `new TextDecoder("utf-8").decode(skillMd.data)` 解析 frontmatter，对 `matter(...)` 包 `try/catch` 将畸形 YAML 统一转为 `ValidationError`：
   - 校验 `name` / `description` 为非空字符串；
   - 校验 `fmName === skillFolder`。
4. 计算临时目录父路径：`const tempParent = dirname(relSkillDir)`（若 `relSkillDir = ".spherse/skills"` 则 `tempParent = ".spherse"`，属 `spherseOther`、不触发 `fs-watch` 噪音、不被 `SkillStore.list()` 扫到；若单测把 `relSkillDir` 设为相对子目录名，则不会在 `os.tmpdir()` 根残留 `.spherse/` 目录）。
   - `stagingDir = tempParent === "." ? \`.tmp-skill-install-${nanoid()}\` : join(tempParent, \`.tmp-skill-install-${nanoid()}\`)`
   - `backupDir = tempParent === "." ? \`.tmp-skill-backup-${nanoid()}\` : join(tempParent, \`.tmp-skill-backup-${nanoid()}\`)`
5. 在 `fileWriteMutex.run(relTargetDir, async () => ...)` 锁内落盘（`relTargetDir = join(relSkillDir, skillFolder)`）：
   - `exists = (await fsPort.stat(relTargetDir)) !== null`；
   - `exists && !options?.overwrite` → 抛 `ConflictError(\`Skill "${skillFolder}" already exists\`)`；
   - `await extractArchiveToFsPort(archive, fsPort, stagingDir)`；
   - `await fsPort.mkdirp(relSkillDir)`；
   - **若 `exists`（覆盖模式，兼容 `OpfsFsPort.rename` 非原子且不清空目标的特性）**：
     1. 备份旧版本：`try { await fsPort.rename(relTargetDir, backupDir); } catch (err) { await fsPort.rm(backupDir, { recursive: true }).catch(() => {}); throw err; }`（若此步失败，清半截 `backupDir` 后直接抛出，原 `relTargetDir` 完好）；
     2. 替换新版本：`try { await fsPort.rename(stagingDir, relTargetDir); } catch (err) { ... }`：
        - 进入回滚前 **先 `await fsPort.rm(relTargetDir, { recursive: true }).catch(() => {})`**（清除半截新文件，避免 `OpfsFsPort` 合并写污染或 `TypeMismatchError`，并避免 `NodeFsPort` 报 `ENOTEMPTY`）；
        - 再 `await fsPort.rename(backupDir, relTargetDir)`；若回滚也失败，抛带 `cause` 的错误并指明备份位置；
     3. 替换成功后 `await fsPort.rm(backupDir, { recursive: true }).catch(() => {})`。
   - **若 `!exists`（新鲜安装）**：
     - `try { await fsPort.rename(stagingDir, relTargetDir); } catch (err) { await fsPort.rm(relTargetDir, { recursive: true }).catch(() => {}); throw err; }`（防止非原子 `rename` 失败在 `.spherse/skills/` 留下半截目录）。
   - **`finally`**：`await fsPort.rm(stagingDir, { recursive: true }).catch(() => {})`。
6. 返回 `skillFolder`。

> **同文件系统前提（Node）**：staging 位于项目内 `dirname(relSkillDir)`，与 `relTargetDir` 同属项目目录树，常规情况下 `NodeFsPort.rename` 同文件系统原子执行；若 `.spherse/skills` 被做成跨设备符号链接，必要时可由 `NodeFsPort.rename` 复用 `EXDEV` 回退（本次保持 `NodeFsPort` 简洁并在文档注明）。

#### `SkillStore`（`packages/core/src/store/skill.ts`）

- 新增 browser-safe 方法：
  ```ts
  async installSkillBytes(zipBytes: Uint8Array, options?: { overwrite?: boolean }): Promise<SkillDefinition>
  ```
  直接调用 `installSkillZipBytes(zipBytes, this.fsPort, this.relSkillDir, this.fileWriteMutex, options)`，然后 `await this.get(skillFolder)` 返回完整 `SkillDefinition`。**不再依赖 `this.zipInstaller`**，Node 与 Browser 天然可用。
- 保留 `installSkill(zipPath: string, options?: { overwrite?: boolean })` 供桌面本地 zip 安装（`skills.install`）使用：
  - `packages/core/src/node/node-skill-install.ts` 改为薄包装：检查 `fs.stat(zipPath).size <= SKILL_ZIP_LIMITS.maxZipBytes` → `fs.readFile(zipPath)` → 委派 `installSkillZipBytes(bytes, new NodeFsPort(projectRoot), relSkillDir, fileWriteMutex, options)`。

### 3.3 Project ZIP 解析与安装

#### 新增 `packages/core/src/store/project-zip.ts`（browser-safe，随 `@spherse/core` 根入口导出）

```ts
export function parseMarketplaceProjectZip(
  zipBytes: Uint8Array,
  options?: { skipEntry?: (relPath: string) => boolean },
): SafeZipArchive;

export function extractMarketplaceProjectArchive(
  archive: SafeZipArchive,
  targetFsPort: FsPort,
): Promise<void>;
```

- `packages/core/src/node/marketplace-project.ts` 同步重构：
  - 新增 `installMarketplaceProjectZipBytes(zipBytes: Uint8Array, destDir: string): Promise<MarketplaceProjectInstallResult>`（供 server 侧市场安装直接消费 `Uint8Array`，免写一次 `os.tmpdir()` 临时 zip 文件）；
  - 保留 `installMarketplaceProjectZip(zipPath: string, destDir: string)` 兼容既有签名：检查 `fs.stat(zipPath).size <= PROJECT_ZIP_LIMITS.maxZipBytes` → `fs.readFile(zipPath)` → 委派 `installMarketplaceProjectZipBytes`；
  - 内部复用 `parseMarketplaceProjectZip` + `extractMarketplaceProjectArchive(archive, new NodeFsPort(extractDir))` + `moveDirAtomic(extractDir, targetDir)`，彻底移除 `adm-zip`。

#### `@spherse/core` 导出面更新

- 根入口 `packages/core/src/index.ts` 新增导出：
  - `parseMarketplaceProjectZip`、`extractMarketplaceProjectArchive`、`SKILL_ZIP_LIMITS`、`PROJECT_ZIP_LIMITS`（类型：`SafeZipArchive`、`SafeZipFileEntry`、`ZipExtractLimits`）
- `/node` 入口 `packages/core/src/node/index.ts` 新增导出：
  - `installMarketplaceProjectZipBytes`（保留 `installMarketplaceProjectZip`）
- 同步更新 `packages/core/src/__tests__/exports.test.ts` 与 `packages/core/README.md`。

---

## 4. 契约层与 RPC 层设计（`@spherse/contracts` & `@spherse/rpc`）

### 4.1 契约调整（`@spherse/contracts`）

修改 `packages/contracts/src/project-marketplace.ts` 与 `packages/contracts/src/rpc-methods.ts`：

```ts
projectMarketplaceInstallRequest: Type.Object({
  name: Type.String(),
  version: Type.String(),
  destDir: Type.Optional(Type.String()),
}),
projectMarketplaceInstallResponse: Type.Object({
  projectRoot: Type.String(),
  projectId: Type.Optional(Type.String()),
}),
```

`rpc-methods.ts` 中 `"marketplace.installProject"` 的 `params` 同步更新为：
```ts
Type.Object(
  { name: Type.String(), version: Type.String(), destDir: Type.Optional(Type.String()) },
  { additionalProperties: false },
)
```

同步在 `packages/rpc/src/__tests__/method-result-samples.ts` 为 `marketplace.installProject` 补充含 `projectId` 的 browser 响应样本。

### 4.2 Browser-Safe Marketplace 客户端（`@spherse/rpc/marketplace`）

新增子路径导出 `@spherse/rpc/marketplace`（对应 `packages/rpc/src/marketplace/`），与 `@spherse/rpc/model-settings` 对齐（严守 `packages/rpc` lint 边界：零 `node:*`、零 `@spherse/core/node`、零直接 `cordis`）：

- **常量**：
  - `OSS_BUCKET_BASE_URL = "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse"`
  - `DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL = "${OSS_BUCKET_BASE_URL}/skills/manifest.json"`
  - `DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL = "${OSS_BUCKET_BASE_URL}/projects/manifest.json"`
  - `DEFAULT_PROMPT_MARKETPLACE_BASE_URL = "${OSS_BUCKET_BASE_URL}/prompts"`
- **核心类型**（`FetchLike` 使用兼容 Node `undici-types` 与 Browser DOM `lib` 的最小结构化签名，避免跨包 `typecheck` 冲突）：
  ```ts
  export type MarketplaceFetch = (
    url: string,
    init?: { signal?: AbortSignal; redirect?: "error"; headers?: Record<string, string> },
  ) => Promise<Response>;

  export interface MarketplaceClient<TManifest, TEntry extends { name: string; zipUrl: string }> {
    getManifest(): Promise<TManifest>;
    downloadZipBytes(entry: TEntry): Promise<Uint8Array>;
  }

  export interface PromptMarketplaceClient {
    getPrompts(language: string): Promise<MarketplacePromptManifestResponse>;
  }
  ```
- **统一安全、流式读取与错误码约定**：
  - `readBytesWithLimit(res, maxBytes, label)`：
    - 先检查 `rawLength = res.headers.get("content-length")`，仅当 `rawLength !== null && rawLength.trim() !== ""` 且 `Number(rawLength) > maxBytes` 时前置拒绝；
    - 使用 `res.body.getReader()` 逐块读取并累计字节数，超限时 `await reader.cancel().catch(() => {})` 并抛错，`finally` 中 `reader.releaseLock()`；空体抛错。
  - 30s TTL 缓存 + in-flight Promise 去重（失败不缓存）；
  - `downloadZipBytes` 校验 `new URL(entry.zipUrl).origin === new URL(manifestUrl).origin`，防跨源重定向/SSRF；
  - `redirect: "error"` + `AbortSignal.timeout(...)`（manifest/prompts 10s，skill zip 60s，project zip 300s）；
  - 可选 `headers?: () => Record<string, string>`：仅当提供且返回非空对象时才传入 `init.headers`，否则省略 `headers` 字段以保持 CORS 简单请求；
  - **错误码严格遵循 `RpcErrorCode`**：
    - 上游网络错误 / 非 2xx / 超限 / 空体 / JSON 解析失败 / schema 校验失败 / 同源校验失败 → 统一抛 `new RpcAppError(RpcErrorCode.InternalError, ...)`（`-32603`），保证 `RpcDispatcher` 正常打 `logger.warn`、前端 `api-adapter` 映射为 `ApiError(..., 500)`、并 100% 兼容现有 server 市场单测（13 条 `-32603` 断言）；
    - `promptFallbackChain(language)`（`zh-tw → zh-cn → en-us`）全部 404 时抛 `new RpcAppError(RpcErrorCode.AppNotFound, ...)`（`100` → 前端 `ApiError(404)` 展示空态）。

### 4.3 双端共用 RPC 方法组（`@spherse/rpc/methods`）

以下方法组收敛到 `@spherse/rpc/methods` 基座，供 `server` 与 `browser` 共同挂载：

| 方法组 | 层级 | 方法 | 依赖配置 |
|---|---|---|---|
| `skillsMarketplaceGroup`（已有） | 宿主级（App） | `skills.listMarketplace` | `{ listMarketplace }` |
| `skillsMarketplaceInstallGroup`（新增） | 项目级（Project，`inject: ["project"]`） | `skills.installMarketplace` | `{ skillsMarketplace: MarketplaceClient<...> }` |
| `marketplaceGroup`（新增） | 宿主级（App） | `marketplace.projects`、`marketplace.installProject`、`marketplace.prompts` | `{ projectMarketplace, promptMarketplace, validateInstallProjectParams?, installProject }` |

`skills.installMarketplace` 逻辑（两端完全一致）：
1. `manifest = await config.skillsMarketplace.getManifest()`
2. 查找 `entry`（缺失 → `RpcAppError(RpcErrorCode.AppNotFound, ...)`；版本不匹配 → `RpcAppError(RpcErrorCode.AppInvalidState, ...)`）
3. `zipBytes = await config.skillsMarketplace.downloadZipBytes(entry)`
4. `skill = await ctx.project.skill.installSkillBytes(zipBytes, { overwrite: true })`
5. `parseContract(schemas.skillDefinition, skill)`

`marketplace.installProject` 逻辑：
1. `manifest = await config.projectMarketplace.getManifest()`
2. 查找 `entry`（缺失 → `100`；版本不匹配 → `102`）
3. `await config.validateInstallProjectParams?.({ destDir: params.destDir })`（下载前校验，如 Node 侧提前拒绝缺失或非法的 `destDir`）
4. `zipBytes = await config.projectMarketplace.downloadZipBytes(entry)`
5. `result = await config.installProject({ entry, zipBytes, destDir: params.destDir })`
6. `parseContract(schemas.projectMarketplaceInstallResponse, result)`

#### 契约图方法归属变化（`packages/rpc/src/__tests__/method-schema-map.test.ts`）

- 变更前：基座 **74** / server 专属 **5** / browser 专属 **4**（总计 83）
- 变更后：基座 **78** / server 专属 **1**（`skills.install`） / browser 专属 **4**（总计 83）

### 4.4 Server 侧收口（`packages/server`）

- `packages/server/src/marketplace.ts` 与 `prompt-marketplace.ts`：改为薄包装，复用 `@spherse/rpc/marketplace` 工厂并注入 `process.env.SPHERSE_*` URL 覆盖与 `User-Agent` header。
- `packages/server/src/rpc/skills-install-group.ts`：精简为仅包含 Node 专属的 `skills.install`（本地 `zipPath`）。
- 删除 `packages/server/src/rpc/marketplace-group.ts`，在 `packages/server/src/rpc/groups.ts` 直接挂载 `@spherse/rpc/methods` 的 `marketplaceGroup` 与 `skillsMarketplaceInstallGroup`。
- 在 `packages/server/src/index.ts` 的 `appRpcConfig` 注入：
  - `validateInstallProjectParams({ destDir })`：显式检查 `typeof destDir === "string" && path.isAbsolute(destDir)`（防止 `web` 等未传 `destDir` 触发 `TypeError` 落成 `-32603`），再校验 `fs.stat(destDir).isDirectory()`，不满足一律抛 `RpcAppError(RpcErrorCode.InvalidParams, ...)`（`-32602`）；
  - `installProject({ zipBytes, destDir })`：调用 `installMarketplaceProjectZipBytes(zipBytes, destDir!)` 返回 `{ projectRoot }`。
- 同步更新 `packages/server/src/__tests__/rpc-marketplace-testing.ts` 与 `rpc-method-map.test.ts`（`SERVER_ONLY_GROUPS` 收敛为仅 `skillsInstallGroup` 含 1 个方法 `skills.install`），确保既有 `rpc-marketplace*.test.ts` 与 `rpc-skills-install.test.ts` 全量通过。

---

## 5. Browser 壳设计（`packages/browser`）

### 5.1 `BrowserProjectRegistry` 增强（`packages/browser/src/worker/registry.ts`）

1. **项目级 RPC `config` 透传**：
   - `BrowserProjectRegistryOptions<Extra extends object = object>` 新增 `config?: Extra`，`doOpen` 调用 `attachProjectRpc(handle, { chatHub, groups, channels, config: this.config })`（与 `packages/server/src/registry.ts` 对齐，关闭 backlog 技术债项）。
2. **串行化 `persist()` 与并发 `projectId` 占位**：
   - 新增内部 `persistChain: Promise<void>` 队列，串行化所有 `writeOpfsJson(REGISTRY_FILE, ...)` 落盘，防止并发安装/打开同时 `createWritable()` 冲突或快照回覆盖；
   - 新增 `reservedProjectIds = new Set<string>()`：在 `doOpen` 拿到初始 `projectId` 后、进入 `await this.storeLoads.wait(...)` **之前**，同步检查 `this.records.has(id) || this.reservedProjectIds.has(id) || this.entries.some((e) => e.id === id && e.dirName !== entry.dirName)`，冲突则循环生成新 8 位 ID 并 `regenerateProjectId` 后立即加入 `reservedProjectIds`（在 `finally` 中释放），彻底杜绝并发双开同模板项目覆盖 `records` 或导致 `spherse-registry.json` 出现重复 `id`（影响 `sw/index.ts` 预览路由）。
3. **统一目录预留与 OPFS 孤儿目录探测**：
   - 新增 `reservedDirs = new Set<string>()`，与 `create()`、`pendingOpens`、`removing` 共同参与可用名判定；
   - 新增异步 `opfsProjectDirExists(dirName)`（探测 OPFS `${storageScope()}projects/${dirName}` 是否已有残留目录，避免覆写或误删先前 `remove()` 遗留的孤儿目录）。
4. **新增 `installFromZip(zipBytes: Uint8Array)`**：
   - 解析：`parseMarketplaceProjectZip(zipBytes, { skipEntry: isBrowserIgnoredProjectEntry })`
     - `isBrowserIgnoredProjectEntry(relPath)`：使用 `/^\.spherse\/agents\/[^/]+\/(?:sessions\.db.*|memory\/memory\.db.*)$/i`，精准跳过所有 `sessions.db*` 与 `memory/memory.db*`（含 `-wal`、`-shm`、`-journal`、`.corrupt-*`），同时保留 `memory/core.md`。
   - 非破坏性命名与目录分配（最多尝试 100 次，耗尽抛 `ConflictError`）：
     - 候选显示名：`folderName`, `${folderName}-2`, ..., `${folderName}-100`；
     - 对应目录名：`sanitizeName(candidateName)`（确保无冲突）；
     - 同时校验 `candidateName` 不与已有 `entries` / `reservedNames` 重名、且 `dirName` 不在 `entries` / `reservedDirs` / `pendingOpens` / `removing` 中、且 `!(await opfsProjectDirExists(dirName))`；
     - 选定后同步占位 `reservedNames` 与 `reservedDirs`（`try/finally` 释放）。
   - 落盘与打开：
     - `fsPort = await OpfsFsPort.open(\`${storageScope()}projects/${dirName}\`)`；
     - `await extractMarketplaceProjectArchive(archive, fsPort)`；
     - `entry = { id: "", name: displayName, dirName, createdAt: Date.now(), lastOpened: new Date().toISOString() }`；
     - `record = await this.ensureOpen(entry)`（包内含 `.spherse/project.yaml` → `isNewProject` 为 `false`，不覆写预置 Agent；`projectId` 冲突由 `doOpen` 自动重生成）；
     - 将 `record.entry` 加入 `this.entries` 并 `await this.persist()`（确保 SW 读到新注册项目）；
     - 返回 `{ projectRoot: record.handle.project.rootPath, projectId: record.projectId }`。
   - **失败完整回滚**：
     - 任意步骤失败时：若已打开则 `closeProject(record.handle, this.chatHub, this.rpcLogger)`，从 `this.records` / `this.entries` 摘除，`this.storeLoads.forget(dirName)`，并 `await fsPort.destroy().catch(() => {})` 删除新建的 OPFS 目录；
     - 捕获 `DOMException`（`name === "QuotaExceededError"`）时转为清晰错误消息向上返回。

### 5.2 SharedWorker 装配（`packages/browser/src/worker/rpc-app.ts`）

- 删除冗余手写文件 `packages/browser/src/worker/marketplace.ts`（及其旧单测迁移至 `packages/rpc`）；
- `BrowserRpcAppOptions` 新增可选 `marketplace` 注入点以便集成测试免污染全局 `fetch`：
  ```ts
  export interface BrowserMarketplaceOptions {
    fetchFn?: MarketplaceFetch;
    skillManifestUrl?: string;
    projectManifestUrl?: string;
    promptBaseUrl?: string;
  }
  ```
- 实例化三个客户端（默认线上 OSS URL，不传 `headers`）：
  - `skillMarketplace = createSkillMarketplaceClient({ fetchFn, manifestUrl: skillManifestUrl })`
  - `projectMarketplace = createProjectMarketplaceClient({ fetchFn, manifestUrl: projectManifestUrl })`
  - `promptMarketplace = createPromptMarketplaceClient({ fetchFn, baseUrl: promptBaseUrl })`
- `APP_GROUPS` 新增 `marketplaceGroup`（连同已有 `skillsMarketplaceGroup`）：
  - `listMarketplace: () => skillMarketplace.getManifest()`
  - `projectMarketplace`
  - `promptMarketplace`
  - `installProject: ({ zipBytes }) => registry.installFromZip(zipBytes)`
- `PROJECT_GROUPS` 新增 `skillsMarketplaceInstallGroup`，通过 `BrowserProjectRegistry` 的 `config: { skillsMarketplace: skillMarketplace }` 注入。

---

## 6. 前端层设计（`packages/app`）

### 6.1 4D Feature Gate 更新（`packages/app/src/lib/feature-registry.ts`）

```ts
"project-marketplace": {
  surfaces: LOCAL_HOST,
  requiresRuntime: ["marketplace.projects", "marketplace.installProject"],
},
"skill-marketplace": {
  surfaces: ALL_SURFACES,
  requiresRuntime: ["skills.listMarketplace", "skills.installMarketplace"],
},
"prompt-marketplace": {
  surfaces: ALL_SURFACES,
  requiresRuntime: ["marketplace.prompts"],
},
```

同步更新 `packages/app/src/lib/feature-registry.test.ts` 中 `BROWSER_ENABLED` 断言列表（+3 项）。

### 6.2 `ProjectMarketDialog.tsx` 适配一键安装与时序保护

严格遵守 `feature-gate.structure.test.ts`（不访问 `bridge.surface`），复用 `bridge.project?.openMode` 策略，并补齐并发/关窗/刷新失败保护：

1. **弹窗级安装状态追踪**：
   - 使用 `openRef` 跟踪当前弹窗是否仍处于打开且挂载状态；
   - 在一键安装模式（`openMode === "create-name"`）下，任意卡片下载中时禁用其他卡片下载按钮（或保留单并发锁 `anyDownloading`），防止用户连点多张卡片引发竞态跳转。
2. **安装与打开流程**：
   ```ts
   const needsDirectory = bridge.project?.openMode !== "create-name";
   let destDir: string | undefined;
   if (needsDirectory) {
     const selected = (await bridge.project?.selectDirectory()) ?? null;
     if (!selected) return;
     destDir = selected;
   }
   setStatus(name, "downloading");
   let result: ProjectMarketplaceInstallResponse;
   try {
     result = await client.installMarketplaceProject(
       destDir !== undefined ? { name, version, destDir } : { name, version },
     );
   } catch (err) {
     // 409 刷新 manifest 提示 / 其他错误 toast（保持现有逻辑）
     ...
   }
   try {
     let projectId: string | null = result.projectId ?? null;
     if (projectId) {
       await useAppStore.getState().refreshProjects(bridge);
       const installed = useAppStore.getState().projects.get(projectId);
       if (!installed) {
         toast.error(t("project-market.openFailed", { name }));
         return;
       }
       if (!openRef.current) return;
       await useAppStore.getState().setActiveProject(bridge, projectId);
       onOpenChange(false);
       navigate(buildProjectRoute(projectId, installed.lastRoute));
     } else {
       projectId = await openProjectAtPath(bridge, result.projectRoot);
       if (projectId) {
         if (!openRef.current) return;
         const project = useAppStore.getState().projects.get(projectId);
         onOpenChange(false);
         navigate(buildProjectRoute(projectId, project?.lastRoute));
       } else {
         toast.error(t("project-market.openFailed", { name }));
       }
     }
   } catch (err) {
     console.error("[project-market] failed to open installed project:", err);
     toast.error(t("project-market.openFailed", { name }));
   } finally {
     setStatus(name, "idle");
   }
   ```
   要点：
   - 仅当 `refreshProjects` 后 `projects.get(projectId)` 确实存在时才调 `setActiveProject`（避免 `projectInfo` 局部失败时把原 `activeProjectId` 误清为 `null`）；
   - 先 `onOpenChange(false)` 再 `navigate(...)`（对齐 `BrowserCreateProjectDialog.tsx:40-42`）；
   - 若安装期间用户已关闭弹窗（`!openRef.current`），不再强行 `navigate` 劫持当前页面（项目已在后台完成安装并刷新到项目列表）。

UI 其他入口（随 Feature Gate 自动生效，无需改代码）：
- `OnboardingPage.tsx`：显示双栏卡片（新建项目 + 项目市场）；
- `ProjectSwitcher.tsx`：「添加项目」菜单显示「从市场获取」；
- `SkillPanel` / `MarketplaceDialog.tsx`：显示技能市场入口，安装后自动失效 skill 与文件树 query；
- `AgentDialogForm.tsx` / `PromptTemplatesDialog.tsx`：显示提示词模板入口。

---

## 7. 依赖与全量测试/迁移清单

### 7.1 `adm-zip` → `fflate` 迁移清单

- **新增依赖**：`fflate` 加入 `packages/core` `dependencies`（供生产与测试使用），以及 `packages/server`、`packages/desktop` `devDependencies`（供测试夹具构造 zip）。
- **移除依赖**：从 `packages/core/package.json`、`packages/server/package.json`、`packages/desktop/package.json` 移除 `adm-zip` 与 `@types/adm-zip`。
- **测试夹具迁移**：
  - 删除 `packages/core/src/__tests__/zip-helpers.ts`（`fflate.zipSync` 直接接受原始键名，不再需要 hack `AdmZip` 内部 entryName）；
  - 迁移 `packages/core/src/__tests__/{store/skill,node/marketplace-project,node/create-project,node/node-storage,host/project-service}.test.ts`、`packages/server/src/__tests__/rpc-marketplace-testing.ts`、`packages/desktop/e2e/project-marketplace.spec.ts`；
  - 更新 3 处 `adm-zip` 专属断言（`skill.test.ts:560`、`create-project.test.ts:422`、`marketplace-project.test.ts:162`）：此前断言 `adm-zip` 把 `a/../../../escape.txt` 折叠成散文件后抛 `"must contain a single top-level directory"`，切换 `fflate` 后直接拦截并抛 `"zip entry escapes extraction directory: ..."`。

### 7.2 分层测试计划

| 层级 | 覆盖重点 |
|---|---|
| `packages/core`（node + browser vitest） | 1. `zip.test.ts`：合法单根、空单根目录、中文/Emoji 文件名、0 字节文件、zip-slip（`../`、嵌套 `a/../../b`、绝对路径、盘符、`\`、`.`、空段）、file-vs-dir 冲突、多顶层目录、散文件、首尾空白目录名、畸形 YAML frontmatter、zip bomb（entry 数超限、单文件超限、总展开超限、**伪造 `originalSize=10` 的实际 1MB+ 膨胀测试**、Data Descriptor 条目、截断包）、`skipEntry` 过滤；<br>2. `skill.test.ts`（Node）+ 新增 `skill-zip.browser.test.ts`（OPFS 真实浏览器测试）：新鲜安装、冲突拒绝、overwrite 覆盖清理旧文件、非原子 `rename` 失败清理/回滚；<br>3. `marketplace-project.test.ts`（Node）与 `exports.test.ts`。 |
| `packages/rpc` | 1. `marketplace/*.test.ts`：manifest 缓存/TTL/去重、无 `content-length` 头流式字节限额、同源校验、无自定义头 CORS 简单请求、`promptFallbackChain` 与 404 回退、错误码 `-32603` / `100`；<br>2. `groups/app/marketplace-group.test.ts` 与 `groups/project/skills-marketplace-install-group.test.ts`（含真实 core 契约测试，不 mock `project.skill.installSkillBytes`）；<br>3. `method-schema-map.test.ts`（78/1/4 划分）、`method-result-samples.ts` 与 `exports.test.ts`（10 个子路径）。 |
| `packages/server` | `rpc-marketplace*.test.ts`（13 条 `-32603` 断言回归、`destDir` 缺失/非法提前拒绝）、`rpc-skills-install.test.ts`、`rpc-method-map.test.ts`。 |
| `packages/browser`（node + browser vitest） | 1. `worker-rpc.browser.test.ts`：确认 `marketplace.projects`、`marketplace.installProject`、`marketplace.prompts`、`skills.installMarketplace` 全部暴露（仅 `skills.install` 缺失）；<br>2. 真实 OPFS + SharedWorker 契约测试（通过 `BrowserRpcAppOptions.marketplace` 注入 mock fetch）：skill 安装/覆盖/列表刷新；project 安装（含 `.spherse/project.yaml`、中文/Emoji 文件、`.spherse/agents/*/sessions.db*` 与 `memory/memory.db*` 跳过、保留 `memory/core.md`、重复安装自动 `-2` 且 `projectId` 唯一、并发安装互不覆盖、孤儿目录避让、失败无残留目录）；prompt 拉取与语言回退。 |
| `packages/app` | 1. `feature-registry.test.ts`（browser 启用三项市场）与 `feature-gate.structure.test.ts`；<br>2. 新增 `ProjectMarketDialog.test.tsx`：覆盖 `openMode: "directory"` 与 `openMode: "create-name"`（一键安装、`refreshProjects` 成功/缺失、`onOpenChange` 先于 `navigate`、关窗后不强行跳转）；<br>3. 同步更新既有前端组件测试：`OnboardingPage.test.tsx`、`SkillPanel.test.tsx`、`AgentDialogForm.test.tsx`、`ProjectSwitcher.test.tsx`。 |
| 全量验证 | `npm run verify`（lint + build + typecheck + 全包单测 + i18n check）+ 受影响 E2E（`packages/desktop/e2e/project-marketplace.spec.ts`、`prompts-marketplace.spec.ts`、`packages/browser` E2E）。 |

---

## 8. 风险与文档同步清单

### 已知边界与风险

1. **市场项目含 `.db` 文件**：browser 端跳过 `.spherse/agents/*/sessions.db*` 与 `memory/memory.db*`，预置聊天记录不导入（用户已确认接受）。
2. **OSS 生产与本地 CORS**：生产域 `https://spherse.mengru.work` 已通；本地开发需在 OSS 规则中配置带协议头的 `http://localhost:*`（及按需 `http://127.0.0.1:*`）并勾选 `Vary: Origin`。
3. **SharedWorker 内存峰值**：单次下载并解压最大 100MB 项目 zip 时短时驻留内存；当前线上最大包 2.38MB（展开 ~3MB），提取完毕立即释放引用。

### 同步更新的正式文档（实现后通过 `doc-sync` 逐项核对）

- `docs/official/architecture/frontend.md`（更新 browser 首页与市场开放现状）
- `docs/official/architecture/server.md`（更新两级方法表 78/1/4 划分与 `@spherse/rpc/marketplace` 说明）
- `docs/official/project-structure.md`（新增/删除文件路径）
- `packages/core/README.md`、`packages/rpc/README.md`、`packages/server/README.md`
- `docs/dev/backlog.md`（删除已完成项：`skill-marketplace` / `prompt-marketplace` 待补条、`BrowserProjectRegistry` config 转发、ZIP 安装资源消耗上限、以及已解决的 `folderName` 首尾空白问题）
