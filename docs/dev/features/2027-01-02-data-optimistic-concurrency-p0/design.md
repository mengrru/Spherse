# Data 插件并发安全 P0：乐观锁 `ifVersion` 贯通与 UI SDK 版本/冲突感知

## 1. 背景与目标

当前 Spherse 的 `*.data.json` 数据能力已具备单文件 `FileWriteMutex`、原子写、`rawSet`/`rawDelete` 的 `ifVersion` 乐观锁以及 `$manifest` 命名 `mutate` 的锁内原子 RMW。但在「HTML 页面与 Agent 并发读写同一份 `*.data.json`」的真实协作场景中，仍存在三处关键断层，容易导致静默覆盖（lost update）：

1. **`mutate` / `mutate_data` 缺少 `ifVersion`（CAS）**：`DataStore.mutate`、RPC `data.mutate` 与 Agent 工具 `mutate_data` 尚不支持 `ifVersion`，读改写类 mutation（如基于先前读到的状态做 `update` / `set` / 条件 `remove`）无法校验自上次读取以来文档是否已被另一方修改。
2. **UI SDK 写路径缺乏版本感知**：`sdk.data.get` / `keys` / `entries` / `set` / `delete` / `mutate` 在 host handler 层丢弃了后端返回的 `version`，`set` / `delete` / `mutate` 也不透传 `ifVersion`；虽然 `sdk.data.query` 已返回 `version`，但页面无法在写入时使用它，也无法在非 manifest 读写或连续写入时维持最新 `version`。
3. **UI SDK 错误码被统一吞成 `data_error`**：`packages/app/src/ui-sdk/handlers/data.ts` 将所有 RPC 异常全部吞为 `{ error: "data_error" }`，且 `packages/sdk/src/runtime/messaging.ts` 仅构造 `new Error(data.error)`，导致页面无法识别 `version_conflict`（及其 `currentVersion`）、`validation_failed` 等细分错误并执行重读合并重试。
4. **`read_data(ifVersion)` 失配语义落差**：`DataStore.read(file, { ifVersion })` 在版本变化时抛 `VersionConflictError` 而非返回最新数据，与 `tools.ts` / Skill 描述的“条件读省上下文”不一致，也不利于 UI SDK `data.read` 的条件刷新。

本需求目标：
1. 在 `DataStore.mutate` / `DataService.mutate` / RPC `data.mutate` / `mutate_data` 工具全链路打通可选 `ifVersion` 乐观锁，并明确与 `idempotencyKey` 的交互不变量；
2. 将 `DataStore.read(file, { ifVersion })` 修正为标准条件读（`If-None-Match`）语义：版本一致返回 `{ version, unchanged: true }`，版本变化直接返回最新数据与新 `version`；
3. 向 UI SDK 补齐版本感知能力且 100% 向后兼容：新增 `sdk.data.read`（豁免限流），并在 `sdk.data.set` / `delete` / `mutate` 增加可选 `ifVersion` 与 `withVersion?: true`；
4. 打通 UI SDK 细分错误码透传（复用 `toDataAppError` 白名单错误码），SDK `Error` 保持 `e.message === code` 并附加结构化属性（`code` / `currentVersion` / `fields` / `validNames` / `detail`）；
5. 更新 Agent 工具描述、内置 Skill（`spherse-use-ui-sdk` / `spherse-build-data-app` / `spherse-write-html`）及官方文档，并补齐单测、跨层契约测试与 Electron E2E。

---

## 2. 核心设计

### 2.1 `@spherse/core`：`mutate` 乐观锁与 `read` 条件读

#### 2.1.1 `DataStore.mutate` 与 `DataService.mutate`
- 签名扩展（[types.ts](../../../../packages/core/src/plugins/data/types.ts)、[data-service.ts](../../../../packages/core/src/plugins/data/data-service.ts)）：
  ```ts
  mutate(
    file: string,
    name: string,
    args: Record<string, unknown>,
    opts?: { idempotencyKey?: string; ifVersion?: string; origin?: DataOrigin },
  ): Promise<MutateResult>;
  ```
