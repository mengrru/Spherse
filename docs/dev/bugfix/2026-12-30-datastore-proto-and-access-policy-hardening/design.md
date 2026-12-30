# 修复 DataStore 原型链污染与 AccessPolicy 搬移及大小写绕过

> 日期：2026-12-30
> 类型：bugfix
> 涉及包：`@spherse/core`、`@spherse/app`、`@spherse/server`

## 1. 背景与漏洞面

### 1.1 DataStore 原型链污染与原型链读取

- **直接全局污染（Critical）**：`packages/core/src/plugins/data/dot-path.ts` 的 `isReservedSegment` 仅过滤 `$` 前缀，未过滤 `__proto__` / `constructor` / `prototype`，且 `getByDotPath` / `getRawByDotPath` 使用 `in` 运算符查原型链；`data-store.ts` 的 `applyMutation`（`op === "set"`）绕开 `splitDotPath` 手工 `lastIndexOf(".")` 切片，当 `$manifest` 包含 `path: "__proto__.polluted"`（或 `constructor.prototype.polluted`）时，`getRawByDotPath` 返回 `Object.prototype` 并直接写入进程级 `Object.prototype.polluted`。
- **同源原型链读取 / 校验绕过（High）**：
  - `path-guard.ts` 与 `packages/app/src/ui-sdk/handlers/data.ts` 的 `isReservedKey` 均未拦截 `__proto__` / `constructor` / `prototype`；`rawSet` 未拦截嵌套对象 `value` 中的原型链键；
  - `data-store.ts` 的 `read(key)` / `rawDelete` 使用 `in`、`rawSet` 直接读 `doc[key]`，导致 `toString`/`valueOf` 泄露原型方法或触发无效写盘；
  - `data-store.ts` 的 `manifest.queries[name]` / `manifest.mutations[name]` 未用 `Object.hasOwn`，调用 `query(file, "toString")` 或 `mutate(file, "constructor")` 命中 `Object.prototype` 绕过 `UnknownEntryError`；
  - `manifest.ts` 未过滤 `queries`/`mutations`/`fields`/`auto`/`match`/`params`/`identity` 中的原型链键及 `default` 嵌套载荷；
  - `validate.ts` 中 `errors: Record<string, string> = {}` 导致 `errors["__proto__"] = "..."` 被 `Object.prototype.__proto__` setter 吞掉（未知 `"__proto__"` 参数静默通过校验）；`declared[name]`、`name in auto`、`args[name]`、`fields[mutation.match]`、`values[name]` 均未用 `Object.hasOwn`，`sort` 字段未拒绝原型链键；
  - `query-engine.ts` 与 `outline.ts` 读取行属性未用 `Object.hasOwn`，`outline.ts` 未过滤原型链键。

### 1.2 AccessPolicy 目录搬移 / 删除与大小写 / Windows NTFS 绕过

- **目录搬移越权外泄（Critical）**：`access-policy.ts` 中 `LLM_MOVE_SOURCE` 包含 `spherseMetaDir`（`.spherse`）、`agentsRoot`（`.spherse/agents`）、`spherseOther`（含 `.spherse/agents/<slug>`、`.spherse/plugins`）以及 `projectConfig`/`agentProfile`/`agentTriggers`/`agentTriggerLogs`/`generatedImages`/`attachments` 等非可写类别；LLM 调用 `move_file(".spherse/agents/<slug>", "exfil")` 可将含密钥的 `mcp.json`、`sessions/`、`memory/` 整棵子树搬至 `userFiles` 后读取。
- **同源祖先目录搬移与删根缺陷（High）**：
  - `deniedPaths` 仅校验 `canonical` 是否命中或位于 `denied` 下，未校验 `moveSource` 是否为 `denied` 的祖先目录——`deniedPaths: ["notes/secrets"]` 时 `move_file("notes", "public")` 直接将受保护目录搬出黑名单；
  - `move_file` 搬移目录时未递归校验子孙路径，存在对 `PathRule`（插件私有路径规则）的目录搬出外泄与目标目录偷渡写入；
  - `categorizePath("")` 返回 `"userFiles"`，导致 `AccessPolicy` 放行 `write`/`transferDest`/`moveSource` 对项目根 `""` 的操作，`ProjectService.deletePath(".")` 可触发 `fsPort.rm("", { recursive: true })`。
- **大小写与 Windows NTFS 变体绕过（Critical）**：
  - `path-category.ts` 仅 `rootIndex` 大小写不敏感，其余 18 个 `.spherse/**` 类别全部大小写敏感——macOS/Windows 上 `.Spherse/agents/<slug>/mcp.json` 或 `.SPHERSE/plugins/pwn/index.mjs` 落入 `userFiles`（叠加外部插件加载可持久化 RCE），`.spherse/agents/<slug>/MCP.JSON` 落入 `spherseOther`（LLM 可读）；
  - `deniedPaths`、`PathRule.match`、`isProjectMetaPath`、`list_files`/`search_content` 的 `.spherse` 过滤、以及前端 `useAiReadDenylist.ts` 均大小写敏感；
  - Windows NTFS 路径段尾部 `.`/空格与 Alternate Data Streams（`::$DATA` / `:stream`）未在安全分类层归一。

