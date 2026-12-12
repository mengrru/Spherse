# Design: 消除 RPC `params` Schema 双写并统一 `RpcDispatcher` 校验语义

- 日期：2026-12-12
- 状态：implemented（已完成实现、独立 code review 及全部反馈处理与文档同步）
- 分支：`refactor/rpc-schema-single-source-7a2e`（基于 `origin/dev` `763c2094`）
- 关联：
  - [ADR-0007](../../decisions/0007-contracts-in-code.md)（契约进代码）
  - [ADR-0018](../../decisions/0018-rpc-method-group-components.md)（RPC 方法组组件化与两级注册）
  - `docs/dev/backlog.md`（消除 RPC `params` Schema 双写并统一 `RpcDispatcher` 校验语义）

---

## 1. 背景与目标

### 1.1 问题现状

1. **RPC `params` Schema 全量双写**：
   - `@spherse/contracts` 的 `packages/contracts/src/rpc-methods.ts` 定义了全部 85 个 RPC 方法的 `params` 与 `result` TypeBox schema（`rpcMethodSchemas`）。
   - 同时，全部 19 个 RPC 方法组文件（`@spherse/rpc` 基座 15 组 78 方法、`@spherse/server` 专属 1 组 1 方法、`@spherse/browser` 专属 3 组 6 方法）各自通过 `method(Type.Object(...), bind)` 把全部 85 个 `params` schema 手写了一遍。
   - 虽然当前 5 处 `.toEqual()` 守卫测试保持了 0 漂移，但每次新增或修改方法参数都必须在两处同步编辑，纯属机械重复与维护摩擦。
2. **`RpcDispatcher` 入参校验语义割裂**：
   - `packages/rpc/src/host/dispatcher.ts` 中 `parseParams(schema, raw)` 当前实现：
     - `raw === undefined` 时走 `Value.Parse(schema, {})`（TypeBox 0.34.49 默认管线：`Clone → Clean → Default → Convert → Assert → Decode`）；
     - `raw !== undefined` 时走 `Value.Check(schema, raw)`（只读校验，不补 `default`、不 `Clean`、不 `Convert`、不 `Clone`）。
   - 同一方法在调用方省略 `params` 与显式传 `{}` 时走了两条语义完全不同的校验路径。

### 1.2 本轮目标与非目标

**目标**：
- 以 `@spherse/contracts` 的 `rpcMethodSchemas` 作为 RPC 方法 `params` schema 的唯一权威来源；
- 改造 `defineProjectGroup` / `defineAppGroup` 为对象键驱动（移除 `method()` 包装器），按方法名键 `K extends RpcMethodName` 自动绑定 `rpcMethodSchemas[K].params`，并在编译期同时推导 handler 的 `params` 类型与约束返回值可赋给 `Static<Result> | Promise<Static<Result>>`；
- 移除全部 19 个生产方法组文件中重复手写的 `params` TypeBox schema；
- 将 `RpcDispatcher` 的 `parseParams` 统一为单一路径：`const candidate = raw === undefined ? {} : raw; Value.Check(schema, candidate)`；
- 将全部 schema 对齐守卫测试从结构相等（`.toEqual`）收紧为引用同一（`.toBe`），并补齐 `RpcDispatcher` 统一校验语义与 `defineGroup` 运行时防呆单测；
- 同步更新相关文档并清理 `docs/dev/backlog.md` 对应条目。

**非目标**：
- 本轮不将 handler 内部 80 处手动 `parseContract(schemas.xxx, ...)` 运行时结果校验迁移到 `RpcDispatcher`（避免改变 5 个现未校验方法的运行时错误语义及 `mountGroup` 单测语义）；
- 不修改任何现有 RPC 方法的 wire contract（字段、可选性、约束、`additionalProperties` 均保持原样）；
- 不在 `packages/contracts` 的 RPC params schema 中引入 TypeBox `{ default: ... }` 注解（所有默认值继续在 handler 内通过 `??` 显式表达）。

---

## 2. 架构与接口设计