- **`ifVersion` 与 `idempotencyKey` 交互顺序**（[data-store.ts](../../../../packages/core/src/plugins/data/data-store.ts) `mutateImpl`）：
  1. 锁外查询 `recallIdempotent(rel, idemKey)`：命中则直接返回缓存的 `MutateResult`。
     - 理由：同一幂等请求首次成功后文件版本必然前进，网络重试携带原 `ifVersion` + 原 `idempotencyKey` 不应误报 `VersionConflictError`。
  2. 进入 `mutex.run(rel, ...)` 后二次查询 `recallIdempotent(rel, idemKey)`：处理同 key 并发竞争，命中即返回缓存结果。
  3. 执行 `const loaded = await loadDoc(rel)`：
     - 损坏 JSON 继续抛出 `DataFileCorruptedError`；
     - 文件不存在时 `loaded.version` 为空字节 sha256（与 `writeRaw` 一致）。
  4. **早于 manifest 校验执行 `ifVersion` 检查**：
     ```ts
     if (opts?.ifVersion !== undefined && loaded.version !== opts.ifVersion) {
       throw new VersionConflictError(loaded.version);
     }
     ```
     - 理由：文件已变更时，manifest 或目标行可能已被修改；优先报 `VersionConflictError(loaded.version)` 可给出真实根因（视图陈旧），避免误报 `ManifestStaleError` 或 `no entry with ...`。
     - 冲突抛错在 `rememberIdempotent` 之前，失败请求不会污染幂等缓存，调用方重读后可正常重试。
  5. 执行 manifest 查找与健康校验 → `applyMutation` → `persistLocked` → `rememberIdempotent`。

#### 2.1.2 `DataStore.read(file, { ifVersion })` 条件读语义修正与单次读盘消除 TOCTOU
- 校验顺序与行为（[data-store.ts](../../../../packages/core/src/plugins/data/data-store.ts) `store.read`）：
  1. 保持 `key` 与 `path` 互斥校验；
  2. 将 `opts.key` 合法性与 `isReservedKey` 检查全部置于 `loadDoc(rel)` **之前**（与 `writeRaw` 对齐），既避免非法/保留键触发最多 20MB 读盘，也防止用有效 `ifVersion` 绕过保留键拦截（如 `{ key: "$manifest", ifVersion }` 仍抛 `ForbiddenKeyError`）；
  3. `opts.path` 维持 `getByDotPath` 既有保留段过滤语义（`$`/prototype 段静默视为 `missing`，不泄漏保留键内容）；
  4. `LoadedDoc` 增加 `sizeBytes: number`（文件不存在时为 `0`，存在时为 `buf.length`），抽取内部辅助 `outlineFromLoaded(rel, loaded)` 复用 `outlineCache`；`store.outline` 与 `store.read` 缺省 outline 分支统一复用单次 `loadDoc(rel)` 结果，消除二次读盘、TOCTOU 竞态、2× 读放大及 0 字节现存文件分歧；
  5. 若 `opts.ifVersion !== undefined && loaded.version === opts.ifVersion`，直接返回 `{ version: loaded.version, unchanged: true }`；
  6. 若 `opts.ifVersion !== undefined && loaded.version !== opts.ifVersion`，**不再抛 `VersionConflictError`**，直接基于本次 `loaded` 快照返回最新数据与新 `version`（`key` / `path` / 缺省 `outline` 均适用）。

#### 2.1.3 Agent 工具描述与参数（[tools.ts](../../../../packages/core/src/plugins/data/tools.ts)）
- `ReadDataParams.ifVersion` 与 `READ_DATA_GUIDE`：明确「未变化返回 `{ version, unchanged: true }`；已变化直接返回最新数据与新 `version`」。
- `MutateDataParams` 新增：
  ```ts
  ifVersion: Type.Optional(
    Type.String({
      description:
        "Expected file version (sha256 from a prior read_data/query_data/mutate_data). Pass for read-modify-write mutations (update/set/conditional remove) to prevent silently overwriting concurrent edits; omit for state-independent appends.",
    }),
  )
  ```
