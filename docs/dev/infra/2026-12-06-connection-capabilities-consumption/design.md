# Design: 前端消费 `connection.capabilities` 接入四维 Feature Gate

- 日期：2026-12-06
- 状态：implemented（已完成实现、独立 code review 及全部反馈修复与文档同步）
- 分支：`feat/runtime-capabilities-gate-7f3b`（基于 `origin/dev` `cead2774`）
- 关联：
  - [ADR-0018](../../decisions/0018-rpc-method-group-components.md)（RPC 方法组组件化与可选组）
  - [ADR-0020](../../decisions/0020-unified-surface-feature-gate.md)（四维 Feature Gate 与 `Surface` 术语统一）
  - [2026-12-04-nc4-rpc-method-components](../2026-12-04-nc4-rpc-method-components/design.md)（`connection.capabilities` 服务端实现与 O-N4-1）
  - [2026-12-06-feature-gate-and-surface-infra](../2026-12-06-feature-gate-and-surface-infra/design.md)（四维 Feature Gate 预留 `runtimeCapabilities` / `requiresRuntime`）

## 1. 背景与目标

### 1.1 问题现状（基于 `origin/dev` `cead2774`）

1. **后端能力查询已落地，前端无消费方**：
   - 宿主级 RPC `connection.capabilities({})`（`@spherse/contracts` `schemas.connectionCapabilitiesResponse`）已在 `@spherse/server` 与 `@spherse/browser` 两端挂载并具备契约测试，实时返回 `{ app: string[], projects: Array<{ projectId: string, methods: string[] }> }`。
   - 前端 `GlobalApiClient`（`packages/app/src/lib/api.ts`）与 `createRpcGlobalApiClient`（`packages/app/src/lib/rpc/api-adapter.ts`）尚未暴露 `getConnectionCapabilities()`。
2. **四维 Feature Gate 第四维尚未喂数**：
   - `packages/app/src/lib/feature-registry.ts` 已为 6 个 feature 声明 `requiresRuntime`：
     - 纯 app 级：`project-marketplace`（`marketplace.projects`, `marketplace.installProject`）、`prompt-marketplace`（`marketplace.prompts`）
     - 纯 project 级：`agent-trigger`（`triggers.listProject`）、`agent-memory`（`agents.getMemoryConfig`）、`skill-local-install`（`skills.install`）
     - 跨 app + project 级：`skill-marketplace`（`skills.listMarketplace` 在 `app`，`skills.installMarketplace` 在 `projects[projectId]`）
   - `useFeature` 与 `getFeatureEnv` 当前未传入 `runtimeCapabilities`，导致某项目缺 `triggers` / `memory` 可选插件时，前端仍展示入口并在点击后触发 `-32601`。
3. **三处联动消费缺口**：
   - `features/agent-session-list/AgentRow.tsx`：`useAgentHasEnabledTrigger` 无条件调用 `triggers.listProject`，且 `<Clock />` / `<BrainIcon />` 指示图标及外层容器未受 `agent-trigger` / `agent-memory` 门控；
   - `layouts/ProjectRuntimeBridges.tsx`：`<TriggerEventBridge />` 未包裹 `<FeatureGate feature="agent-trigger">`，插件缺席时仍会订阅 `trigger` bus 并在重连时失效触发器缓存；
   - `ui-sdk/handlers/emit-agent-trigger-event.ts`：未按 `agent-trigger` 门控，插件缺席时仍发 `bus.emitTriggerEvent`。

### 1.2 本轮目标与非目标

**目标**：
- 在 `GlobalApiClient` / `createRpcGlobalApiClient` 暴露 `getConnectionCapabilities()`；
- 以 TanStack Query 为单一真相源拉取、缓存与刷新 `connection.capabilities`，不复制到 Zustand；
- `useFeature` 按需订阅（仅对声明 `rule.requiresRuntime` 的 6 个 feature 订阅，返回原始 `boolean` 快照实现零无效重渲染；其余 23 个 feature 保持 `NOOP_SUBSCRIBE`）并结合 `ProjectContext` 做两级合并；
- 非 React / UI SDK 边界（`useDispatchAction` / `useSpherseMessageListener`）经 `getRuntimeCapabilities` 将第 4 维传入 `getFeatureEnv`；
- 修补 `AgentRow`、`AgentSessionDialogs`、`ProjectRuntimeBridges`、`emitAgentTriggerEvent` 的联动门控缺口；
- 保持静态 `surfaces` 下界不变，`requiresRuntime` 叠加做运行期能力收窄。