### 2.1 包依赖方向

`@spherse/rpc` 的 `package.json` 已声明依赖 `@spherse/contracts`，当前构建拓扑序为：
`i18n → presets → sdk → core → contracts → rpc → server → app → browser → web → desktop → landing`

本次改造完全遵循既有依赖方向，无新增跨包依赖，无循环依赖。

### 2.2 `@spherse/contracts` 变更

在 `packages/contracts/src/rpc-methods.ts` 派生并导出方法名联合类型：

```ts
export type RpcMethodName = keyof typeof rpcMethodSchemas;
```

在 `packages/contracts/src/index.ts` re-export `type RpcMethodName`（属 wire 协议词汇，符合 `packages/contracts/README.md` 导出面规则）。

### 2.3 `@spherse/rpc/registry` API 设计（对象键驱动，移除 `method`）

在 `packages/rpc/src/registry/define.ts`：

```ts
type RpcMethodParams<K extends RpcMethodName> = Static<(typeof rpcMethodSchemas)[K]["params"]>;
type RpcMethodResult<K extends RpcMethodName> = Static<(typeof rpcMethodSchemas)[K]["result"]>;

type RpcMethodBinder<K extends RpcMethodName, C> = (
  ctx: Context,
  config: C,
) => (
  params: RpcMethodParams<K>,
  conn: RpcConnectionState,
) => RpcMethodResult<K> | Promise<RpcMethodResult<K>>;

type RpcMethodBinders<C> = {
  [K in RpcMethodName]?: RpcMethodBinder<K, C>;
};

interface DefineGroupOptions<C> {
  name: string;
  inject?: Inject;
  methods: RpcMethodBinders<C>;
}
```

#### 使用形态

```ts
export const debugGroup = defineProjectGroup({
  name: "rpc-debug",
  inject: ["sessions"],
  methods: {
    "debug.turnContext": (ctx) => {
      const sessions = ctx.sessions;
      return (params) => parseContract(schemas.turnContextSnapshot, sessions.getTurnContext(params.sessionId));
    },
    "debug.sessionEvents": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(schemas.sessionEventLog, {
          sessionId: params.sessionId,
          events: await sessions.readSessionEventsAfter(
            params.agentId,
            params.sessionId,
            -1,
            Number.MAX_SAFE_INTEGER,
          ),
        });
    },
  },
});
```

#### 编译期与运行时不变量

1. **零双写、零键名重复**：方法名只在对象键写一次，`params` 类型与 `result` 返回值类型均由键名 `K` 从 `rpcMethodSchemas[K]` 自动推导；拼错方法名在 TS 编译期触发 excess property error。
2. **运行时防呆校验**（`defineGroup` 定义时立即执行，固定检查顺序）：
   - 对 `Object.entries(options.methods)` 逐项检查（`methods: {}` 保持现状允许通过）：
     1. 先判 `!Object.hasOwn(rpcMethodSchemas, name)`（拦截动态键、未入契约的方法名及原型链键名如 `"toString"`），抛 `Error`（含组名与方法名）；
     2. 再判 `typeof bind !== "function"`（统一拦截 `undefined`、`null` 与遗留的 `method(...)` 对象等非函数值），抛 `Error`（含组名与方法名）；
   - 内部收集使用 `type BoundMethodFactory<C> = (ctx: Context, config: C) => RpcHandlerEntry["handler"]`，利用 `RpcHandlerEntry.handler` 方法签名双变性避免逆变强转；通过后直接绑定 `rpcMethodSchemas[name as RpcMethodName].params`（同一引用）到 `group.methodSchemas` 与 `registerMethod` 的 `RpcHandlerEntry.params`。