## 2. 已确认设计决策与修复方案

### 2.1 DataStore 原型链防护

1. **统一保留键判定（`dot-path.ts`、`path-guard.ts`、`errors.ts`、`handlers/data.ts`）**：
   - `dot-path.ts` 定义 `FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"])`，导出 `isPrototypeKey(key)`；
   - `isReservedSegment(segment)` 改为 `segment.startsWith("$") || isPrototypeKey(segment)`；
   - `path-guard.ts` 的 `isReservedKey(key)` 复用 `isReservedSegment(key)`；`ForbiddenKeyError` 文案对非 `$` 保留键改为 `key is reserved: ${key}`；
   - UI SDK `packages/app/src/ui-sdk/handlers/data.ts` 同步拒绝顶层及 `data.set` 嵌套 `value` 中的 `__proto__`/`constructor`/`prototype`，统一返回 `{ error: "forbidden_key" }`。
2. **嵌套载荷递归校验（决策 2.A）**：
   - 提供不抛错的 `findForbiddenPrototypeKey(value): string | null`（基于 `WeakSet` 防环，递归遍历数组元素与普通对象自有键 `Object.keys`）与抛 `ForbiddenKeyError` 的 `assertNoPrototypeKeys(value)`；
   - `rawSet(file, key, value)` 进入锁前调用 `assertNoPrototypeKeys(value)`；
   - `parseManifest` 严格保持不抛错契约：对含原型链键、非法 `type`/`values` 或 `findForbiddenPrototypeKey(rule.default) !== null` 的 mutation/query 条目予以丢弃（绝不令 `outline()`/`read()` 崩溃），丢弃 `op === "set" && path === "."`（其余保留/无效 `set` 路径由 `checkManifestHealth` 标为 stale 并由 `applyMutation` 抛 `ManifestStaleError`），同时校验 `params`/`fields`/`auto` 为普通对象并丢弃非字符串 `param.default`；
   - `validateMutationArgs` 在独立调用场景下同样校验 `mutation.fields`/`auto`/`match`、`args` 键及 `rule.default` 嵌套键不含原型链键（抛 `DataValidationError`）。
3. **全量 `Object.hasOwn` 替换 `in` 与直接属性读取**：
   - `dot-path.ts`：`getByDotPath` 与 `getRawByDotPath` 改为 `Object.hasOwn(record, segment)`；
   - `data-store.ts`：`read(key)` / `rawSet` / `rawDelete` / `manifestQueriesOf` / `manifestMutationsOf` / `manifest.queries` / `manifest.mutations` / `applyMutation` 全部改为 `Object.hasOwn`；
   - `applyMutation` 的 `op === "set"` 改用 `splitDotPath(mutation.path)` 拆出 `parentSegments` 与 `leaf`（无效或空时抛 `ManifestStaleError`），通过 `parentSegments` 安全定位父对象并以 `Object.hasOwn(parentObj, leaf)` 读取旧值；`append`/`update`/`set` 写入前防御性拒绝 `isPrototypeKey`；
   - `manifest.ts`：`readManifestFromDoc` 与 `checkManifestHealth` 均使用 `Object.hasOwn(doc, "$manifest")`；`parseManifest` 过滤 `isReservedSegment(name)` 的 query/mutation 名称，过滤/丢弃含 `isPrototypeKey` 的 `identity`/`match`/`params`/`fields`/`auto` 与 `type === "field"` 含保留键默认值的参数；
   - `validate.ts`：错误收集改用 `Map<string, string>`，构造 `DataValidationError` 时用 `Object.defineProperty` 写入普通对象的自有属性；在 `raw === undefined || raw === null` 跳过前先校验 `isPrototypeKey(name)`；所有成员查询改用 `Object.hasOwn`；拒绝 `args`/`params` 中的原型链键以及 `type === "field"` 参数（`sort` 传参或默认值）为保留/原型链键；
   - `query-engine.ts` 与 `outline.ts`：行属性读写、`values.sort`/`values.dir`（结合 `isOperatorParam`）、游标 `identity` 查找全部改用 `Object.hasOwn`；`outline.ts` 键过滤（含 `Object.keys(rows[0])` 切片前）改用 `isReservedSegment`。

### 2.2 AccessPolicy 目录搬移与大小写 / NTFS 归一防护