**非目标**：
- 本轮不改后端 / contracts / bus 协议，不新增能力变更推送事件（记入 `docs/dev/backlog.md` 供未来插件热装卸时补齐）；
- 不新增无 UI 消费方的 `data` feature flag（UI SDK `data.*` 已在 RPC 失败时 `catch` 返回 `ok: false`）；
- 不改动 `ToolPicker` 静态工具清单（例如 `emit_trigger_event`；涉及已有 agent `profile.md` 保留语义，留待后续需要时按 `run_command` 同款模式处理）；
- 不改变 `skill-marketplace` / `prompt-marketplace` 的静态 `surfaces: SERVER_BACKED`（由另一并行工作在补齐 browser 后端后翻开）。

---

## 2. 架构设计

### 2.1 数据流与依赖方向

严格遵守 `packages/app/README.md` 依赖方向（无循环依赖；服务端真相驻留 TanStack Query）：

```mermaid
flowchart LR
  RPC["connection.capabilities RPC"] --> Adapter["createRpcGlobalApiClient.getConnectionCapabilities()"]
  Adapter --> Bridge["ConnectionCapabilitiesBridge (App 级)"]
  Bridge --> QC["TanStack QueryCache ['connection','capabilities']"]
  QC -->|"useHasRuntimeCapabilities (boolean 快照，仅 requiresRuntime)"| UseFeature["useFeature(feature)"]
  QC -->|"getRuntimeCapabilities(projectId, qc)"| UiSdk["useDispatchAction / useSpherseMessageListener"]
  UseFeature --> Eval["isFeatureEnabled / matchesRuntimeCapabilities"]
  UiSdk --> Eval
```

关键边界约束：
- `lib/feature-registry.ts` 保持纯函数与零 `queries/` 依赖，新增纯函数 `matchesRuntimeCapabilities(required, runtimeCapabilities): boolean` 供 `isFeatureEnabled` 与 `queries/capabilities.ts` 共享单一求值逻辑；
- `queries/capabilities.ts` 仅依赖 `../lib/feature-registry`（`matchesRuntimeCapabilities`）、`@spherse/contracts`、`./client`、`./keys`；
- `lib/use-feature.ts` 消费 `../context/project-context`（`useProjectCtxOrNull`）与 `../queries/capabilities`（`useHasRuntimeCapabilities`），无循环依赖。

### 2.2 RPC 适配层

1. `packages/app/src/lib/api.ts`：
   - `GlobalApiClient` 新增 `getConnectionCapabilities(): Promise<ConnectionCapabilitiesResponse>`（类型从 `@spherse/contracts` 导入）。
2. `packages/app/src/lib/rpc/api-adapter.ts`：
   - `createRpcGlobalApiClient` 新增：
     ```ts
     async getConnectionCapabilities() {
       return call("connection.capabilities", {}, schemas.connectionCapabilitiesResponse);
     }
     ```
   - 复用统一 `rpc()` 包装与 `parseApiResponse(schemas.connectionCapabilitiesResponse, data)` 边界校验。

### 2.3 Query 缓存、解析与两级合并语义（`packages/app/src/queries/capabilities.ts`）

1. **Query Key**（`packages/app/src/queries/keys.ts`）：
   ```ts
   export const connectionQueryKeys = {
     capabilities: () => ["connection", "capabilities"] as const,
   };
   ```
   - 固定二元组 `["connection", "capabilities"]`：组件测试直接 `queryClient.setQueryData(connectionQueryKeys.capabilities(), ...)` 即可驱动；切换/断开连接时由 `ConnectionCapabilitiesBridge` 显式 `removeQueries` 清旧数据。