- `mutate_data` `description` 补充明确策略：
  - 依赖先前读取状态的变更（`update` / `set` / 条件 `remove`）应传入 `ifVersion`；
  - 纯追加且不依赖当前内容的 `append` 可省略 `ifVersion`（可配 `idempotencyKey` 防重）；
  - 遇到 `version conflict` 时，先调用 `read_data` / `query_data` 重读最新状态、结合用户/其他 Agent 的并发改动重新合并意图，再携带新 `version`（若参数变化则换新 `idempotencyKey`）重试。
- `execute` 透传 `ifVersion`；`errorText()` 的 `VersionConflictError` 分支直接提示先调用 `read_data`/`query_data` 重读、合并并发变更，再携带新 `version`（参数有变则换新 `idempotencyKey`）重试。

---

### 2.2 `@spherse/contracts` 与 `@spherse/rpc`
- [packages/contracts/src/rpc-methods.ts](../../../../packages/contracts/src/rpc-methods.ts)：
  - `"data.mutate"` `params` 增加 `ifVersion: Type.Optional(Type.String({ minLength: 8 }))`（与 `data.read` / `data.rawSet` / `data.rawDelete` 一致）。
  - 响应 schema（[packages/contracts/src/data.ts](../../../../packages/contracts/src/data.ts)）已全部携带 `version`，无需修改。
- [packages/rpc/src/methods/data-group.ts](../../../../packages/rpc/src/methods/data-group.ts)：
  - `"data.mutate"` 将 `ifVersion` 透传给 `store.mutate(..., { origin: "sdk", ...(idempotencyKey), ...(ifVersion) })`。
  - `toDataAppError`（[packages/rpc/src/methods/shared/errors.ts](../../../../packages/rpc/src/methods/shared/errors.ts)）已将 `VersionConflictError` 映射为 `RpcErrorCode.AppInvalidState (102)` + `{ code: "version_conflict", currentVersion }`，无需修改。

---

### 2.3 `@spherse/app` UI SDK Host Bridge

#### 2.3.1 限流白名单（[rate-limit.ts](../../../../packages/app/src/ui-sdk/rate-limit.ts)）
- `RATE_LIMIT_WHITELIST` 新增 `"data.read"`（与 `data.get` / `data.keys` / `data.entries` / `data.query` 一致，只读操作不计入写配额）。

#### 2.3.2 动作扩展（[handlers/data.ts](../../../../packages/app/src/ui-sdk/handlers/data.ts)）
- 公共参数校验辅助：
  - `validateIfVersionParam(v)`：`undefined` 合法；否则须为 `typeof v === "string" && v.length >= 8`（与 RPC contract 对齐，非法返回 `bad_request`）。
  - `validateWithVersionParam(v)`：`undefined` → `false`；`boolean` → 原值；其他类型返回 `bad_request`。
- **新增 action `"data.read"`**：
  - 参数：`{ file, key?, path?, offset?, limit?, ifVersion? }`。
  - 校验：
    - `file` 经 `validateFileParam`；
    - `key` 与 `path` 不可同时传入（否则 `bad_request`）；
    - `key` 传入时须非空字符串且非保留键（保留键返回 `forbidden_key`）；
    - `path` 传入时须非空字符串；
    - `offset` 传入时须为 `typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0`（对齐 TypeBox `Type.Integer()` 安全整数语义，避免如 `1e20` 穿透到 RPC 变成 `data_error`），`limit` 传入时须为 `1..100` 整数；
    - `ifVersion` 经 `validateIfVersionParam`。
  - 调用 `ctx.rpc.call("data.read", ...)`，成功返回完整 `DataReadResult`（`{ version, value?, unchanged?, total?, offset?, limit?, truncated?, note? }`）。