3. **不保留手写 schema 的生产逃生口**：
   - 从 `@spherse/rpc/registry` 移除 `method` 导出，同时删除 `define.ts` 中已成死代码的 `RpcMethodDefinition` 接口（同步更新 `packages/rpc/src/registry/index.ts` 与 `packages/rpc/src/__tests__/exports.test.ts`）。
   - `packages/rpc/src/__tests__/registry-define.test.ts`、`registry-attach.test.ts`、`registry-hub-identity.test.ts`、`app-groups.test.ts` 中的组构造全部改用真实 `RpcMethodName` 与符合对应契约的返回值（避免 `as any` 与 computed key 展宽），并保留延迟绑定至 `apply` 时机的断言；测试非法方法名（含原型链键名）与非函数 binder 时验证运行时抛错；`dispatcher.test.ts` 继续直接向 `RpcDispatcher` 构造任意 `RpcHandlerEntry` 以覆盖各类 schema 边界。
4. **导出面最小化**：`RpcMethodParams` / `RpcMethodResult` / `RpcMethodBinder` / `RpcMethodBinders` 暂无外部包直接 import，保留在 `define.ts` 内部不从 `registry/index.ts` 导出（遵守根 `AGENTS.md` 导出红线）。

### 2.4 `RpcDispatcher` 统一校验语义（`packages/rpc/src/host/dispatcher.ts`）

将 `parseParams` 改为单一路径：

```ts
function parseParams(schema: TSchema, raw: unknown): { ok: true; params: unknown } | { ok: false } {
  const candidate = raw === undefined ? {} : raw;
  return Value.Check(schema, candidate) ? { ok: true, params: candidate } : { ok: false };
}
```

并将 `dispatchCall` 中调用 handler 的一行从 `entry.handler(params ?? {}, conn)` 收口为 `entry.handler(params, conn)`（`params` 在 `projectSchema` 与 `!projectSchema` 两条分支均已经过 `parseParams` 校验并赋值）。

#### 语义保证与备选方案排除理由

| 保证项 | 说明 |
|---|---|
| `raw === undefined` 与 `{}` 完全等价 | 统一先归一化 `raw === undefined ? {} : raw`，再执行唯一一次 `Value.Check` |
| 零克隆透传 `Blob` / `File` | `Value.Check` 只读不克隆，browser 端经 `MessagePort` 结构化克隆传入的 `Blob`（`attachments.upload` / `content.upload` / `browser.importProject`）保持原型链与对象引用不变 |
| 严格类型拒收（无隐式 `Convert`） | 如 `{ projectId: 7 }`、`{ name: 42 }` 一律拒收 `-32602` |
| 尊重 `additionalProperties: false`（无隐式 `Clean`） | 9 个声明了 `additionalProperties: false` 的方法收到多余字段严格拒收 `-32602` |
| 零原地 mutation | 传入 `Object.freeze(...)` 对象安全不抛错、不改写调用方对象 |
| 与全仓边界一致 | 与 `typed-client.ts` 的 `assertRpcMethodParams` 及 `contracts/src/rpc.ts` 的 `parseRpcClientFrame` 均采用 `Value.Check` 语义一致 |
| 不依赖 TypeBox `default` 注解 | 当前全仓 85 个方法的 `params` schema 中 0 处使用 `default`，所有默认值均在 handler 内显式表达 |

排除备选方案的实测原因（`@sinclair/typebox@0.34.49`）：
- `Value.Parse`（默认管线 `Clone → Clean → Default → Convert → Assert → Decode`）：① `Clone` 将 `Blob` 退化为 `{}` 破坏 browser 上传；② `Clean` 在 `Assert` 前剥离多余属性导致 `additionalProperties: false` 失效；③ `Convert` 隐式强转 `7 → "7"` 破坏严格类型校验。
- `Value.Default` + `Value.Check`：`Value.Default` 为 `[Mutable]` 会原地改写 `raw`（frozen 对象抛错），且 `FromUnion` 内部调 `Value.Clone` 会破坏 `Blob`、`FromIntersect` 会浅拷贝打破零克隆保证；当前 0 处 `default` 注解，引入风险无收益。

---

## 3. 影响面与改造清单