2. **WeakMap 预合并解析**：
   - `ParsedCapabilities = { app: ReadonlySet<string>; byProject: Map<string, ReadonlySet<string>> }`，以 `WeakMap<ConnectionCapabilitiesResponse, ParsedCapabilities>` 按响应对象引用缓存：
     - `app = new Set(data.app)`
     - 对每条 `{ projectId, methods } of data.projects`：`byProject.set(projectId, new Set([...data.app, ...methods]))`（预合并 `app ∪ project.methods`）。

3. **四态求值语义（`resolveRuntimeCapabilities(data, projectId)`）**：

   | 场景 | 返回值 | 门控表现 |
   |---|---|---|
   | `data == null`（首次加载中 / 未连接 / 旧版 server 返回 `-32601`） | `null` | **fail-open**：回退静态 `surface × viewport × pointer` 规则，无首帧闪烁且兼容旧 server 与无 RPC 单测 |
   | `data != null` 且 `projectId == null`（`ProjectProvider` 之外，如 `OnboardingPage`、无项目时的 `ProjectSwitcher`） | `parsed.app` | 精确裁决 app 级特征（`project-marketplace`、`prompt-marketplace`） |
   | `data != null` 且 `projectId != null` 且 `parsed.byProject.has(projectId)` | `parsed.byProject.get(projectId)!`（`app ∪ project.methods`） | 精确裁决全部项目级与跨级特征（`agent-trigger`、`agent-memory`、`skill-marketplace`、`skill-local-install` 等） |
   | `data != null` 且 `projectId != null` 且 `!parsed.byProject.has(projectId)`（新打开项目，capabilities 正在 refetch 窗口） | `null` | **fail-open**：避免新开项目进入前几十毫秒触发器/记忆入口短暂消失再弹出，待 refetch 落地后平滑收敛 |

4. **布尔快照按需订阅 Hook 与同步读取**：
   - `setConnectionCapabilities(client, data)` / `clearConnectionCapabilities(client)`：成对封装写/清操作，写入前经 `setQueryDefaults(connectionQueryKeys.capabilities(), { gcTime: Number.POSITIVE_INFINITY })` 防止全局能力缓存被 GC 误删；
   - `useHasRuntimeCapabilities(required: readonly string[] | undefined, projectId?: string | null): boolean`：
     - 用 `useContext(QueryClientContext)` 取当前树的 `QueryClient`（无 `QueryClientProvider` 的轻量单测拿到 `undefined`，回退 `true` 不抛错）；
     - `active = required !== undefined && client != null`；
     - `subscribe` 用 `useCallback(..., [active, client])` 稳定化：仅在 `active` 为真时订阅 `client.getQueryCache()` 并按 `hashKey(connectionQueryKeys.capabilities())` 精准过滤 `added | updated | removed` 事件（避免 `QueryObserver` 在 `removeQueries` 销毁原 `Query` 实例后永久孤立）；同时确保 `gcTime: Infinity` 默认值已设置；`!active` 时传模块级 `NOOP_SUBSCRIBE`；
     - `getSnapshot` 读取 `client.getQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities())`，经 `resolveRuntimeCapabilities(data, projectId)` + `matchesRuntimeCapabilities(required, caps)` 返回原始 **`boolean`**；
     - 因快照是原始 `boolean`，冷启动 `true → true` 以及打开/关闭其他项目导致顶层响应对象引用变化时（本项结果仍为 `true`），均满足 `Object.is` 零无效重渲染；仅当该 feature 的能力真实翻转时才触发重渲染。
   - `getRuntimeCapabilities(projectId?: string | null, client: QueryClient = queryClient): ReadonlySet<string> | null`：
     - 同步读取 `client.getQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities())` 并经 `resolveRuntimeCapabilities` 返回；默认参数 `client = queryClient` 仅服务纯非 React 入口。

### 2.4 拉取与刷新生命周期（`ConnectionCapabilitiesBridge`）