- **扩展 `"data.set"` / `"data.delete"` / `"data.mutate"`**：
  - 均支持可选 `ifVersion` 与 `withVersion`（校验失败返 `bad_request`）；`data.mutate` 的 `idempotencyKey` 维持既有向后兼容策略（仅非空字符串透传）；
  - 向对应 RPC（`data.rawSet` / `data.rawDelete` / `data.mutate`）透传 `ifVersion`；
  - 返回值：
    - 缺省或 `withVersion: false`：**完全保持既有返回**（`value` / `true` / `r.result`）；
    - `withVersion: true`：
      - `data.set` → `{ version: r.version, value }`
      - `data.delete` → `{ version: r.version, deleted: true }`
      - `data.mutate` → `{ version: r.version, result: r.result }`

#### 2.3.3 细分错误码透传（`respondDataError`）
在 [handlers/data.ts](../../../../packages/app/src/ui-sdk/handlers/data.ts) 中将全部 8 个 data handler 的 `catch` 统一替换为 `respondDataError(ctx, err)`：

| 后端 `RpcCallError.data.code` | 下发给 iframe 的 `spherse:response` `data` | 备注 |
|---|---|---|
| `"version_conflict"` | `{ error: "version_conflict", currentVersion? }` | `currentVersion` 为字符串时透传 |
| `"validation_failed"` | `{ error: "validation_failed", fields?, detail }` | `fields` 为字符串字典时透传 |
| `"unknown_entry"` / `"manifest_stale"` | `{ error: code, validNames?, detail }` | `validNames` 为字符串数组时透传 |
| `"file_corrupted"` / `"forbidden_key"` | `{ error: code, detail }` | 安全领域错误（仅含相对路径或键名） |
| `"access_denied"` | `{ error: "access_denied" }` | **不透传 `detail`**，纵深防御防未来接入 `AccessPolicy` 后泄漏 `deniedPaths` / 分类名 |
| `"bad_request"` | `{ error: "bad_request" }` | **不透传原始 `err.message`**，防止 `toDataAppError` 兜底分支泄漏底层 FS/OS 路径 |
| 非 `RpcCallError` / 未知码 / `-32601` 插件未挂载 | `{ error: "data_error" }` | 保持既有通用兜底，不泄漏底层异常 |

---

### 2.4 `@spherse/sdk` 浏览器运行时与公共类型

#### 2.4.1 结构化 `SpherseSdkError`（[messaging.ts](../../../../packages/sdk/src/runtime/messaging.ts)）
- 注意：`packages/sdk/scripts/build.mjs` 以 `target: ["es2019"]` 打包 `dist/browser.js`，运行时类型守卫遵守 ES2019（使用 `Object.keys` / `Object.prototype.hasOwnProperty.call`，禁用 ES2022 `Object.hasOwn`）。
- `ok === false` 时：
  - 解析 `code = typeof payload?.error === "string" && payload.error ? payload.error : "spherse:error"`；
  - 构造 `const err = new Error(code) as SpherseSdkError`，保证 `err instanceof Error === true` 且 `err.message === code`（100% 兼容既有 `e.message === "session_busy"` / `"bad_request"` / `"forbidden_key"` 习惯）；
  - 赋值 `err.code = code`，并按类型守卫附加可选属性：`currentVersion`（`string`）、`fields`（键与值均为 `string` 的纯对象）、`validNames`（全 `string` 数组）、`detail`（`string`）。
- 超时错误同样附加 `err.code = "spherse:timeout"`（`err.message` 仍为 `"spherse:timeout"`）。