1. **安全分类专用路径归一（放 `utils/path-safety.ts`，遵循 `architecture-boundaries.test.ts` 分层，不污染根导出面）**：
   - 在 `packages/core/src/utils/path-safety.ts` 实现 `normalizePolicySegment(segment)` 与 `normalizePolicyPath(relativePath)`（仅用于安全裁决，绝不修改传给 `FsPort` 的原始规范形路径）：
     - `normalizePolicyPath` 显式处理 `""` / `"."` / `"./"` 返回 `""`，统一 `\` → `/`、POSIX `normalize`、去除前导 `./` 与尾部 `/`；
     - `normalizePolicySegment` 先剥离首个 `:` 起的 NTFS ADS 后缀，再剥离尾部 `[. ]+`；**仅当剥离结果非空时返回剥离结果，否则保留原段**（从而 `"..."`、`". "`、`"::$DATA"` 不会坍塌为空字符串破坏前缀匹配，同时 `".spherse."` / `".spherse "` / `".spherse::$DATA"` → `".spherse"`、`"AGENTS.md."` → `"AGENTS.md"`、`"..foo."` → `"..foo"`，`".spherse-copy"` / `"AGENTS.md.bak"` / `"README.MD"` 不受影响）。
2. **`PATH_PATTERNS` 与 `PathRule` 全量大小写不敏感（`path-category.ts`）**：
   - 移除 `CASE_INSENSITIVE_CATEGORIES`，全部内置 `PATH_PATTERNS` 均以 `caseInsensitive = true` 编译并在 `normalizePolicyPath(relativePath)` 上匹配；
   - `PathRule.match` 通过 `WeakMap<RegExp, RegExp>` 缓存为带 `i` 标志且不含 `g`/`y` 标志的正则并在 `normalizePolicyPath(relativePath)` 上匹配。
3. **收紧 `LLM_MOVE_SOURCE` 并禁止修改项目根 `""`（决策 1.A，`access-policy.ts`）**：
   - `LLM_MOVE_SOURCE` 对齐 `LLM_TRANSFER_DEST`（6 个写类类别：`userFiles`、`projectTheme`、`skills`、`agentTheme`、`agentSkills`、`agentAssets`）；
   - `assertAllowed` 中**先于 `deniedPaths` 与 `PathRule`**检查 `canonical === "" && action !== "read"` 并直接抛出 `AccessDeniedError`（同步保护 `ProjectService.deletePath(".")` / `renamePath(".", ...)` 及一切写/搬移入口，保留 `assertRead("")` 供目录列表/根目录上传使用）。
4. **`deniedPaths` 大小写/NTFS 无关匹配 + 祖先目录搬移拦截（`access-policy.ts`、`denied-paths.ts`、`useAiReadDenylist.ts`）**：
   - `assertAllowed` 将 `canonical` 与每条 `denied` 均经 `normalizePolicyPath(...).toLowerCase()` 后比对（跳过归一为空的条目）：
     - 命中自身或子孙（`c === d || c.startsWith(d + "/")`）→ 全部 action 拒绝；
     - `action === "moveSource"` 且为祖先（`d.startsWith(c + "/")`）→ 拒绝；
   - `denied-paths.ts`：`isReservedDenyPath` 随 `categorizePath` 自动拒绝 `.Spherse`/`.spherse.`/`agents.md.`；`normalizeDeniedPaths` 按 `normalizePolicyPath(normalized).toLowerCase()` 去重（保留首次拼写）；
   - `useAiReadDenylist.ts`：清理前导 `/^(\.\/)+/` 与尾部 `/\/+$/`、拒绝盘符 `/^[a-zA-Z]:/`、首段归一后拦截 `AGENTS.md` 与 `.spherse`，并在 `addInput` 中大小写/NTFS 无关去重。
5. **`move_file` 目录搬移加锁与递归校验子孙路径（`move-file.ts`）**：
   - 使用按字典序排序的双键锁（`relSource !== relDest` 时依次锁 `[relSource, relDest].sort()`，防死锁且收窄 TOCTOU）；
   - 在锁内执行 `stat(relSource)`、`stat(relDest)` 及（若 `sourceStat.isDirectory`）递归遍历 `fsPort.readdir` 返回的**全部**条目（含 dotfile），逐项断言 `policy.assertMoveSource(childSourceRel)` 与 `policy.assertTransferDest(childDestRel)`；仅捕获 `AccessDeniedError` 返回 `{ denied: true }`，非权限 I/O 异常原样抛出；
   - 自搬移检查使用 `normalizePolicyPath(...).toLowerCase()`，覆盖大小写/NTFS 变体（如 `Dir` → `dir/sub`）。
6. **全链路 `.spherse` / 屏蔽段 NTFS 变体收口**：
   - `path-safety.ts`：`isProjectMetaPath` 复用 `normalizePolicySegment` + `.toLowerCase()` 识别 `.spherse` 及其大小写/尾点/ADS 变体；
   - `list-files.ts` / `search-content.ts`：`shouldSkipEntry`/`shouldSkipInSearch` 改用 `isProjectMetaPath(name)`；
   - `plugins/data/path-guard.ts`：`insideGuardedMeta` 改用 `isProjectMetaPath(rel) && !rel.startsWith(CARD_DATA_PREFIX)`（精确保留 `.spherse/data/cards/` 豁免，拒绝 `.spherse./data/cards/`）；
   - `services/project/upload.ts`：`assertUploadTargetPath` 改用 `isProjectMetaPath(relDir)`；
   - `packages/app/src/ui-sdk/{handlers/data.ts,handlers/upload-file.ts,event/file-update.ts}`：首段统一做 NTFS 尾点/空格/`:stream` 剥离后再比对 `.spherse`；
   - `packages/server/src/routes/download.ts`：`hasBlockedSegment` 对每段做 NTFS 尾点/空格/`:stream` 剥离后再比对 `.git` / `node_modules`。

## 3. 回归测试与验证计划

1. 先写对抗性单测（覆盖 `dot-path`、`data-store`、`manifest`、`validate`、`query-engine`、`outline`、UI SDK `handlers/data` / `handlers/upload-file` / `event/file-update`、`path-category`、`access-policy`、`denied-paths`、`path-safety`、`upload`、`move-file`、`list-files`、`search-content`、`project-service`、server `download`）；
2. 更新既有测试中 2 处原本钉住旧漏洞行为的断言（`access-policy.test.ts` 中 `.spherse/project.yaml` / `.spherse/attachments/img.png` 可作为 moveSource、`path-category.test.ts` 中 `.SPHERSE/project.yaml` 归 `userFiles`）；
3. 全量运行 `npm run verify`（含 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、`build`、`typecheck`、`test`、`check:i18n`）。

## 4. 文档同步范围

- `docs/official/architecture/security.md`：更新 `categorizePath`（全内置模式与 `PathRule` 大小写及 Windows 尾点/ADS 无关）、`LLM_MOVE_SOURCE`（对齐写类 6 类别）、`deniedPaths`（大小写无关 + 祖先搬移拦截）、项目根写/删禁止，移除「已知边界」中已修复的两条存量说明；
- `docs/dev/backlog.md`：删除「修复 `AccessPolicy` 权限绕过」与「修复 `DataStore` 全局 `Object.prototype` 污染」两条。

## 5. Design Review 反馈处理

- **C1**（`normalizePolicySegment` 将 `"..."` / `"::$DATA"` 坍塌为空串、`""`/`"."` 归一异常）→ 已采纳，§2.2.1 显式处理 `""`/`"."` 并在剥离为空时保留原段。
- **C2**（`path-guard.ts`、`upload.ts`、`handlers/data.ts`、`handlers/upload-file.ts`、`event/file-update.ts` 漏防 `.spherse.` / `.spherse::$DATA`）→ 已采纳，§2.2.6 全量补齐并精确保留 `path-guard.ts` 对小写 `.spherse/data/cards/` 的豁免。
- **I1**（`utils/` 与 `plugins/` 禁止从 `services/` 导入，违反 `architecture-boundaries.test.ts`）→ 已采纳，将 `normalizePolicySegment`/`normalizePolicyPath` 放于 `utils/path-safety.ts`（不加入根 `index.ts`）。
- **I2**（`parseManifest` 调抛错版校验会破坏 `outline()`/`read()` 非抛错契约，且 `op="set"` 遇 `path="."` / 非对象 `fields` 未处理）→ 已采纳，拆出非抛错 `findForbiddenPrototypeKey` 在 `parseManifest` 丢弃坏条目。
- **I3**（`validate.ts` `null`/`undefined` 跳过早于原型键检查、`sort` 默认值、`query-engine.ts` `values.sort` 与游标 `Object.hasOwn`、`outline.ts` 切片前过滤）→ 已全部采纳进 §2.1。
- **I4**（`move_file` 双键有序锁、锁内递归含 dotfile、仅捕 `AccessDeniedError`、大小写/NTFS 无关自搬移检查）→ 已全部采纳进 §2.2.5。
- **M1 / M2 / M3 / m1 / m2**（`useAiReadDenylist.ts` `././` 与盘符及去重、`assertAllowed` 根校验置顶与空 `denied` 跳过、server `download.ts` `.git.`/`node_modules.`、`ForbiddenKeyError` 文案、`handlers/data.ts` 嵌套键错误码一致）→ 已全部采纳。
- **m3**（进程内自定义 `.toJSON()`）→ 仅在不可信进程内 JS 对象存在理论风险，RPC/JSON 边界不可达，记录观察不引入额外运行时序列化开销。