新增薄桥组件 `packages/app/src/layouts/ConnectionCapabilitiesBridge.tsx`（挂在 `App.tsx` 中，与 `ApprovalNoticeBridge`、`UpdateNoticeBridge` 并列）：

1. **驱动信号（全部取原始值，防无效触发）**：
   - `baseUrl = useAppStore((s) => s.connection.baseUrl)`、`accessToken = useAppStore((s) => s.connection.accessToken)` → `connKey = `${baseUrl}\0${accessToken ?? ""}``；
   - `globalClient = useGlobalApiClient()`、`queryClient = useQueryClient()`；
   - `projectsKey = useAppStore((s) => Array.from(s.projects.keys()).sort().join("\0"))`；
   - `activeProjectId = useAppStore((s) => s.activeProjectId)`；
   - `resumedAt = useBusStore((s) => s.resumedAt)`。
2. **乱序防护与静默降级**：
   - 维护递增 `requestIdRef`（初始 0）：
     - `invalidateInFlight()`：`requestIdRef.current += 1`；
     - 发起拉取时 `const id = ++requestIdRef.current`，仅当返回时 `id === requestIdRef.current` 才调用 `queryClient.setQueryData(connectionQueryKeys.capabilities(), data)`；
     - 失败静默吞掉（不 `toast`、不重试风暴）：此前未成功过则维持 `undefined`（fail-open 兼容旧版 server `-32601`）；此前已成功过则保留既有快照直至下次刷新；
     - 组件卸载 cleanup 中执行 `requestIdRef.current += 1`，确保任何在途请求彻底失效。
3. **单一互斥 `useEffect` 驱动连接 / 项目 / 兜底补拉（杜绝重复 RPC）**：
   - 用 `prevConnKeyRef`（初始 `null`）与 `prevProjectsKeyRef`（初始 `null`）在**单一 `useEffect`** 中做互斥分支，确保同一次 React commit（如 `restoreProjects`、`openProjectAtPath`、Web 扫码连接同时更新 `connection` + `projects` + `activeProjectId`）至多发起 **1 次** `connection.capabilities` 请求，且 `removeQueries` 严格先于拉取：
     1. `connKey !== prevConnKeyRef.current`：更新两 ref，无条件先执行 `requestIdRef.current += 1` + `queryClient.removeQueries({ queryKey: connectionQueryKeys.capabilities() })`（即使 `globalClient == null` 断开连接也递增，杜绝旧连接在途请求晚到回写）；若 `globalClient != null` 则发起拉取；
     2. `else if (projectsKey !== prevProjectsKeyRef.current)`：更新 `prevProjectsKeyRef`，若 `globalClient != null` 则发起拉取（不清既有缓存，防止已打开项目闪烁）；
     3. `else if (globalClient != null && activeProjectId != null)`：读取已缓存 `data`，仅当 `data != null && !hasProjectCapabilities(data, activeProjectId)` 时兜底补拉一次（`data == null` 时不补拉，避免旧 server 切项目反复重试 `-32601`）。
4. **独立重连 `useEffect`（仅真实断线重连触发，不与首连重复）**：
   - 记录 `prevResumedAtRef`（初始为当前 `resumedAt`）：仅当 `prevResumedAtRef.current !== null && resumedAt !== null && resumedAt !== prevResumedAtRef.current` 时触发刷新；首次建连（`null → ts`）已由 `connKey` 分支覆盖（`RpcClient.call` 内部自动等传输就绪），避免启动/Web 扫码多发一次重复请求。

### 2.5 `useFeature` 与非 React / UI SDK 边界接线

1. **`packages/app/src/lib/use-feature.ts`**：
   - 顶层无条件读取 `const projectCtx = useProjectCtxOrNull();`；
   - `const runtimeAllowed = useHasRuntimeCapabilities(rule.requiresRuntime, projectCtx?.projectId ?? null);`；
   - 返回 `runtimeAllowed && isFeatureEnabled(feature, { surface, viewport, pointer })`。