#### 2.4.2 `sdk.data` 方法与类型（[runtime/data.ts](../../../../packages/sdk/src/runtime/data.ts)、[types.ts](../../../../packages/sdk/src/types.ts)、[index.ts](../../../../packages/sdk/src/index.ts)）
- 新增精确公共类型定义：
  ```ts
  export interface SpherseSdkError extends Error {
    code: string;
    currentVersion?: string;
    fields?: Record<string, string>;
    validNames?: string[];
    detail?: string;
  }

  export type DataReadParams = {
    file: string;
    key?: string;
    path?: string;
    offset?: number;
    limit?: number;
    ifVersion?: string;
  };

  export interface DataReadResult {
    version: string;
    unchanged?: boolean;
    value?: unknown;
    total?: number;
    offset?: number;
    limit?: number;
    truncated?: boolean;
    note?: string;
  }

  export interface DataSetVersionedResult {
    version: string;
    value: unknown;
  }

  export interface DataDeleteVersionedResult {
    version: string;
    deleted: true;
  }

  export interface DataMutateVersionedResult {
    version: string;
    result: unknown;
  }
  ```
- `DataSetParams` / `DataDeleteParams` / `DataMutateParams` 增加可选 `ifVersion?: string`、`withVersion?: boolean`；
- `SpherseDataApi` 新增 `read(params: DataReadParams & Record<string, unknown>): Promise<DataReadResult>`，并对 `set` / `delete` / `mutate` 提供函数重载（`withVersion: true` 置于前序以收窄为 `Promise<Data*VersionedResult>`，后续通用重载返回 `Promise<unknown>`）；
- `packages/sdk/src/runtime/data.ts` 将 `data` 显式标注为 `SpherseDataApi`，通过类型断言 `as SpherseDataApi["set" | "delete" | "mutate"]` 转发至 `call(...)`，既满足重载签名又避免 ESLint `no-redeclare` 与 `any`；
- `@spherse/sdk` 根入口通过 `export type` 导出上述 6 个新增公共类型。

---

## 3. 边界与不变量

1. **向后兼容**：所有既有 HTML 页面（不传 `ifVersion` / `withVersion`、用 `e.message` 判错）行为零破坏。
2. **安全边界**：
   - `data.read` 沿用 `validateFileParam`（禁 `.spherse/`、禁 `..`/绝对路径、须 `.data.json`）、`isReservedKey` 与 core `getByDotPath` 保留段过滤；
   - `respondDataError` 严格白名单映射，绝不把 `toDataAppError` 通用兜底或网络/FS 底层异常原文暴露给不可信 iframe。
3. **不做的事（P0 范围边界）**：
   - 不在 P0 引入前端自动重试 helper（如 `sdk.data.update`），避免误导页面对增长型数组做整 key 读改写或触发 30 次/分写限流；通过内置 Skill 给出标准 CAS 重试范式。
   - 不改动 `data.query` 的参数或返回结构（其返回值已包含 `version`）。

---

## 4. 文档与内置 Skill 同步计划

- 内置 Skill：
  - `packages/presets/skills/spherse-use-ui-sdk/SKILL.md`：补充 `data.read`、`set`/`delete`/`mutate` 的 `ifVersion` 与 `withVersion`、`RATE_LIMIT_WHITELIST` 增补 `data.read`、细分错误码与 `SpherseSdkError` 属性，以及带明确最大重试次数上限（如 3 次）且遇 `rate_limited` 立即中止的标准 CAS 重试示例；
  - `packages/presets/skills/spherse-build-data-app/SKILL.md`：补充 Agent `mutate_data(ifVersion)` 与页面 `data.read` + `ifVersion`/`withVersion` 并发防覆盖范式（含重试上限与 `rate_limited` 退出），以及 `read_data(ifVersion)` 条件读最新语义；
  - `packages/presets/skills/spherse-write-html/SKILL.md`：同步速查表与 data 概要中的 `data.read` / `ifVersion` 说明；
  - `packages/presets/skills/spherse-guide/SKILL.md`：「为什么数据文件发生覆盖？」同步补充 `ifVersion` 乐观锁说明。