| Package | 文件 | 变更 |
|---|---|---|
| `@spherse/contracts` | `src/rpc-methods.ts`, `src/index.ts` | 导出 `type RpcMethodName = keyof typeof rpcMethodSchemas` |
| `@spherse/rpc` | `src/registry/define.ts`, `src/registry/index.ts` | 移除 `method()` 与 `RpcMethodDefinition`，改为键驱动 `RpcMethodBinders<C>`，定义时绑定 `rpcMethodSchemas[name].params` 并做未知方法（含原型链键）/非函数 binder 运行时守卫 |
| `@spherse/rpc` | `src/host/dispatcher.ts` | `parseParams` 统一为 `raw === undefined ? {} : raw` + `Value.Check`；handler 直接收 `params` |
| `@spherse/rpc` | `src/methods/*-group.ts`（15 文件） | 移除 `@sinclair/typebox` import、本地辅助 schema 与 `method(...)` 包装，改为直接方法名键映射（`sessions-group.ts` 同步移除冗余 `ProjectGroupConfig` 标注） |
| `@spherse/server` | `src/rpc/skills-install-group.ts` | 同上（`package.json` 保留 `@sinclair/typebox` 以免影响 `.d.ts` 产物与 lockfile） |
| `@spherse/browser` | `src/worker/methods/{attachments,browser-projects,content-upload}-group.ts` | 同上（`package.json` 暂保留 `@sinclair/typebox` 以避免无关 lockfile 变动，可留待依赖卫生清理） |
| 测试 | `packages/rpc/src/__tests__/exports.test.ts` | `./registry` 值导出快照移除 `method` |
| 测试 | `method-schema-map.test.ts`、`app-groups.test.ts`、`project-groups.test.ts`、`rpc-method-map.test.ts`、`host-groups.node.test.ts` | 参数 schema 断言从 `.toEqual` 收紧为 `.toBe`（验证引用同一） |
| 测试 | `registry-define.test.ts`、`registry-attach.test.ts`、`registry-hub-identity.test.ts`、`app-groups.test.ts` | 迁移到键驱动写法（含延迟绑定用例）+ 补未知方法名（含原型链键名）/非函数 binder 抛错单测 + 验证 `methodSchemas` 引用同一 |
| 测试 | `packages/rpc/src/__tests__/host/dispatcher.test.ts` | 补齐统一校验语义用例（必填带 `default` 与可选带 `default` 下 `undefined`/`{}` 表现一致、`additionalProperties: false` 拒收、无隐式 `Convert`、frozen 对象不 mutation、`null`/非对象拒收、`Type.Null()` 原样透传 `null`、已有 `Blob` 零克隆透传） |

---

## 4. 验证计划

1. **全量静态检查与单测**：`npm run verify`（覆盖全仓 `lint` → `build` → `typecheck` → 全部 unit/contract tests → `check:i18n`）。
2. **受影响 E2E**：
   - 本次改动影响 `@spherse/contracts`、`@spherse/rpc`、`@spherse/server`、`@spherse/browser` 的 RPC 方法注册与派发链路；
   - 按 `docs/official/testing.md` 选型规则运行：
     - `packages/browser` vitest browser project（`npm test --workspace=packages/browser` 已纳入 `verify`，跑真实 SharedWorker/MessageChannel + `Blob` 上传/导入契约）；
     - `packages/desktop` 受影响 E2E：`npm run test:e2e --workspace=packages/desktop -- e2e/rpc.spec.ts`（覆盖桌面端真实 server 启动、RPC 查询、chat 流式与 `/api/rpc-debug`）。
3. **文档同步（`doc-sync`）**：
   - 更新 `packages/rpc/README.md`（入口表移除 `method`、方法组写法更新、补充 `RpcDispatcher` 纯 `Value.Check` 零克隆校验语义、顺带修正 85 方法 / 6 browser 专属数字）；
   - 更新 `docs/official/architecture/server.md`（同步方法组契约单源、85 方法 / 6 browser 专属数字、dispatcher 校验语义）；
   - 删除 `docs/dev/backlog.md` 对应已完成条目；
   - 确认 `packages/contracts/README.md` 与 `docs/official/project-structure.md` 是否需同步。