2. **`packages/app/src/ui-sdk/use-dispatch-action.ts` & `use-spherse-message-listener.ts`**：
   - 经 `useContext(QueryClientContext)` 取得 `qc`；
   - 仅当 `qc != null` 时调用 `getRuntimeCapabilities(projectId, qc)`，否则传 `null`（**不**回退到全局单例 `queryClient`，保持与 `useFeature` 一致的测试隔离语义），并将 `qc` 放入 `useCallback` / `useEffect` 依赖数组。

### 2.6 联动消费缺口修补

1. **`packages/app/src/queries/triggers.ts` & `packages/app/src/features/agent-session-list/AgentRow.tsx`**：
   - 保持 `projectTriggersQueryOptions(projectId, client)` 纯净不变（兼容 `queryClient.fetchQuery`）；
   - `useAgentHasEnabledTrigger(projectId, client, agentId, enabled = true)` 内部以 `useQuery({ ...projectTriggersQueryOptions(projectId, client), enabled })` 门控请求，且 `!enabled` 时直接返回 `false`；
   - `AgentRow.tsx`：
     - `const hasEnabled = useAgentHasEnabledTrigger(projectId, client, agent.id, triggerEnabled);`
     - `const showTriggerIndicator = triggerEnabled && hasEnabled;`
     - `const showMemoryIndicator = memoryEnabled && Boolean(agent.memoryEnabled);`
     - 外层 `<span>` 容器条件改为 `{(showTriggerIndicator || showMemoryIndicator) && (<span>...</span>)}`（避免残留空 `<span>`），内部 `<Clock />` / `<BrainIcon />` 分别受两者控制。
2. **`packages/app/src/layouts/ProjectRuntimeBridges.tsx`**：
   - `<TriggerEventBridge />` 外层包裹 `<FeatureGate feature="agent-trigger">`。
3. **`packages/app/src/features/agent-session-list/AgentSessionDialogs.tsx`**：
   - 读取 `triggerEnabled = useFeature("agent-trigger")`、`memoryEnabled = useFeature("agent-memory")`；
   - 对 `<TriggerDialog>` / `<MemoryDialog>` 叠加渲染守卫，并用 `useEffect` + `onCloseRef` 在 `(dialog.kind === "trigger" && !triggerEnabled) || (dialog.kind === "memory" && !memoryEnabled)` 时主动调用 `onCloseRef.current()` 复位父组件 `dialog` 状态（防止能力恢复后弹出僵尸弹窗）。
4. **`packages/app/src/ui-sdk/handlers/emit-agent-trigger-event.ts`**：
   - 入口校验 `if (!isFeatureEnabled("agent-trigger", ctx.featureEnv)) return;`。

---

## 3. 边界条件与已知取舍