- 官方文档：
  - `docs/official/architecture/ui-sdk.md`：同步 `data.read` 至 action 清单与只读限流白名单，补充 `ifVersion`/`withVersion`、白名单错误码透传与 `SpherseSdkError`；
  - `docs/official/data-conventions.md`：同步 `mutate` `ifVersion` 乐观锁、`read(ifVersion)` 条件读语义，并修正 RPC 错误码映射中 `forbidden_key`→`101`。

---

## 5. 测试与验证计划

1. **Core 单测**：
   - `data-store-ops.test.ts`：`mutate` 携带匹配 `ifVersion` 成功、陈旧 `ifVersion` 抛 `VersionConflictError(currentVersion)` 且不改盘/不写幂等缓存、同 `idempotencyKey` 重试即使文档已前进仍返回缓存结果、并发 `mutate(ifVersion)` 仅一个成功其余冲突、`read(ifVersion)` 一致返回 `unchanged: true` / 变更直接返回新数据与新 `version`（含缺省 outline 模式）、保留键+`ifVersion` 仍抛 `ForbiddenKeyError`、缺失文件（空字节 sha256）与损坏 JSON 传 `ifVersion` 边界用例；
   - `plugin.test.ts`：`mutate_data` 工具传 `ifVersion` 成功与冲突错误文案校验、`read_data` 条件读工具行为；
   - `service-plugins.browser.test.ts`：补一条 OPFS（`atomicRename: false`）下 `mutate(ifVersion)` + `read(ifVersion)` 回归用例。
2. **Contracts / RPC / Server 契约测试**：
   - `packages/rpc/src/__tests__/groups/project/data-group.test.ts`：`data.mutate` 透传 `ifVersion`（含 mock 转发测试）、冲突映射 `102 / version_conflict + currentVersion`、Schema 校验短 `ifVersion` 拒 `-32602`；
   - `packages/rpc/src/__tests__/method-result-samples.ts`：`data.read` 补一条分页/outline 样本；
   - `packages/server/src/__tests__/rpc-data.test.ts`：真实项目 `data.mutate` 的 `ifVersion` 乐观锁端到端测试 + `data.read` 条件读返回最新数据测试；
   - `packages/server/src/__tests__/rpc-content.test.ts`：`data.mutate` mock 契约测试补 `ifVersion` 透传断言。
3. **App & SDK 单测**：
   - `packages/app/src/ui-sdk/handlers/data.test.ts`：`data.read` 全场景（key / path / 分页 / ifVersion / 互斥与非法参数 / 保留键）、`data.set`/`delete`/`mutate` 的 `ifVersion` 透传与 `withVersion: true` 返回形态、`respondDataError` 对全部白名单 `RpcCallError` 与兜底 `data_error` 的映射（确认 `bad_request` / 非 RPC 错误不泄漏底层消息）；
   - `packages/app/src/ui-sdk/rate-limit.test.ts`：`data.read` 在 `RATE_LIMIT_WHITELIST`；
   - `packages/sdk/src/__tests__/data.test.ts`：`data.read` 与 `set`/`delete`/`mutate` 参数转发；
   - `packages/sdk/src/__tests__/messaging.test.ts`：结构化 `SpherseSdkError`（`message === code`、`code`、`currentVersion`、`fields`、`validNames`、`detail`、超时 `code`）。
4. **Electron E2E**：
   - 扩展 `packages/desktop/e2e/ui-sdk-data-crud.spec.ts` / `data-json-selective.spec.ts`：真实 Electron 沙箱 iframe 通过注入的 `window.spherse.data` 验证 `data.read` 取版本 → `set`/`mutate` 带 `ifVersion` + `withVersion: true` 连续写入 → 并发修改后携带旧版本触发 `e.message === "version_conflict"` 与 `e.currentVersion` → 重读合并重试成功。
5. **全量验证**：`npm run verify` + 受影响 Electron E2E。