| 边界场景 | 预期行为 |
|---|---|
| 启动首帧 `connection.capabilities` 尚未返回 | `runtimeCapabilities = null` → fail-open 到静态规则，不闪烁；若某项目实际缺 `triggers` 插件，在 1-RTT 首帧窗口内 `<TriggerEventBridge />` 会短暂挂载（`bus-store` 静默吞掉 `-32000`），待快照落地后立即卸载进入稳态零订阅/零查询 |
| 旧版桌面 server 不认识 `connection.capabilities`（`-32601`） | 仅首次尝试一次并静默吞错、不重试、`data` 保持 `undefined` → 持续 fail-open，切项目不重复发请求，完全向后兼容 |
| 快照就绪后的稳态：项目 `p1` 缺 `triggers` 插件，有 `memory` 插件 | `AgentRow` 隐藏「触发器」菜单与 `<Clock />`，不发 `triggers.listProject`；`<TriggerEventBridge />` 不挂载；`emitAgentTriggerEvent` no-op；「记忆」菜单与 `<BrainIcon />` 正常显示 |
| 项目 `p1` 缺 `memory` 插件，但 `profile.md` 残留 `memory.enabled: true` | `AgentRow` 隐藏「记忆」菜单、`<BrainIcon />` 及空外层 `<span>` |
| 打开新项目 `p2` 瞬间（`p2` 已进 `projects`，refetch 在途 1 RTT） | `resolveRuntimeCapabilities(data, "p2")` 返回 `null`（fail-open），项目级功能零闪烁；已知取舍：位于 `ProjectProvider` 内的 app 级 feature（`ProjectSwitcher` 的 `project-marketplace`、`AgentDialogForm` 的 `prompt-marketplace`）若被自定义 server 禁用，在该 1-RTT 窗口也会短暂 fail-open，refetch 返回后立即收敛 |
| 并发打开 `p2` 与 `p3`（先发请求晚返回） | `requestIdRef` 丢弃过期响应，只有最后一次请求写入 `queryClient` |
| Web 壳断开连接或切换 server（含在途请求未返回） | `connKey` 变更时先递增 `requestIdRef` 再 `removeQueries`，旧 server 在途响应被丢弃，能力绝不泄漏 |
| 多项目并存（`p1` 有 `triggers`，`p2` 无 `triggers`） | `byProject` 按 `projectId` 独立映射，切项目时 `useFeature` 随 `ProjectContext.projectId` 即时切换，互不污染 |
| 无 `QueryClientProvider` 的轻量组件/hook 单测 | `useContext(QueryClientContext)` 为 `undefined` → `useFeature`、`useDispatchAction`、`useSpherseMessageListener` 统一按 `null`（fail-open）处理，不读全局单例，零测试污染 |
| 23 个无 `requiresRuntime` 的 feature，及 6 个有 `requiresRuntime` 但在冷启动/其他项目增删后结果未变的 feature | 前者 `NOOP_SUBSCRIBE` 零订阅；后者原始 `boolean` 快照 `Object.is` 相等，均实现零无效重渲染 |

---

## 4. 测试计划

1. **RPC 适配与契约测试（不 mock 被测 RPC 链路）**：
   - 更新 `packages/app/src/lib/rpc/api-adapter.test.ts`（`maps global methods`）并补 `connection.capabilities` 正向解析与非法 payload 经 `schemas.connectionCapabilitiesResponse` 拒绝的负向用例；
   - 在 `packages/app/src/queries/capabilities.test.tsx` 中用 `FakeRpcTransport` + 真实 `RpcClient` + `createRpcGlobalApiClient` 跑通 `ConnectionCapabilitiesBridge` → `QueryClient` → `useFeature` 全链。
2. **`queries/capabilities.test.tsx` 单测**：
   - `resolveRuntimeCapabilities` 四态矩阵（`null`、`projectId == null`、命中 `byProject`、未命中 `byProject` fail-open）与 `WeakMap` 缓存；
   - `ConnectionCapabilitiesBridge`：
     - 连接就绪自动拉取且首次 `restoreProjects` / `openProject`（同 tick 更新 `connection` + `projects` + `activeProjectId`）只发 **1 次**请求；
     - `projects` 增删触发刷新、并发乱序响应丢弃旧结果；
     - 断开连接（`baseUrl` → `""`）清除缓存且在途旧请求晚到不回写；
     - 首次建连（`resumedAt: null → ts`）不重复发请求，真实断线重连（`ts1 → ts2`）触发刷新；
     - `activeProjectId` 兜底补拉（已有快照但缺当前项目时补拉；旧版 server `data === undefined` 切项目不重复发请求）。
3. **`lib/feature-registry.test.ts` 扩展**：
   - `useFeature` 集成 `QueryClientProvider` + `ProjectProvider`：
     - 缺 `triggers.listProject` / `agents.getMemoryConfig` 时对应 feature 变为 `false`，且更新 `QueryCache` 实时重渲染；
     - 跨级 `skill-marketplace`：缺 `skills.installMarketplace`（即使 `app` 有 `skills.listMarketplace`）为 `false`；
     - 多项目隔离：`p1` 开、`p2` 关互不干扰；
     - 零无效重渲染：无 `requiresRuntime` 的 feature（如 `settings`）在 `capabilities` 变更时不重渲染；有 `requiresRuntime` 的 feature 在冷启动 `undefined → 全量能力` 与其他项目增删（自身结果不变）时也不重渲染；
     - 无 `QueryClientProvider` 时安全 fail-open。
4. **消费点行为回归测试**：
   - `AgentRow` & `queries/triggers.test.ts`：`agent-trigger` 关闭时不发 `listProjectTriggers()`、隐藏菜单项与 `<Clock />`；`agent-memory` 关闭时隐藏菜单项、`<BrainIcon />` 且不留空 `<span>` 容器；
   - `AgentSessionDialogs`：`agent-trigger` / `agent-memory` 关闭时隐藏弹窗并调用 `onClose`；
   - `ProjectRuntimeBridges`：`agent-trigger` 关闭时不挂载 `TriggerEventBridge`；
   - `ui-sdk/handlers/emit-agent-trigger-event.test.ts`：`agent-trigger` 关闭时跳过 `emitAgentTriggerEvent`；
   - `useDispatchAction` / `useSpherseMessageListener` 接缝测试：有 `QueryClientProvider` 时把运行期能力喂入 `featureEnv`，无 `QueryClientProvider` 时统一回退 `null`（不读全局单例）。
5. **验证链**：
   - `npm run verify`（lint + build + typecheck + 全量单测 + i18n check）
   - 受影响的 Electron E2E（`app-launch.spec.ts`、`agent-list.spec.ts`、`project-marketplace.spec.ts`、`prompts-marketplace.spec.ts`、`ui-sdk-bridge.spec.ts`）与 Browser E2E（`browser-runtime.spec.ts`）。

---

## 5. 文档同步与 Backlog 计划

实施完成 commit 后按 `doc-sync` skill 同步：
1. `docs/official/architecture/frontend.md`：
   - 更新四维 Feature Gate 第 4 维已接入 `connection.capabilities`（`queries/capabilities.ts` + `ConnectionCapabilitiesBridge` + 两级合并与 fail-open 语义 + 刷新时机）；
   - 「状态分层」TanStack Query 列表补录 `connection-capabilities`（全局 key、连接变更清理、不随单项目关闭清理）；
   - 更新 `ProjectRuntimeBridges` 中 `TriggerEventBridge` 受 `<FeatureGate feature="agent-trigger">` 保护，App 级桥补录 `ConnectionCapabilitiesBridge`。
2. `docs/official/architecture/ui-sdk.md`：更新 `ActionContext.featureEnv` 纳入运行期能力、`emitAgentTriggerEvent` 受 `agent-trigger` 门控。
3. `docs/official/architecture/server.md` / `docs/official/glossary.md`（按需核对）：确认 `connection.capabilities` 消费侧描述与现状一致。
4. `docs/official/project-structure.md`：补录 `queries/capabilities.ts`、`layouts/ConnectionCapabilitiesBridge.tsx`，更新 `feature-registry.ts`（移除「预留」措辞）与 `use-feature.ts` 描述。
5. `docs/dev/backlog.md`：
   - **删除**已完成的「给 `connection.capabilities` 接前端消费方」条目；
   - **新增**「运行期插件热装卸的 `capabilities` bus 推送事件（条件触发：支持运行期动态装卸插件时）」条目（放入「条件触发（设计决策）」节），说明当前由前端按连接/项目变更/重连拉取，后续引入热装卸时在服务端补发变更事件触发前端刷新。

---

## 6. Design review 处理记录

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | 断开连接（`globalClient == null`）未递增 `requestIdRef`，旧在途请求会回写已清缓存 | 采纳：连接变更/断开与 unmount 时无条件先执行 `requestIdRef.current += 1`（§2.4） |
| I2 | important | 四个刷新时机拆分 effect 会在首挂 / 开项目 / Web 连接产生 2–4 次重复 RPC | 采纳：`connKey` / `projectsKey` / `activeProjectId` 合并进单一互斥 `useEffect`，且 `resumedAt` 区分首连（`null → ts`）与真实断线重连（§2.4） |
| I3 | important | `useDispatchAction` / `useSpherseMessageListener` 无 Provider 回退全局单例破坏测试隔离 | 采纳：React hook 边界无 `QueryClientProvider` 时统一传 `null` 并补齐依赖数组（§2.5） |
| I4 | important | `AgentSessionDialogs` 仅隐藏弹窗不调 `onClose()`，能力恢复时会弹出僵尸弹窗 | 采纳：增加 `useEffect` + `onCloseRef` 主动复位父状态（§2.6） |
| I5 | important | `ReadonlySet` 快照粒度与未稳定化 `subscribe` 会导致冷启动与开关其他项目全量无效重渲染 | 采纳：`useCallback` 稳定订阅 + 精确事件类型/key 过滤 + 改为原始 `boolean` 快照 `useHasRuntimeCapabilities` 复用纯函数 `matchesRuntimeCapabilities`（§2.1、§2.3） |
| M1 | medium | `AgentRow.tsx:52` 外层 `<span>` 未门控可能渲染空节点 | 采纳：派生 `showTriggerIndicator` / `showMemoryIndicator` 统一门控外层 `<span>`（§2.6） |
| M2 | medium | `projectTriggersQueryOptions` 加 `enabled` 与 `fetchQuery` 语义错位 | 采纳：保持 `projectTriggersQueryOptions` 纯净，在 `useAgentHasEnabledTrigger` 内传 `enabled`（§2.6） |
| M3 | medium | §3 未区分首帧 1-RTT fail-open 瞬态窗口与快照就绪后的稳态行为 | 采纳：§3 明确区分瞬态与稳态 |
| M4 | medium | §4 测试计划与 §5 文档同步清单存在具体缺口 | 采纳：全部补齐至 §4、§5 |
| m1–m2 | minor | 明确 `ToolPicker` `emit_trigger_event` 非目标与 app 级 1-RTT fail-open 取舍 | 采纳：补充至 §1.2 与 §3 |

---

## 7. Code review 处理记录

对实现 commit `18633fb9` 派发独立 subagent 审查后共发现 1 critical / 0 important / 3 medium / 1 minor，全部采纳并在 commit `a676cc39` 修复：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `useHasRuntimeCapabilities` 使用一次性 `QueryObserver` 绑定旧 `Query` 实例，在 `App.tsx` 首启动（`<Outlet />` 先于 `<ConnectionCapabilitiesBridge />` 挂载）及运行期 `connKey` 变更调用 `removeQueries` 后永久孤立，无法收到后续能力更新 | **已修**：改用 `client.getQueryCache().subscribe` 按 `hashKey(connectionQueryKeys.capabilities())` 过滤 `added \| updated \| removed`，保留 `gcTime: Infinity` 默认保活；回归测试按真实 `App.tsx` 顺序将 `<Probe />` 置于桥之前并验证断连→重连双向更新 |
| M1 | medium | `ConnectionCapabilitiesBridge` 卸载 cleanup 未重置 `prevConnKeyRef` / `prevProjectsKeyRef`，在 `<StrictMode>` 双调用下会令重挂跳过拉取 | **已修**：cleanup 同步重置两个 ref，并补 `<StrictMode>` 回归测试 |
| M2 | medium | `emit-agent-trigger-event.test.ts` 覆写全局 `useBusStore.emitAgentTriggerEvent` 未还原，且缺少 `useSpherseMessageListener` 无 `QueryClientProvider` 隔离用例 | **已修**：`afterEach` 恢复原始方法，补齐 `useSpherseMessageListener` 无 Provider fail-open 断言 |
| M3 | medium | `AgentRow.capabilities.test.tsx` 漏测 `memory` 弹窗跌落与单侧能力缺席并使用 `.ml-auto` 类选择器；`triggers.test.ts` 缺 `useAgentHasEnabledTrigger(..., false)` 单测 | **已修**：补齐 `memory` 弹窗复位、单侧能力、语义断言（去 `.ml-auto`）及 `useAgentHasEnabledTrigger` 已有缓存下 `enabled = false` 单测 |
| m1 | minor | `capabilities.ts` 仅封装写 helper，清缓存散落在桥组件 | **已修**：成对导出 `clearConnectionCapabilities(client)` 供 `ConnectionCapabilitiesBridge` 与测试复用 |
